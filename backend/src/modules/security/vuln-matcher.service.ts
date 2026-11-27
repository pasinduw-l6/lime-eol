import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { affectedFromOsv, AffectedPackage, fixedVersionFor } from './fixed-version';
import {
  kevCatalog,
  nvdScore,
  OsvVuln,
  osvQueryBatch,
  osvVuln,
  primaryId,
  Severity,
  severityFromScore,
  toSeverity,
} from './vuln-sources';

/** A finding that is new, or back after it was fixed, in this run. */
export interface NewFinding {
  findingId: string;
  projectId: string;
  mappingId: string;
  vulnerabilityId: string;
  severity: Severity;
  kev: boolean;
}

export interface MatchResult {
  checkedPackages: number;
  advisories: number;
  opened: NewFinding[];
  closed: number;
  errors: string[];
}

const OSV_REFRESH_MS = 24 * 3_600_000;
const NVD_REFRESH_MS = 7 * 24 * 3_600_000;

/** Checks the latest SBOM of each service against OSV, NVD and CISA KEV, and keeps the findings in step. */
@Injectable()
export class VulnMatcherService {
  private readonly logger = new Logger(VulnMatcherService.name);

  constructor(private readonly prisma: PrismaService) {}

  async match(mappingIds?: string[]): Promise<MatchResult> {
    const errors: string[] = [];
    const snapshots = await this.prisma.sbomSnapshot.findMany({
      where: { isLatest: true, mapping: { enabled: true, ...(mappingIds ? { id: { in: mappingIds } } : {}) } },
      select: {
        mappingId: true,
        mapping: { select: { projectId: true } },
        packages: { where: { ecosystem: 'npm' }, select: { name: true, version: true } },
      },
    });

    // 1. Which advisories hit which package versions (one OSV call per 1000).
    const unique = new Map<string, { name: string; version: string }>();
    for (const s of snapshots) for (const p of s.packages) unique.set(`${p.name}@${p.version}`, p);
    const list = [...unique.values()];
    const hits = new Map<string, string[]>();
    try {
      const ids = await osvQueryBatch(list);
      list.forEach((p, i) => {
        if (ids[i]?.length) hits.set(`${p.name}@${p.version}`, ids[i]);
      });
    } catch (error) {
      // Without OSV nothing can be matched; keep the findings as they are rather than closing them all.
      return { checkedPackages: list.length, advisories: 0, opened: [], closed: 0, errors: [`OSV: ${message(error)}`] };
    }

    // 2. The advisories themselves, cached a day.
    const osvIds = [...new Set([...hits.values()].flat())];
    const byOsv = await this.loadAdvisories(osvIds, errors);

    // 3. CISA KEV and NVD scores.
    await this.markKev(errors);
    await this.scoreFromNvd([...new Set(byOsv.values())].map((v) => v.id), errors);

    // 4. Findings per service.
    const vulns = new Map(
      (await this.prisma.vulnerability.findMany({ where: { id: { in: [...new Set([...byOsv.values()].map((v) => v.id))] } } })).map((v) => [v.id, v]),
    );
    const opened: NewFinding[] = [];
    let closed = 0;
    const now = new Date();

    for (const s of snapshots) {
      // vulnerability + package → installed versions
      const present = new Map<string, { vulnerabilityId: string; packageName: string; versions: string[] }>();
      // Packages with an advisory OSV could not give us this time: their findings are not closed.
      const unsure = new Set<string>();
      for (const p of s.packages) {
        for (const osvId of hits.get(`${p.name}@${p.version}`) ?? []) {
          const v = byOsv.get(osvId);
          if (!v) {
            unsure.add(p.name);
            continue;
          }
          const key = `${v.id}|${p.name}`;
          const row = present.get(key) ?? { vulnerabilityId: v.id, packageName: p.name, versions: [] };
          if (!row.versions.includes(p.version)) row.versions.push(p.version);
          present.set(key, row);
        }
      }

      const existing = await this.prisma.securityFinding.findMany({ where: { mappingId: s.mappingId } });
      const seen = new Map(existing.map((f) => [`${f.vulnerabilityId}|${f.packageName}`, f]));

      for (const [key, row] of present) {
        const vuln = vulns.get(row.vulnerabilityId);
        const affected = (vuln?.affected ?? []) as unknown as AffectedPackage[];
        const fixed = row.versions.map((v) => fixedVersionFor(affected, row.packageName, v)).find(Boolean) ?? null;
        const installed = row.versions.sort().join(', ');
        const before = seen.get(key);
        if (!before) {
          const created = await this.prisma.securityFinding.create({
            data: {
              projectId: s.mapping.projectId,
              mappingId: s.mappingId,
              vulnerabilityId: row.vulnerabilityId,
              packageName: row.packageName,
              installedVersion: installed,
              fixedVersion: fixed,
            },
          });
          opened.push(newFinding(created, vuln));
        } else if (before.status === 'FIXED') {
          // It came back: open again, keeping its history.
          await this.prisma.securityFinding.update({
            where: { id: before.id },
            data: { status: 'OPEN', closedAt: null, lastSeenAt: now, installedVersion: installed, fixedVersion: fixed },
          });
          opened.push(newFinding(before, vuln));
        } else {
          await this.prisma.securityFinding.update({
            where: { id: before.id },
            data: { lastSeenAt: now, installedVersion: installed, fixedVersion: fixed },
          });
        }
      }

      // Gone from PROD: the fix was merged, so the finding closes.
      const gone = existing.filter(
        (f) => f.status !== 'FIXED' && !unsure.has(f.packageName) && !present.has(`${f.vulnerabilityId}|${f.packageName}`),
      );
      if (gone.length) {
        await this.prisma.securityFinding.updateMany({
          where: { id: { in: gone.map((f) => f.id) } },
          data: { status: 'FIXED', closedAt: now },
        });
        closed += gone.length;
      }
    }

    this.logger.log(`${list.length} package versions checked, ${osvIds.length} advisories, ${opened.length} new findings, ${closed} closed`);
    return { checkedPackages: list.length, advisories: osvIds.length, opened, closed, errors };
  }

  /** OSV id → the vulnerability row it is filed under. Fetches new or day-old advisories from OSV. */
  private async loadAdvisories(osvIds: string[], errors: string[]): Promise<Map<string, { id: string }>> {
    const out = new Map<string, { id: string }>();
    const cached = await this.prisma.vulnerability.findMany({
      where: { OR: [{ osvId: { in: osvIds } }, { aliases: { hasSome: osvIds } }] },
      select: { id: true, osvId: true, aliases: true, updatedAt: true },
    });
    const fresh = new Set<string>();
    for (const c of cached) {
      for (const id of [c.osvId, ...c.aliases]) {
        if (!osvIds.includes(id)) continue;
        out.set(id, { id: c.id });
        if (Date.now() - c.updatedAt.getTime() < OSV_REFRESH_MS) fresh.add(id);
      }
    }

    let failed = 0;
    for (const osvId of osvIds) {
      if (fresh.has(osvId)) continue;
      try {
        const v = await osvVuln(osvId);
        const id = await this.saveAdvisory(v);
        out.set(osvId, { id });
        for (const alias of v.aliases ?? []) if (osvIds.includes(alias)) out.set(alias, { id });
      } catch (error) {
        failed++;
        if (failed <= 3) errors.push(`OSV ${osvId}: ${message(error)}`);
      }
    }
    return out;
  }

  private async saveAdvisory(v: OsvVuln): Promise<string> {
    const id = primaryId(v);
    const affected = affectedFromOsv(v.affected);
    const existing = await this.prisma.vulnerability.findUnique({ where: { id } });
    // Several advisories can describe one CVE (GitHub's and npm's): keep every package they list.
    const mergedAffected = mergeAffected((existing?.affected ?? []) as unknown as AffectedPackage[], affected);
    const aliases = [...new Set([...(existing?.aliases ?? []), v.id, ...(v.aliases ?? [])])].filter((a) => a !== id);
    const ghsaSeverity = toSeverity(v.database_specific?.severity);
    const data = {
      osvId: existing?.osvId ?? v.id,
      aliases,
      summary: v.summary ?? existing?.summary ?? null,
      details: v.details?.slice(0, 8000) ?? existing?.details ?? null,
      // NVD's score wins once we have it; until then GitHub's rating.
      severity: existing?.cvss != null ? existing.severity : ghsaSeverity !== 'UNKNOWN' ? ghsaSeverity : (existing?.severity ?? 'UNKNOWN'),
      cvssVector: existing?.cvssVector ?? v.severity?.find((s) => s.type.startsWith('CVSS'))?.score ?? null,
      publishedAt: v.published ? new Date(v.published) : (existing?.publishedAt ?? null),
      modifiedAt: v.modified ? new Date(v.modified) : (existing?.modifiedAt ?? null),
      references: (v.references ?? []).slice(0, 30).map((r) => ({ type: r.type ?? 'WEB', url: r.url ?? '' })) as Prisma.InputJsonValue,
      affected: mergedAffected as unknown as Prisma.InputJsonValue,
    };
    await this.prisma.vulnerability.upsert({ where: { id }, create: { id, ...data }, update: data });
    return id;
  }

  private async markKev(errors: string[]): Promise<void> {
    let kev: Map<string, string>;
    try {
      kev = await kevCatalog();
    } catch (error) {
      errors.push(`CISA KEV: ${message(error)}`);
      return;
    }
    const cves = await this.prisma.vulnerability.findMany({ where: { id: { startsWith: 'CVE-' } }, select: { id: true, kev: true } });
    for (const c of cves) {
      const added = kev.get(c.id);
      if (!!added === c.kev) continue;
      await this.prisma.vulnerability.update({
        where: { id: c.id },
        data: { kev: !!added, kevAddedAt: added ? new Date(added) : null },
      });
    }
  }

  private async scoreFromNvd(ids: string[], errors: string[]): Promise<void> {
    const due = await this.prisma.vulnerability.findMany({
      where: {
        id: { in: ids.filter((i) => i.startsWith('CVE-')) },
        OR: [{ nvdCheckedAt: null }, { nvdCheckedAt: { lt: new Date(Date.now() - NVD_REFRESH_MS) } }],
      },
      select: { id: true, severity: true },
    });
    let failed = 0;
    for (const v of due) {
      try {
        const nvd = await nvdScore(v.id);
        await this.prisma.vulnerability.update({
          where: { id: v.id },
          data: {
            nvdCheckedAt: new Date(),
            ...(nvd?.score != null
              ? {
                  cvss: nvd.score,
                  cvssVector: nvd.vector,
                  severity: nvd.severity !== 'UNKNOWN' ? nvd.severity : severityFromScore(nvd.score),
                }
              : {}),
          },
        });
      } catch (error) {
        failed++;
        if (failed <= 3) errors.push(`NVD ${v.id}: ${message(error)}`);
      }
    }
  }
}

function newFinding(
  f: { id: string; projectId: string; mappingId: string; vulnerabilityId: string },
  v: { severity: string; kev: boolean } | undefined,
): NewFinding {
  return {
    findingId: f.id,
    projectId: f.projectId,
    mappingId: f.mappingId,
    vulnerabilityId: f.vulnerabilityId,
    severity: (v?.severity ?? 'UNKNOWN') as Severity,
    kev: v?.kev ?? false,
  };
}

function mergeAffected(a: AffectedPackage[], b: AffectedPackage[]): AffectedPackage[] {
  const out = new Map<string, AffectedPackage>();
  for (const p of [...a, ...b]) {
    const seen = out.get(p.name);
    if (!seen) out.set(p.name, { name: p.name, ranges: [...p.ranges] });
    else for (const r of p.ranges) if (!seen.ranges.some((x) => JSON.stringify(x) === JSON.stringify(r))) seen.ranges.push(r);
  }
  return [...out.values()];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

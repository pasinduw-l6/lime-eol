import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getEnv } from '../../config/env.validation';
import { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { BomMeta, projectBom } from './cyclonedx';
import { PackageRow } from './lockfile';
import { SbomScannerService } from './sbom-scanner.service';
import { SecurityAlertsService } from './security-alerts.service';
import { MatchResult, VulnMatcherService } from './vuln-matcher.service';
import { SEVERITY_RANK, Severity } from './vuln-sources';

export const FINDING_STATUSES = ['OPEN', 'IN_PLAN', 'ACCEPTED_RISK', 'NOT_AFFECTED', 'FIXED'] as const;
const ACTIVE = ['OPEN', 'IN_PLAN'];

export interface RunSummary {
  at: string;
  services: number;
  failed: number;
  match: Omit<MatchResult, 'opened'> & { opened: number };
  alerts: { sent: number; skipped: number };
  messages: string[];
}

export interface MappingInput {
  serviceId: string;
  repo: string;
  branch: string;
  folder?: string | null;
  imageTag?: string | null;
  enabled?: boolean;
}

export interface TriageInput {
  status?: string;
  ownerId?: string | null;
  dueDate?: string | null;
  note?: string | null;
}

@Injectable()
export class SecurityService {
  private readonly logger = new Logger(SecurityService.name);
  private running: Promise<RunSummary> | null = null;
  private last: RunSummary | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly scanner: SbomScannerService,
    private readonly matcher: VulnMatcherService,
    private readonly alerts: SecurityAlertsService,
  ) {}

  // ── Runs ──────────────────────────────────────────────────────────────

  /** Scans every enabled service, checks for vulnerabilities and sends the urgent alerts. One run at a time. */
  runAll(force = false): Promise<RunSummary> {
    this.running ??= this.run(undefined, force).finally(() => (this.running = null));
    return this.running;
  }

  async runProject(projectId: string): Promise<RunSummary> {
    if (this.running) await this.running.catch(() => null);
    return this.run(projectId, true);
  }

  private async run(projectId: string | undefined, force: boolean): Promise<RunSummary> {
    const mappings = await this.prisma.sbomMapping.findMany({
      where: { enabled: true, ...(projectId ? { projectId } : {}), project: { archivedAt: null } },
      select: { id: true },
    });
    const messages: string[] = [];
    let failed = 0;
    for (const m of mappings) {
      const outcome = await this.scanner.scan(m.id, force);
      if (!outcome.ok) {
        failed++;
        messages.push(outcome.message);
      }
    }
    const ids = mappings.map((m) => m.id);
    const match = await this.matcher.match(projectId ? ids : undefined);
    const alerts = await this.alerts.afterScan(match.opened, ids);
    const summary: RunSummary = {
      at: new Date().toISOString(),
      services: mappings.length,
      failed,
      match: { ...match, opened: match.opened.length },
      alerts,
      messages: [...messages.slice(0, 10), ...match.errors],
    };
    if (!projectId) this.last = summary;
    this.logger.log(
      `${projectId ? 'Project' : 'Daily'} scan: ${mappings.length} services (${failed} failed), ${match.opened.length} new findings, ${match.closed} closed, ${alerts.sent} alerts`,
    );
    return summary;
  }

  dailyAlerts() {
    return this.alerts.daily();
  }

  // ── Status and overview ───────────────────────────────────────────────

  async status() {
    const env = getEnv();
    const [services, mappings] = await Promise.all([this.prisma.sbomService.count(), this.prisma.sbomMapping.count({ where: { enabled: true } })]);
    return {
      github: !!this.scanner.github,
      nvdKey: !!env.NVD_API_KEY,
      npmToken: !!env.NPM_TOKEN,
      npmRegistry: env.NPM_REGISTRY_URL ?? null,
      scanCron: env.SBOM_SCAN_CRON,
      digestCron: env.SBOM_DIGEST_CRON,
      alertMin: env.SBOM_ALERT_MIN_SEVERITY,
      escalateDays: env.SBOM_ESCALATE_DAYS,
      services,
      mappings,
      running: !!this.running,
      lastRun: this.last,
    };
  }

  /** Counts per project the person can see. */
  async overview(userId: string) {
    const visible = await this.access.visibleProjectIds(userId);
    const projects = await this.prisma.project.findMany({
      where: { archivedAt: null, ...(visible ? { id: { in: visible } } : {}) },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        sbomServices: {
          select: { enabled: true, lastScanAt: true, status: true, snapshots: { where: { isLatest: true }, select: { confidence: true } } },
        },
        findings: { where: { status: { in: ACTIVE } }, select: { vulnerability: { select: { severity: true, kev: true } } } },
      },
    });
    return projects.map((p) => {
      const sev = (s: string) => p.findings.filter((f) => f.vulnerability.severity === s).length;
      const scans = p.sbomServices.map((m) => m.lastScanAt?.getTime() ?? 0).filter(Boolean);
      return {
        projectId: p.id,
        name: p.name,
        code: p.code,
        services: p.sbomServices.filter((m) => m.enabled).length,
        exact: p.sbomServices.filter((m) => m.snapshots[0]?.confidence === 'EXACT').length,
        failing: p.sbomServices.filter((m) => m.status === 'ERROR').length,
        critical: sev('CRITICAL'),
        high: sev('HIGH'),
        medium: sev('MEDIUM'),
        low: sev('LOW') + sev('UNKNOWN'),
        kev: p.findings.filter((f) => f.vulnerability.kev).length,
        lastScanAt: scans.length ? new Date(Math.max(...scans)).toISOString() : null,
      };
    });
  }

  // ── Findings and vulnerabilities ──────────────────────────────────────

  async findings(userId: string, filter: { projectId?: string; status?: string; severity?: string; q?: string }) {
    const visible = await this.access.visibleProjectIds(userId);
    if (filter.projectId && visible && !visible.includes(filter.projectId)) throw new NotFoundException('That is not in a project you can see.');
    const statuses =
      filter.status === 'ALL' ? undefined : filter.status === 'CLOSED' ? ['ACCEPTED_RISK', 'NOT_AFFECTED', 'FIXED'] : filter.status ? [filter.status] : ACTIVE;
    const q = filter.q?.trim();
    const rows = await this.prisma.securityFinding.findMany({
      where: {
        ...(filter.projectId ? { projectId: filter.projectId } : visible ? { projectId: { in: visible } } : {}),
        ...(statuses ? { status: { in: statuses } } : {}),
        ...(filter.severity ? { vulnerability: { severity: filter.severity } } : {}),
        ...(q
          ? {
              OR: [
                { packageName: { contains: q, mode: 'insensitive' as const } },
                { vulnerabilityId: { contains: q, mode: 'insensitive' as const } },
                { vulnerability: { aliases: { has: q.toUpperCase() } } },
              ],
            }
          : {}),
      },
      include: {
        vulnerability: true,
        project: { select: { name: true, code: true } },
        mapping: { select: { service: { select: { name: true } }, folder: true } },
        owner: { select: { id: true, displayName: true, email: true } },
      },
      take: 1000,
    });
    return rows
      .map((f) => ({
        id: f.id,
        projectId: f.projectId,
        project: f.project.name,
        service: f.mapping.service.name,
        mappingId: f.mappingId,
        vulnerabilityId: f.vulnerabilityId,
        aliases: f.vulnerability.aliases,
        summary: f.vulnerability.summary,
        severity: f.vulnerability.severity,
        cvss: f.vulnerability.cvss,
        kev: f.vulnerability.kev,
        packageName: f.packageName,
        installedVersion: f.installedVersion,
        fixedVersion: f.fixedVersion,
        status: f.status,
        ownerId: f.ownerId,
        owner: f.owner ? (f.owner.displayName ?? f.owner.email) : null,
        dueDate: f.dueDate?.toISOString().slice(0, 10) ?? null,
        note: f.note,
        firstSeenAt: f.firstSeenAt.toISOString(),
        closedAt: f.closedAt?.toISOString() ?? null,
      }))
      .sort(
        (a, b) =>
          Number(b.kev) - Number(a.kev) ||
          (SEVERITY_RANK[b.severity as Severity] ?? 0) - (SEVERITY_RANK[a.severity as Severity] ?? 0) ||
          (b.cvss ?? 0) - (a.cvss ?? 0) ||
          a.firstSeenAt.localeCompare(b.firstSeenAt),
      );
  }

  async vulnerability(userId: string, id: string) {
    const visible = await this.access.visibleProjectIds(userId);
    const v = await this.prisma.vulnerability.findFirst({
      where: { OR: [{ id: id.toUpperCase() }, { id }, { osvId: id }, { aliases: { has: id.toUpperCase() } }, { aliases: { has: id } }] },
    });
    if (!v) throw new NotFoundException(`${id} has not been seen in any scanned service.`);
    const findings = await this.findings(userId, { status: 'ALL', q: v.id });
    return {
      id: v.id,
      osvId: v.osvId,
      aliases: v.aliases,
      summary: v.summary,
      details: v.details,
      severity: v.severity,
      cvss: v.cvss,
      cvssVector: v.cvssVector,
      kev: v.kev,
      kevAddedAt: v.kevAddedAt?.toISOString().slice(0, 10) ?? null,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      references: v.references,
      links: {
        osv: `https://osv.dev/vulnerability/${v.osvId}`,
        nvd: v.id.startsWith('CVE-') ? `https://nvd.nist.gov/vuln/detail/${v.id}` : null,
      },
      findings: findings.filter((f) => f.vulnerabilityId === v.id && (!visible || visible.includes(f.projectId))),
    };
  }

  /**
   * One search across every project. Part of an id is enough ("11023", "2020-110", "GHSA-jpcq"),
   * and part of a package name ("lod"), optionally with @version. Answers which projects and
   * services have it on PROD.
   */
  async search(userId: string, q: string) {
    const needle = q.trim();
    if (needle.length < 2) throw new BadRequestException('Type at least 2 characters.');
    const visible = await this.access.visibleProjectIds(userId);
    const projectFilter = visible ? { projectId: { in: visible } } : {};

    // Vulnerabilities whose id, OSV id or any alias contains the text.
    const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM vulnerability
      WHERE id ILIKE ${like} OR osv_id ILIKE ${like} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE a ILIKE ${like})
      LIMIT 100`;
    const found = ids.length
      ? await this.prisma.securityFinding.findMany({
          where: { vulnerabilityId: { in: ids.map((i) => i.id) }, ...projectFilter },
          include: {
            vulnerability: { select: { id: true, aliases: true, severity: true, cvss: true, kev: true, summary: true } },
            project: { select: { name: true } },
            mapping: { select: { service: { select: { name: true } } } },
          },
        })
      : [];
    const byVuln = new Map<string, typeof found>();
    for (const f of found) byVuln.set(f.vulnerabilityId, [...(byVuln.get(f.vulnerabilityId) ?? []), f]);
    const vulnerabilities = [...byVuln.values()]
      .map((list) => {
        const v = list[0].vulnerability;
        return {
          id: v.id,
          aliases: v.aliases,
          severity: v.severity,
          cvss: v.cvss,
          kev: v.kev,
          summary: v.summary,
          findings: list.map((f) => ({
            id: f.id,
            projectId: f.projectId,
            project: f.project.name,
            service: f.mapping.service.name,
            packageName: f.packageName,
            installedVersion: f.installedVersion,
            status: f.status,
          })),
        };
      })
      .sort(
        (a, b) =>
          Number(b.kev) - Number(a.kev) ||
          (SEVERITY_RANK[b.severity as Severity] ?? 0) - (SEVERITY_RANK[a.severity as Severity] ?? 0) ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 30);

    const at = needle.lastIndexOf('@');
    const [name, version] = at > 0 ? [needle.slice(0, at), needle.slice(at + 1)] : [needle, null];
    const rows = await this.prisma.sbomPackage.findMany({
      where: {
        name: { contains: name, mode: 'insensitive' },
        ...(version ? { version: { startsWith: version } } : {}),
        snapshot: { isLatest: true, mapping: { enabled: true, ...projectFilter } },
      },
      select: {
        name: true,
        version: true,
        direct: true,
        path: true,
        snapshot: { select: { confidence: true, mapping: { select: { id: true, projectId: true, project: { select: { name: true } }, service: { select: { name: true } } } } } },
      },
      orderBy: [{ name: 'asc' }, { version: 'asc' }],
      take: 300,
    });
    return {
      query: needle,
      vulnerabilities,
      packages: rows.map((r) => ({
        name: r.name,
        version: r.version,
        direct: r.direct,
        path: r.path,
        confidence: r.snapshot.confidence,
        projectId: r.snapshot.mapping.projectId,
        project: r.snapshot.mapping.project.name,
        service: r.snapshot.mapping.service.name,
        mappingId: r.snapshot.mapping.id,
      })),
    };
  }

  /** Status, owner, due date and note of one finding. Needs edit access to its project. */
  async triage(userId: string, id: string, input: TriageInput) {
    const f = await this.prisma.securityFinding.findUnique({ where: { id } });
    if (!f) throw new NotFoundException('That finding no longer exists.');
    await this.access.check(userId, 'project', f.projectId, 'EDIT');
    if (input.status && !FINDING_STATUSES.includes(input.status as (typeof FINDING_STATUSES)[number])) {
      throw new BadRequestException(`Status is one of ${FINDING_STATUSES.join(', ')}.`);
    }
    if (input.status === 'FIXED') throw new BadRequestException('Fixed is set by the scan once the package is gone from PROD.');
    if (input.ownerId) {
      const owner = await this.prisma.appUser.findFirst({ where: { id: input.ownerId, isActive: true } });
      if (!owner) throw new BadRequestException('Pick an active person as the owner.');
    }
    const closing = input.status && input.status !== 'OPEN' && input.status !== 'IN_PLAN';
    await this.prisma.securityFinding.update({
      where: { id },
      data: {
        ...(input.status ? { status: input.status, closedAt: closing ? new Date() : null } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate ? new Date(input.dueDate) : null } : {}),
        ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
      },
    });
    const [row] = (await this.findings(userId, { status: 'ALL', projectId: f.projectId })).filter((x) => x.id === id);
    return row;
  }

  // ── The service catalog (Admin) ───────────────────────────────────────

  async services() {
    const rows = await this.prisma.sbomService.findMany({ orderBy: [{ isCore: 'desc' }, { name: 'asc' }], include: { _count: { select: { mappings: true } } } });
    return rows.map((s) => ({ id: s.id, name: s.name, aliases: s.aliases, isCore: s.isCore, mappings: s._count.mappings }));
  }

  async saveService(id: string | null, input: { name: string; aliases?: string[]; isCore?: boolean }) {
    const name = input.name.trim().toLowerCase();
    if (!/^[a-z0-9][\w.-]*$/.test(name)) throw new BadRequestException('A service name is lower case letters, numbers, dots, dashes or underscores.');
    const aliases = [...new Set((input.aliases ?? []).map((a) => a.trim().toLowerCase()).filter((a) => a && a !== name))];
    const data = { name, aliases, isCore: !!input.isCore };
    try {
      return id ? await this.prisma.sbomService.update({ where: { id }, data }) : await this.prisma.sbomService.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new BadRequestException(`There is already a service called ${name}.`);
      throw error;
    }
  }

  async removeService(id: string) {
    const used = await this.prisma.sbomMapping.count({ where: { serviceId: id } });
    if (used) throw new BadRequestException(`It is mapped in ${used} project${used === 1 ? '' : 's'}. Remove those mappings first.`);
    await this.prisma.sbomService.delete({ where: { id } });
  }

  // ── Service mapping per project ───────────────────────────────────────

  async mappings(projectId: string) {
    const [source, rows] = await Promise.all([
      this.prisma.projectSource.findUnique({ where: { projectId }, select: { repo: true, prodBranch: true } }),
      this.prisma.sbomMapping.findMany({
        where: { projectId },
        include: {
          service: { select: { name: true, isCore: true } },
          snapshots: { where: { isLatest: true }, select: { id: true, sha: true, commitUrl: true, confidence: true, checks: true, packageCount: true, createdAt: true, imageTag: true } },
          findings: { where: { status: { in: ACTIVE } }, select: { vulnerability: { select: { severity: true, kev: true } } } },
        },
      }),
    ]);
    return {
      defaults: source ? { repo: source.repo, branch: source.prodBranch } : null,
      mappings: rows
        .sort((a, b) => Number(b.service.isCore) - Number(a.service.isCore) || a.service.name.localeCompare(b.service.name))
        .map((m) => {
          const s = m.snapshots[0];
          return {
            id: m.id,
            serviceId: m.serviceId,
            service: m.service.name,
            isCore: m.service.isCore,
            repo: m.repo,
            branch: m.branch,
            folder: m.folder,
            imageTag: m.imageTag,
            enabled: m.enabled,
            status: m.status,
            message: m.message,
            lastScanAt: m.lastScanAt?.toISOString() ?? null,
            snapshot: s
              ? { id: s.id, sha: s.sha, commitUrl: s.commitUrl, confidence: s.confidence, checks: s.checks, packageCount: s.packageCount, at: s.createdAt.toISOString() }
              : null,
            counts: {
              critical: m.findings.filter((f) => f.vulnerability.severity === 'CRITICAL').length,
              high: m.findings.filter((f) => f.vulnerability.severity === 'HIGH').length,
              other: m.findings.filter((f) => !['CRITICAL', 'HIGH'].includes(f.vulnerability.severity)).length,
              kev: m.findings.filter((f) => f.vulnerability.kev).length,
            },
          };
        }),
    };
  }

  async saveMapping(projectId: string, input: MappingInput) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, archivedAt: null }, select: { id: true } });
    if (!project) throw new NotFoundException('No such project.');
    const repo = input.repo.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new BadRequestException('Pick a repository.');
    if (!input.branch?.trim()) throw new BadRequestException('Pick the PROD branch.');
    const data = {
      repo,
      branch: input.branch.trim(),
      folder: (input.folder ?? '').trim().replace(/^\/+|\/+$/g, ''),
      imageTag: input.imageTag?.trim() || null,
      enabled: input.enabled ?? true,
    };
    const saved = await this.prisma.sbomMapping.upsert({
      where: { projectId_serviceId: { projectId, serviceId: input.serviceId } },
      create: { projectId, serviceId: input.serviceId, ...data, status: 'NEVER' },
      update: data,
    });
    return saved;
  }

  async removeMapping(id: string) {
    await this.prisma.sbomMapping.deleteMany({ where: { id } });
  }

  async projectOfMapping(id: string): Promise<string> {
    const m = await this.prisma.sbomMapping.findUnique({ where: { id }, select: { projectId: true } });
    if (!m) throw new NotFoundException('No such service mapping.');
    return m.projectId;
  }

  /**
   * Auto-discover: every folder with a package.json in the repo, matched to the catalog by
   * folder name or alias. Lists matched folders, folders not in the catalog, and skipped ones.
   */
  async discover(projectId: string, repo: string, branch: string) {
    const [{ folders, skipped, truncated }, catalog, existing] = await Promise.all([
      this.scanner.packageFolders(repo, branch),
      this.prisma.sbomService.findMany(),
      this.prisma.sbomMapping.findMany({ where: { projectId }, select: { serviceId: true, folder: true, repo: true } }),
    ]);
    const matched: { folder: string; serviceId: string; service: string; mapped: boolean }[] = [];
    const unknown: string[] = [];
    for (const folder of folders) {
      const last = (folder.split('/').pop() || repo.split('/')[1]).toLowerCase();
      const service = catalog.find((s) => s.name === last || s.aliases.includes(last));
      if (!service) {
        unknown.push(folder || '(root)');
        continue;
      }
      // When two folders match one service, the shallower one wins.
      const other = matched.find((m) => m.serviceId === service.id);
      if (other && other.folder.split('/').length <= folder.split('/').length) {
        unknown.push(folder);
        continue;
      }
      if (other) matched.splice(matched.indexOf(other), 1);
      matched.push({
        folder,
        serviceId: service.id,
        service: service.name,
        mapped: existing.some((e) => e.serviceId === service.id && e.repo === repo && e.folder === folder),
      });
    }
    return { repo, branch, matched, unknown, skipped, truncated };
  }

  // ── Packages and CycloneDX ────────────────────────────────────────────

  async packages(mappingId: string, q?: string) {
    const snap = await this.prisma.sbomSnapshot.findFirst({ where: { mappingId, isLatest: true }, select: { id: true } });
    if (!snap) return [];
    const needle = q?.trim();
    const [rows, findings] = await Promise.all([
      this.prisma.sbomPackage.findMany({
        where: { snapshotId: snap.id, ...(needle ? { name: { contains: needle, mode: 'insensitive' } } : {}) },
        orderBy: [{ ecosystem: 'desc' }, { direct: 'desc' }, { name: 'asc' }],
        take: 5000,
      }),
      this.prisma.securityFinding.findMany({
        where: { mappingId, status: { in: ACTIVE } },
        select: { packageName: true, vulnerabilityId: true, vulnerability: { select: { severity: true } } },
      }),
    ]);
    return rows.map((p) => {
      const hits = findings.filter((f) => f.packageName === p.name);
      return {
        ecosystem: p.ecosystem,
        name: p.name,
        version: p.version,
        direct: p.direct,
        path: p.path,
        vulnerabilities: hits.map((h) => ({ id: h.vulnerabilityId, severity: h.vulnerability.severity })),
      };
    });
  }

  async serviceBom(mappingId: string) {
    const snap = await this.prisma.sbomSnapshot.findFirst({
      where: { mappingId, isLatest: true },
      select: { cyclonedx: true, mapping: { select: { project: { select: { code: true } }, service: { select: { name: true } } } } },
    });
    if (!snap) throw new NotFoundException('That service has not been scanned yet.');
    return { file: `${snap.mapping.project.code}-${snap.mapping.service.name}.cdx.json`, bom: snap.cyclonedx };
  }

  async projectBom(projectId: string) {
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, code: true } });
    const mappings = await this.prisma.sbomMapping.findMany({
      where: { projectId, enabled: true },
      include: {
        service: { select: { name: true } },
        snapshots: { where: { isLatest: true }, include: { packages: true } },
      },
    });
    const services = mappings
      .filter((m) => m.snapshots[0])
      .map((m) => {
        const s = m.snapshots[0];
        const meta: BomMeta = {
          project: project.name,
          service: m.service.name,
          repo: m.repo,
          branch: m.branch,
          folder: m.folder,
          sha: s.sha,
          confidence: s.confidence,
          imageTag: s.imageTag,
        };
        const packages: PackageRow[] = s.packages.map((p) => ({
          ecosystem: p.ecosystem as PackageRow['ecosystem'],
          name: p.name,
          version: p.version,
          direct: p.direct,
          path: p.path,
        }));
        return { meta, packages };
      });
    if (!services.length) throw new NotFoundException('No service of that project has been scanned yet.');
    return { file: `${project.code}.cdx.json`, bom: projectBom(project.name, services) };
  }

  // ── The bell ──────────────────────────────────────────────────────────

  async bell(userId: string) {
    const visible = await this.access.visibleProjectIds(userId);
    const rows = await this.prisma.securityAlert.findMany({
      where: {
        kind: { not: 'digest-item' },
        createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
        ...(visible ? { OR: [{ projectId: { in: visible } }, { projectId: null }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((a) => ({
      id: a.id,
      projectId: a.projectId,
      kind: a.kind,
      severity: a.severity,
      title: a.title,
      body: a.body,
      link: a.link ? new URL(a.link).pathname + new URL(a.link).search : null,
      at: a.createdAt.toISOString(),
    }));
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { getEnv, notificationConfig, NotificationConfig } from '../../config';
import { PrismaService } from '../../prisma/prisma.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { TeamsAdapter } from '../notifications/adapters/teams.adapter';
import { NotificationCard } from '../notifications/ports/notification-channel.port';
import { label } from './sbom-scanner.service';
import { NewFinding } from './vuln-matcher.service';
import { Severity, SEVERITY_RANK } from './vuln-sources';

interface Alert {
  projectId: string | null;
  kind: 'critical' | 'kev' | 'high-digest' | 'escalation' | 'first-scan' | 'not-exact';
  severity: Severity | 'INFO';
  title: string;
  facts: { title: string; value: string }[];
  lines?: string[];
  link: string;
  dedupKey: string;
  /** Only the project lead, for escalations. */
  leadsOnly?: boolean;
}

export interface AlertResult {
  sent: number;
  skipped: number;
}

/**
 * Security alerts, one per CVE per project: the bell always, Teams and email when
 * notifications are on. Critical and CISA KEV go out right after the scan; High in the
 * daily summary; anything still open after SBOM_ESCALATE_DAYS is escalated once.
 */
@Injectable()
export class SecurityAlertsService {
  private readonly logger = new Logger(SecurityAlertsService.name);
  private mailer: Transporter | null | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly teams: TeamsAdapter,
    private readonly integrations: IntegrationsService,
    @Inject(notificationConfig.KEY) private readonly config: NotificationConfig,
  ) {}

  /** Right after a scan: a summary for each service scanned for the first time, then Critical and KEV findings. */
  async afterScan(opened: NewFinding[], scannedMappingIds: string[]): Promise<AlertResult> {
    const result: AlertResult = { sent: 0, skipped: 0 };
    const firstTime = await this.firstScans(scannedMappingIds);
    for (const mappingId of firstTime) this.add(result, await this.firstScanSummary(mappingId));

    const urgent = opened.filter((f) => !firstTime.has(f.mappingId) && (f.kev || f.severity === 'CRITICAL'));
    for (const group of groupBy(urgent, (f) => `${f.projectId}|${f.vulnerabilityId}`).values()) {
      const f = group[0];
      this.add(result, await this.findingAlert(f.projectId, f.vulnerabilityId, f.kev ? 'kev' : 'critical'));
    }
    return result;
  }

  /** The daily summary (10:45): High (or the set threshold) findings since yesterday, escalations, and on Mondays the not-Exact reminder. */
  async daily(now = new Date()): Promise<AlertResult> {
    const result: AlertResult = { sent: 0, skipped: 0 };
    const min = SEVERITY_RANK[getEnv().SBOM_ALERT_MIN_SEVERITY];
    const projects = await this.prisma.project.findMany({ where: { archivedAt: null, sbomServices: { some: {} } }, select: { id: true, name: true } });
    const firstScan = new Map(
      (await this.prisma.securityAlert.findMany({ where: { kind: 'first-scan' }, select: { dedupKey: true, createdAt: true } })).map((a) => [
        a.dedupKey.replace('sbom:first:', ''),
        a.createdAt,
      ]),
    );

    for (const project of projects) {
      const open = await this.prisma.securityFinding.findMany({
        where: { projectId: project.id, status: { in: ['OPEN', 'IN_PLAN'] } },
        include: { vulnerability: true, mapping: { include: { service: { select: { name: true } } } } },
      });

      // Digest: at or above the threshold, below Critical and not in KEV (those went out already), and not part of a first-scan summary.
      const digest = open.filter((f) => {
        const rank = SEVERITY_RANK[f.vulnerability.severity as Severity] ?? 0;
        const since = firstScan.get(f.mappingId);
        return rank >= min && f.vulnerability.severity !== 'CRITICAL' && !f.vulnerability.kev && (!since || f.firstSeenAt > since);
      });
      const fresh = await this.notYet(digest.map((f) => `sbom:digest:${project.id}:${f.vulnerabilityId}`));
      const items = digest.filter((f) => fresh.has(`sbom:digest:${project.id}:${f.vulnerabilityId}`));
      if (items.length) {
        const byVuln = groupBy(items, (f) => f.vulnerabilityId);
        const lines = [...byVuln.values()].map((g) => {
          const v = g[0].vulnerability;
          return `${v.id} (${v.severity}${v.cvss != null ? ` ${v.cvss}` : ''}) · ${g[0].packageName} ${g[0].installedVersion}${g[0].fixedVersion ? ` → ${g[0].fixedVersion}` : ''} · ${[...new Set(g.map((x) => x.mapping.service.name))].join(', ')}`;
        });
        this.add(
          result,
          await this.send({
            projectId: project.id,
            kind: 'high-digest',
            severity: 'HIGH',
            title: `${byVuln.size} new vulnerabilit${byVuln.size === 1 ? 'y' : 'ies'} in ${project.name}`,
            facts: [{ title: 'Project', value: project.name }],
            lines,
            link: this.link(project.id),
            dedupKey: `sbom:digest-run:${project.id}:${now.toISOString().slice(0, 10)}`,
          }),
        );
        // One line per CVE per project: remember each, so tomorrow's summary only has newer ones.
        await this.remember(items.map((f) => `sbom:digest:${project.id}:${f.vulnerabilityId}`), project.id);
      }

      // Escalation once a finding has stayed open too long.
      const cutoff = new Date(now.getTime() - getEnv().SBOM_ESCALATE_DAYS * 86_400_000);
      const overdue = open.filter(
        (f) => f.status === 'OPEN' && f.firstSeenAt < cutoff && (SEVERITY_RANK[f.vulnerability.severity as Severity] ?? 0) >= min,
      );
      for (const group of groupBy(overdue, (f) => f.vulnerabilityId).values()) {
        this.add(result, await this.findingAlert(project.id, group[0].vulnerabilityId, 'escalation'));
      }

      // Mondays: services whose SBOM is not Exact, so the team fixes the build rules.
      if (weekday(now) === 'Mon') {
        const notExact = await this.prisma.sbomMapping.findMany({
          where: { projectId: project.id, enabled: true, snapshots: { some: { isLatest: true, confidence: { not: 'EXACT' } } } },
          include: { service: { select: { name: true } }, snapshots: { where: { isLatest: true }, select: { confidence: true, checks: true } } },
        });
        if (notExact.length) {
          this.add(
            result,
            await this.send({
              projectId: project.id,
              kind: 'not-exact',
              severity: 'INFO',
              title: `${notExact.length} service${notExact.length === 1 ? '' : 's'} in ${project.name} without an Exact SBOM`,
              facts: [{ title: 'Why it matters', value: 'Findings are only certain when the lockfile is what PROD runs.' }],
              lines: notExact.map((m) => {
                const s = m.snapshots[0];
                const failing = ((s?.checks ?? []) as { ok: boolean; label: string }[]).filter((c) => !c.ok).map((c) => c.label);
                return `${m.service.name} · ${label(s?.confidence ?? '')}${failing.length ? ` · fix: ${failing.join('; ')}` : ''}`;
              }),
              link: this.link(project.id, 'services'),
              dedupKey: `sbom:exact:${project.id}:${now.toISOString().slice(0, 10)}`,
            }),
          );
        }
      }
    }
    return result;
  }

  private async firstScans(mappingIds: string[]): Promise<Set<string>> {
    if (!mappingIds.length) return new Set();
    const done = await this.prisma.securityAlert.findMany({
      where: { dedupKey: { in: mappingIds.map((id) => `sbom:first:${id}`) } },
      select: { dedupKey: true },
    });
    const seen = new Set(done.map((d) => d.dedupKey.replace('sbom:first:', '')));
    const withSnapshot = await this.prisma.sbomSnapshot.findMany({
      where: { mappingId: { in: mappingIds }, isLatest: true },
      select: { mappingId: true },
    });
    return new Set(withSnapshot.map((s) => s.mappingId).filter((id) => !seen.has(id)));
  }

  private async firstScanSummary(mappingId: string): Promise<boolean> {
    const m = await this.prisma.sbomMapping.findUniqueOrThrow({
      where: { id: mappingId },
      include: {
        project: { select: { id: true, name: true } },
        service: { select: { name: true } },
        snapshots: { where: { isLatest: true }, select: { confidence: true, packageCount: true } },
        findings: { where: { status: { not: 'FIXED' } }, include: { vulnerability: { select: { severity: true, kev: true } } } },
      },
    });
    const count = (s: string) => m.findings.filter((f) => f.vulnerability.severity === s).length;
    const kev = m.findings.filter((f) => f.vulnerability.kev).length;
    const snap = m.snapshots[0];
    return this.send({
      projectId: m.projectId,
      kind: 'first-scan',
      severity: count('CRITICAL') || kev ? 'CRITICAL' : count('HIGH') ? 'HIGH' : 'INFO',
      title: `First security scan of ${m.service.name} in ${m.project.name}`,
      facts: [
        { title: 'Packages', value: `${snap?.packageCount ?? 0} · ${label(snap?.confidence ?? '')}` },
        { title: 'Findings', value: `${count('CRITICAL')} critical · ${count('HIGH')} high · ${count('MEDIUM')} medium · ${count('LOW')} low` },
        ...(kev ? [{ title: 'Actively exploited (CISA KEV)', value: String(kev) }] : []),
        { title: 'Next step', value: 'Triage them in Lime EOL: give each an owner and a due date.' },
      ],
      link: this.link(m.projectId),
      dedupKey: `sbom:first:${mappingId}`,
    });
  }

  private async findingAlert(projectId: string, vulnerabilityId: string, kind: 'critical' | 'kev' | 'escalation'): Promise<boolean> {
    const [project, vuln, findings] = await Promise.all([
      this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } }),
      this.prisma.vulnerability.findUniqueOrThrow({ where: { id: vulnerabilityId } }),
      this.prisma.securityFinding.findMany({
        where: { projectId, vulnerabilityId, status: { not: 'FIXED' } },
        include: { mapping: { include: { service: { select: { name: true } } } } },
      }),
    ]);
    if (!findings.length) return false;
    const f = findings[0];
    const days = Math.floor((Date.now() - Math.min(...findings.map((x) => x.firstSeenAt.getTime()))) / 86_400_000);
    return this.send({
      projectId,
      kind,
      severity: vuln.severity as Severity,
      title:
        kind === 'escalation'
          ? `Still open after ${days} days: ${vuln.id} in ${project.name}`
          : `${vuln.kev ? 'Actively exploited' : 'Critical'}: ${vuln.id} in ${project.name}`,
      facts: [
        { title: 'Severity', value: `${vuln.severity}${vuln.cvss != null ? ` · CVSS ${vuln.cvss}` : ''}${vuln.kev ? ' · in CISA KEV' : ''}` },
        { title: 'Package', value: `${f.packageName} ${f.installedVersion}` },
        { title: 'Fixed in', value: f.fixedVersion ?? 'No fix published yet' },
        { title: 'Services', value: [...new Set(findings.map((x) => x.mapping.service.name))].join(', ') },
        ...(vuln.summary ? [{ title: 'What it is', value: vuln.summary.slice(0, 300) }] : []),
      ],
      link: this.link(projectId, undefined, vuln.id),
      dedupKey: `sbom:${kind === 'escalation' ? 'esc' : 'now'}:${projectId}:${vulnerabilityId}`,
      leadsOnly: kind === 'escalation',
    });
  }

  /** Sends once per dedupKey. The bell always gets it; Teams and email only when notifications are on. */
  private async send(alert: Alert): Promise<boolean> {
    if (await this.prisma.securityAlert.findUnique({ where: { dedupKey: alert.dedupKey } })) return false;

    await this.prisma.securityAlert.create({
      data: {
        projectId: alert.projectId,
        kind: alert.kind,
        severity: alert.severity,
        title: alert.title.slice(0, 300),
        body: [...alert.facts.map((f) => `${f.title}: ${f.value}`), ...(alert.lines ?? [])].join('\n').slice(0, 4000),
        link: alert.link,
        dedupKey: alert.dedupKey,
      },
    });
    if (!this.config.enabled) return true;

    const people = alert.projectId ? await this.recipients(alert.projectId, alert.leadsOnly) : [];
    const card: NotificationCard = {
      severity: alert.severity === 'CRITICAL' || alert.severity === 'HIGH' ? 'attention' : alert.severity === 'INFO' ? 'good' : 'warning',
      heading: alert.kind === 'escalation' ? 'Security escalation' : 'Security',
      title: alert.title,
      facts: alert.facts,
      mentions: people.map((p) => ({ upn: p.email, name: p.name })),
      actions: [{ title: 'Open in Lime EOL', url: alert.link }],
      ...(alert.lines?.length ? { sections: [{ heading: 'Findings', lines: alert.lines.slice(0, 40) }] } : {}),
    };

    try {
      // Security has its own channel when SECURITY_TEAMS_WEBHOOK_URL is set; otherwise the project's, else the default.
      const own = getEnv().SECURITY_TEAMS_WEBHOOK_URL;
      const project = alert.projectId && !own
        ? await this.prisma.project.findUnique({ where: { id: alert.projectId }, select: { teamsIntegrationId: true } })
        : null;
      const channelId = own ? null : await this.integrations.effectiveId('TEAMS', project?.teamsIntegrationId ?? null);
      const channel = own ? { name: 'SBOM alerts', url: own } : channelId ? await this.integrations.teamsUrl(channelId) : null;
      await (channel ? this.teams.sendTo(channel, card) : this.teams.send(card));
    } catch (error) {
      this.logger.warn(`Could not post "${alert.title}" to Teams: ${message(error)}`);
    }

    await this.email(people.map((p) => p.email), alert);
    return true;
  }

  /** Marks keys as announced without a message of their own (each CVE line of a summary). */
  private async remember(keys: string[], projectId: string): Promise<void> {
    await this.prisma.securityAlert.createMany({
      data: keys.map((dedupKey) => ({ projectId, kind: 'digest-item', severity: 'HIGH', title: dedupKey, dedupKey })),
      skipDuplicates: true,
    });
  }

  private async notYet(keys: string[]): Promise<Set<string>> {
    if (!keys.length) return new Set();
    const done = await this.prisma.securityAlert.findMany({ where: { dedupKey: { in: keys } }, select: { dedupKey: true } });
    const seen = new Set(done.map((d) => d.dedupKey));
    return new Set(keys.filter((k) => !seen.has(k)));
  }

  /** The project's engineers (only the lead when asked), active ones with an email. */
  private async recipients(projectId: string, leadsOnly = false): Promise<{ email: string; name: string }[]> {
    const rows = await this.prisma.projectEngineer.findMany({
      where: { projectId, ...(leadsOnly ? { isLead: true } : {}), user: { isActive: true } },
      select: { user: { select: { email: true, displayName: true } } },
    });
    return rows.map((r) => ({ email: r.user.email, name: r.user.displayName ?? r.user.email }));
  }

  private async email(to: string[], alert: Alert): Promise<void> {
    if (!to.length || this.config.dryRun || !this.config.smtp.host) return;
    this.mailer ??= createTransport({
      host: this.config.smtp.host,
      port: this.config.smtp.port ?? 587,
      secure: this.config.smtp.port === 465,
      auth: this.config.smtp.user ? { user: this.config.smtp.user, pass: this.config.smtp.pass ?? '' } : undefined,
    });
    const text = [
      alert.title,
      '',
      ...alert.facts.map((f) => `${f.title}: ${f.value}`),
      ...(alert.lines?.length ? ['', ...alert.lines] : []),
      '',
      `Open in Lime EOL: ${alert.link}`,
    ].join('\n');
    try {
      await this.mailer.sendMail({ from: this.config.mailFrom ?? this.config.smtp.user, to, subject: `[Lime EOL] ${alert.title}`, text });
    } catch (error) {
      this.logger.warn(`Could not email "${alert.title}": ${message(error)}`);
    }
  }

  private link(projectId: string, tab?: string, vuln?: string): string {
    const base = getEnv().APP_BASE_URL.replace(/\/$/, '');
    const q = new URLSearchParams({ project: projectId, ...(tab ? { tab } : {}), ...(vuln ? { vuln } : {}) });
    return `${base}/security?${q}`;
  }

  private add(result: AlertResult, sent: boolean): void {
    if (sent) result.sent++;
    else result.skipped++;
  }
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}

function weekday(now: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: getEnv().TZ, weekday: 'short' }).format(now);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
export type FindingStatus = 'OPEN' | 'IN_PLAN' | 'ACCEPTED_RISK' | 'NOT_AFFECTED' | 'FIXED';
export type Confidence = 'EXACT' | 'RESOLVED' | 'ESTIMATE' | 'OUT_OF_SYNC';

export interface SecurityStatus {
  github: boolean;
  nvdKey: boolean;
  npmToken: boolean;
  npmRegistry: string | null;
  scanCron: string;
  digestCron: string;
  alertMin: Severity;
  escalateDays: number;
  services: number;
  mappings: number;
  running: boolean;
  lastRun: RunSummary | null;
}

export interface RunSummary {
  at: string;
  services: number;
  failed: number;
  match: { checkedPackages: number; advisories: number; opened: number; closed: number; errors: string[] };
  alerts: { sent: number; skipped: number };
  messages: string[];
}

export interface ProjectCounts {
  projectId: string;
  name: string;
  code: string;
  services: number;
  exact: number;
  failing: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  kev: number;
  lastScanAt: string | null;
}

export interface Finding {
  id: string;
  projectId: string;
  project: string;
  service: string;
  mappingId: string;
  vulnerabilityId: string;
  aliases: string[];
  summary: string | null;
  severity: Severity;
  cvss: number | null;
  kev: boolean;
  packageName: string;
  installedVersion: string;
  fixedVersion: string | null;
  status: FindingStatus;
  ownerId: string | null;
  owner: string | null;
  dueDate: string | null;
  note: string | null;
  firstSeenAt: string;
  closedAt: string | null;
}

export interface VulnDetail {
  id: string;
  osvId: string;
  aliases: string[];
  summary: string | null;
  details: string | null;
  severity: Severity;
  cvss: number | null;
  cvssVector: string | null;
  kev: boolean;
  kevAddedAt: string | null;
  publishedAt: string | null;
  references: { type: string; url: string }[];
  links: { osv: string; nvd: string | null };
  findings: Finding[];
}

export interface BuildCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface Mapping {
  id: string;
  serviceId: string;
  service: string;
  isCore: boolean;
  repo: string;
  branch: string;
  folder: string;
  imageTag: string | null;
  enabled: boolean;
  status: 'NEVER' | 'OK' | 'WARN' | 'ERROR';
  message: string | null;
  lastScanAt: string | null;
  snapshot: {
    id: string;
    sha: string;
    commitUrl: string;
    confidence: Confidence;
    checks: BuildCheck[];
    packageCount: number;
    at: string;
  } | null;
  counts: { critical: number; high: number; other: number; kev: number };
}

export interface MappingList {
  defaults: { repo: string; branch: string } | null;
  mappings: Mapping[];
}

export interface CatalogService {
  id: string;
  name: string;
  aliases: string[];
  isCore: boolean;
  mappings: number;
}

export interface PackageRow {
  ecosystem: 'npm' | 'platform';
  name: string;
  version: string;
  direct: boolean;
  path: string | null;
  vulnerabilities: { id: string; severity: Severity }[];
}

export interface Discovery {
  repo: string;
  branch: string;
  matched: { folder: string; serviceId: string; service: string; mapped: boolean }[];
  unknown: string[];
  skipped: string[];
  truncated: boolean;
}

export interface SearchResult {
  query: string;
  vulnerabilities: {
    id: string;
    aliases: string[];
    severity: Severity;
    cvss: number | null;
    kev: boolean;
    summary: string | null;
    findings: { id: string; projectId: string; project: string; service: string; packageName: string; installedVersion: string; status: FindingStatus }[];
  }[];
  packages: {
    name: string;
    version: string;
    direct: boolean;
    path: string | null;
    confidence: Confidence;
    projectId: string;
    project: string;
    service: string;
    mappingId: string;
  }[];
}

export const SEVERITY_COLOUR: Record<Severity, string> = {
  CRITICAL: 'var(--color-overdue)',
  HIGH: '#ea580c',
  MEDIUM: 'var(--color-soon)',
  LOW: 'var(--muted-foreground)',
  UNKNOWN: 'var(--muted-foreground)',
};

export const STATUS_LABEL: Record<FindingStatus, string> = {
  OPEN: 'Open',
  IN_PLAN: 'In plan',
  ACCEPTED_RISK: 'Accepted risk',
  NOT_AFFECTED: 'Not affected',
  FIXED: 'Fixed',
};

export const CONFIDENCE: Record<Confidence, { label: string; colour: string; help: string }> = {
  EXACT: { label: 'Exact', colour: 'var(--color-good)', help: 'All 4 build rules pass: the lockfile is what really runs in PROD.' },
  RESOLVED: { label: 'Resolved', colour: 'var(--color-soon)', help: 'A full list worked out at scan time, but not every build rule passes, so PROD may differ.' },
  ESTIMATE: { label: 'Estimate', colour: 'var(--color-overdue)', help: 'Only the direct packages from package.json are known.' },
  OUT_OF_SYNC: { label: 'Out of sync', colour: 'var(--color-overdue)', help: 'The lockfile does not match package.json.' },
};

export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** "0 10 * * *" → "10:00 daily". */
export function cronLabel(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|\d)$/.exec(cron.trim());
  if (!m) return cron;
  const time = `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`;
  return m[3] === '*' ? `${time} daily` : `${time} on ${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][+m[3]]}`;
}

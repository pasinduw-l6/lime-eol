import { getEnv } from '../../config/env.validation';

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };

export interface OsvVuln {
  id: string;
  summary?: string;
  details?: string;
  aliases?: string[];
  modified?: string;
  published?: string;
  severity?: { type: string; score: string }[];
  database_specific?: { severity?: string };
  affected?: {
    package?: { ecosystem?: string; name?: string };
    ranges?: { type?: string; events?: { introduced?: string; fixed?: string; last_affected?: string }[] }[];
    versions?: string[];
  }[];
  references?: { type?: string; url?: string }[];
}

export interface NvdScore {
  score: number | null;
  severity: Severity;
  vector: string | null;
  published: string | null;
  description: string | null;
}

const UA = { 'User-Agent': 'lime-eol-sbom' };

async function json<T>(url: string, init: RequestInit = {}, timeout = 30_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new Error(`${new URL(url).host} could not be reached.`);
  }
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
  return (await response.json()) as T;
}

/** For each { name, version }, the ids of the OSV advisories that affect it. Up to 1000 per call. */
export async function osvQueryBatch(packages: { name: string; version: string }[]): Promise<string[][]> {
  const base = getEnv().OSV_API_BASE.replace(/\/$/, '');
  const out: string[][] = [];
  for (let i = 0; i < packages.length; i += 1000) {
    const chunk = packages.slice(i, i + 1000);
    const data = await json<{ results: { vulns?: { id: string }[] }[] }>(
      `${base}/querybatch`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queries: chunk.map((p) => ({ package: { name: p.name, ecosystem: 'npm' }, version: p.version })) }),
      },
      60_000,
    );
    for (const r of data.results) out.push((r.vulns ?? []).map((v) => v.id));
  }
  return out;
}

export function osvVuln(id: string): Promise<OsvVuln> {
  return json<OsvVuln>(`${getEnv().OSV_API_BASE.replace(/\/$/, '')}/vulns/${encodeURIComponent(id)}`);
}

/** CISA's Known Exploited Vulnerabilities list: CVE → date added. */
export async function kevCatalog(): Promise<Map<string, string>> {
  const data = await json<{ vulnerabilities: { cveID: string; dateAdded: string }[] }>(
    'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
    {},
    60_000,
  );
  return new Map(data.vulnerabilities.map((v) => [v.cveID.toUpperCase(), v.dateAdded]));
}

let nvdNext = 0;

/** NVD's score for one CVE. When NVD says "too many requests" (429), waits out its 30 s window and tries once more. */
export async function nvdScore(cve: string): Promise<NvdScore | null> {
  try {
    return await nvdOnce(cve);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('429')) throw error;
    await new Promise((r) => setTimeout(r, 35_000));
    return nvdOnce(cve);
  }
}

/** Paced to NVD's limit: 50 calls / 30 s with NVD_API_KEY, 5 without. */
async function nvdOnce(cve: string): Promise<NvdScore | null> {
  const key = getEnv().NVD_API_KEY;
  const gap = key ? 700 : 6500;
  const wait = nvdNext - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  nvdNext = Date.now() + gap;

  const data = await json<{
    vulnerabilities?: {
      cve: {
        published?: string;
        descriptions?: { lang: string; value: string }[];
        metrics?: Record<string, { cvssData: { baseScore?: number; baseSeverity?: string; vectorString?: string }; baseSeverity?: string }[]>;
      };
    }[];
  }>(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${encodeURIComponent(cve)}`, key ? { headers: { apiKey: key } } : {});
  const item = data.vulnerabilities?.[0]?.cve;
  if (!item) return null;
  const metric = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2']
    .map((k) => item.metrics?.[k]?.[0])
    .find(Boolean);
  return {
    score: metric?.cvssData.baseScore ?? null,
    severity: toSeverity(metric?.cvssData.baseSeverity ?? metric?.baseSeverity),
    vector: metric?.cvssData.vectorString ?? null,
    published: item.published ?? null,
    description: item.descriptions?.find((d) => d.lang === 'en')?.value ?? null,
  };
}

export function toSeverity(value: string | undefined | null): Severity {
  switch ((value ?? '').toUpperCase()) {
    case 'CRITICAL':
      return 'CRITICAL';
    case 'HIGH':
      return 'HIGH';
    case 'MODERATE':
    case 'MEDIUM':
      return 'MEDIUM';
    case 'LOW':
      return 'LOW';
    default:
      return 'UNKNOWN';
  }
}

export function severityFromScore(score: number | null | undefined): Severity {
  if (score == null) return 'UNKNOWN';
  if (score >= 9) return 'CRITICAL';
  if (score >= 7) return 'HIGH';
  if (score >= 4) return 'MEDIUM';
  if (score > 0) return 'LOW';
  return 'UNKNOWN';
}

/** The main id we file a vulnerability under: its CVE when it has one. */
export function primaryId(v: OsvVuln): string {
  return [v.id, ...(v.aliases ?? [])].find((a) => /^CVE-\d{4}-\d+$/i.test(a))?.toUpperCase() ?? v.id;
}

import { satisfies, validRange } from 'semver';

export interface PackageRow {
  ecosystem: 'npm' | 'platform';
  name: string;
  version: string;
  direct: boolean;
  /** How it is pulled in, e.g. "express > body-parser". Null for direct packages. */
  path: string | null;
}

export interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface SyncProblem {
  name: string;
  wanted: string;
  locked: string | null;
}

export function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Runtime packages only (devDependencies left out), from package-lock.json v1, v2 or v3. */
export function packagesFromLock(lockText: string): PackageRow[] {
  const lock = parseJson<{
    lockfileVersion?: number;
    packages?: Record<string, { name?: string; version?: string; dev?: boolean; link?: boolean; extraneous?: boolean }>;
    dependencies?: Record<string, LockV1Dep>;
  }>(lockText);
  if (!lock) throw new Error('package-lock.json is not valid JSON.');

  const rows = new Map<string, PackageRow>();
  const add = (row: PackageRow) => {
    const key = `${row.name}@${row.version}`;
    const seen = rows.get(key);
    // Keep the shortest route, and "direct" when any copy is direct.
    if (!seen || (row.direct && !seen.direct) || (!seen.direct && (row.path?.length ?? 0) < (seen.path?.length ?? 0))) rows.set(key, row);
  };

  if (lock.packages && Object.keys(lock.packages).length > 0) {
    const root = lock.packages[''] as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> } | undefined;
    const directNames = new Set([...Object.keys(root?.dependencies ?? {}), ...Object.keys(root?.optionalDependencies ?? {})]);
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (!key || !entry || entry.dev || entry.link || entry.extraneous || !entry.version) continue;
      if (!key.includes('node_modules/')) continue; // workspace folders
      const chain = key.split(/(?:^|\/)node_modules\//).filter(Boolean);
      const name = entry.name ?? chain[chain.length - 1];
      const direct = chain.length === 1 && directNames.has(name);
      add({ ecosystem: 'npm', name, version: entry.version, direct, path: chain.length > 1 ? chain.join(' > ') : null });
    }
    return [...rows.values()];
  }

  // lockfileVersion 1: a nested dependencies tree.
  const walk = (deps: Record<string, LockV1Dep> | undefined, trail: string[]) => {
    for (const [name, dep] of Object.entries(deps ?? {})) {
      if (!dep || dep.dev || !dep.version) continue;
      const chain = [...trail, name];
      add({ ecosystem: 'npm', name, version: dep.version, direct: trail.length === 0, path: chain.length > 1 ? chain.join(' > ') : null });
      walk(dep.dependencies, chain);
    }
  };
  walk(lock.dependencies, []);
  return [...rows.values()];
}

interface LockV1Dep {
  version?: string;
  dev?: boolean;
  dependencies?: Record<string, LockV1Dep>;
}

/**
 * Direct packages whose lockfile version does not satisfy package.json, e.g. express wanted
 * "^4.20.0" but locked at 4.16.4. Ranges npm cannot check (git URLs, file:, aliases) are skipped.
 */
export function lockProblems(pkg: PackageJson, lockText: string): SyncProblem[] {
  const lock = parseJson<{
    packages?: Record<string, { version?: string }>;
    dependencies?: Record<string, { version?: string }>;
  }>(lockText);
  if (!lock) return [{ name: 'package-lock.json', wanted: 'valid JSON', locked: null }];
  const wanted = { ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const problems: SyncProblem[] = [];
  for (const [name, range] of Object.entries(wanted)) {
    const locked = lock.packages?.[`node_modules/${name}`]?.version ?? lock.dependencies?.[name]?.version ?? null;
    const optional = !!pkg.optionalDependencies?.[name];
    if (!locked) {
      if (!optional) problems.push({ name, wanted: range, locked: null });
      continue;
    }
    if (!validRange(range)) continue;
    if (!satisfies(locked, range, { includePrerelease: true })) problems.push({ name, wanted: range, locked });
  }
  return problems;
}

/** Only the direct runtime packages, when there is no usable lockfile. Versions are the lowest the range allows. */
export function packagesFromManifest(pkg: PackageJson): PackageRow[] {
  return Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}) })
    .map(([name, range]) => ({ name, version: range.trim().match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0] ?? null }))
    .filter((p): p is { name: string; version: string } => !!p.version)
    .map((p) => ({ ecosystem: 'npm' as const, name: p.name, version: p.version, direct: true, path: null }));
}

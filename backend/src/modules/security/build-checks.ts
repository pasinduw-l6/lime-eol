import { lockProblems, PackageJson, SyncProblem } from './lockfile';

export type CheckKey = 'npmrc' | 'lockfile' | 'build-script' | 'committed-together';

export interface BuildCheck {
  key: CheckKey;
  label: string;
  ok: boolean;
  detail: string;
}

export interface CheckInput {
  npmrc: string | null;
  packageJson: PackageJson | null;
  lockText: string | null;
  buildScript: string | null;
  buildScriptPath: string;
  /** Files changed by the newest commit that touched package.json, or null when unknown. */
  lastPackageChange: { sha: string; files: string[] } | null;
  packagePath: string;
  lockPath: string;
}

export interface CheckResult {
  checks: BuildCheck[];
  problems: SyncProblem[];
  lockUsable: boolean;
}

/** The four rules a service must pass for its SBOM to be Exact. */
export function runBuildChecks(input: CheckInput): CheckResult {
  const problems = input.packageJson && input.lockText ? lockProblems(input.packageJson, input.lockText) : [];
  const lockUsable = !!input.lockText && problems.length === 0;

  const npmrcOk = !!input.npmrc && /^\s*replace-registry-host\s*=\s*always\s*$/m.test(input.npmrc);

  const script = input.buildScript ?? '';
  const usesCi = /\bnpm\s+ci\b/.test(script);
  const deletesLock = /\brm\s+(-\w+\s+)*\S*package-lock\.json/.test(script);
  const scriptOk = !!input.buildScript && usesCi && !deletesLock;

  const change = input.lastPackageChange;
  const togetherOk = !!change && change.files.includes(input.lockPath);

  return {
    problems,
    lockUsable,
    checks: [
      {
        key: 'npmrc',
        label: '.npmrc has replace-registry-host=always',
        ok: npmrcOk,
        detail: !input.npmrc ? 'No .npmrc found.' : npmrcOk ? 'Set.' : 'replace-registry-host=always is missing.',
      },
      {
        key: 'lockfile',
        label: 'A fresh package-lock.json is committed',
        ok: lockUsable,
        detail: !input.lockText
          ? `No ${input.lockPath} on the PROD branch.`
          : problems.length
            ? `Out of sync with package.json: ${problems
                .slice(0, 3)
                .map((p) => `${p.name} wants ${p.wanted}, lockfile has ${p.locked ?? 'nothing'}`)
                .join('; ')}${problems.length > 3 ? ` and ${problems.length - 3} more` : ''}.`
            : 'Matches package.json.',
      },
      {
        key: 'build-script',
        label: 'The build uses npm ci and keeps the lockfile',
        ok: scriptOk,
        detail: !input.buildScript
          ? `No ${input.buildScriptPath} found.`
          : deletesLock
            ? 'The build script deletes package-lock.json.'
            : usesCi
              ? 'Uses npm ci.'
              : 'The build script does not use npm ci.',
      },
      {
        key: 'committed-together',
        label: 'package.json changes are committed with the lockfile',
        ok: togetherOk,
        detail: !change
          ? 'Could not find the last change to package.json.'
          : togetherOk
            ? `The last change (${change.sha.slice(0, 7)}) updated both.`
            : `The last change to package.json (${change.sha.slice(0, 7)}) did not update the lockfile.`,
      },
    ],
  };
}

export type Confidence = 'EXACT' | 'RESOLVED' | 'ESTIMATE' | 'OUT_OF_SYNC';

/**
 * EXACT: all four rules pass. OUT_OF_SYNC: the lockfile disagrees with package.json.
 * RESOLVED: a full list we worked out (or a lockfile that matches while another rule fails).
 * ESTIMATE: only the direct packages from package.json.
 */
export function confidenceOf(result: CheckResult, source: 'lock' | 'resolved' | 'manifest'): Confidence {
  if (source === 'manifest') return 'ESTIMATE';
  if (result.problems.length > 0) return 'OUT_OF_SYNC';
  if (source === 'lock' && result.checks.every((c) => c.ok)) return 'EXACT';
  return 'RESOLVED';
}

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnv } from '../../config/env.validation';

const TIMEOUT_MS = 180_000;

/**
 * Works out the full package tree for a package.json without installing anything:
 * `npm install --package-lock-only --omit=dev --ignore-scripts --legacy-peer-deps` in an empty temp folder.
 * No package code runs. The repo's .npmrc is used without any credentials it holds; the
 * existing registry token from NPM_TOKEN is added for the private registry (read only).
 * Returns the package-lock.json text, or throws with npm's reason.
 */
export async function resolveLockfile(packageJson: string, repoNpmrc: string | null): Promise<string> {
  const env = getEnv();
  const dir = await mkdtemp(join(tmpdir(), 'sbom-'));
  try {
    await writeFile(join(dir, 'package.json'), packageJson);
    await writeFile(join(dir, '.npmrc'), npmrcFor(repoNpmrc, env.NPM_REGISTRY_URL, env.NPM_TOKEN));
    await run(
      'npm',
      // legacy-peer-deps: older Angular projects have peer conflicts their own builds ignore the same way.
      ['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', '--loglevel=error'],
      dir,
    );
    return await readFile(join(dir, 'package-lock.json'), 'utf8');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The repo's .npmrc minus any secrets, plus our registry and token. Exported for tests. */
export function npmrcFor(repoNpmrc: string | null, registry: string | undefined, token: string | undefined): string {
  const kept = (repoNpmrc ?? '')
    .split(/\r?\n/)
    .filter((line) => !/(_authToken|_auth|_password|username|always-auth|\$\{)/i.test(line))
    .filter((line) => !(registry && /^\s*registry\s*=/.test(line)));
  const lines = [...kept, 'ignore-scripts=true', 'audit=false', 'fund=false'];
  if (registry) {
    lines.push(`registry=${registry}`);
    if (token) lines.push(`//${registry.replace(/^https?:\/\//, '').replace(/\/?$/, '/')}:_authToken=${token}`);
  }
  return lines.join('\n') + '\n';
}

function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        // Only what npm needs; nothing from the server's own settings leaks in.
        env: { PATH: process.env['PATH'] ?? '', HOME: cwd, npm_config_cache: join(cwd, '.cache'), npm_config_userconfig: join(cwd, '.npmrc') },
      },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        const reason = (stderr || error.message).split('\n').find((l) => /ERR|error/i.test(l)) ?? error.message;
        reject(new Error(`npm could not resolve the packages: ${reason.replace(/_authToken=\S+/g, '_authToken=***').slice(0, 300)}`));
      },
    );
  });
}

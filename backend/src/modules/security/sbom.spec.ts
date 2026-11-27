import { confidenceOf, runBuildChecks } from './build-checks';
import { purlOf, serviceBom } from './cyclonedx';
import { affectedFromOsv, fixedVersionFor } from './fixed-version';
import { lockProblems, packagesFromLock, packagesFromManifest } from './lockfile';
import { npmrcFor } from './npm-resolver';
import { finalImage, platformFromDockerfiles } from './platform';
import { primaryId, severityFromScore, toSeverity } from './vuln-sources';

const LOCK_V3 = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': { name: 'report-generator', dependencies: { express: '^4.20.0' }, devDependencies: { jest: '^29.0.0' } },
    'node_modules/express': { version: '4.21.0' },
    'node_modules/body-parser': { version: '1.20.3' },
    'node_modules/express/node_modules/qs': { version: '6.13.0' },
    'node_modules/jest': { version: '29.7.0', dev: true },
    'node_modules/@scope/lib': { version: '1.0.0' },
  },
});

describe('packagesFromLock', () => {
  it('reads v3 lockfiles, leaves dev packages out and keeps the path of nested ones', () => {
    const rows = packagesFromLock(LOCK_V3);
    expect(rows.map((r) => `${r.name}@${r.version}`).sort()).toEqual(['@scope/lib@1.0.0', 'body-parser@1.20.3', 'express@4.21.0', 'qs@6.13.0']);
    expect(rows.find((r) => r.name === 'express')?.direct).toBe(true);
    expect(rows.find((r) => r.name === 'body-parser')?.direct).toBe(false);
    expect(rows.find((r) => r.name === 'qs')?.path).toBe('express > qs');
  });

  it('reads v1 lockfiles', () => {
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { lodash: { version: '4.17.20', dependencies: { tiny: { version: '1.0.0' } } }, mocha: { version: '10.0.0', dev: true } },
    });
    expect(packagesFromLock(v1).map((r) => `${r.name}@${r.version}:${r.direct}`)).toEqual(['lodash@4.17.20:true', 'tiny@1.0.0:false']);
  });
});

describe('lockProblems', () => {
  it('finds a lockfile behind package.json (the DFCC report-generator case)', () => {
    const lock = JSON.stringify({ packages: { 'node_modules/express': { version: '4.16.4' } } });
    expect(lockProblems({ dependencies: { express: '4.20.0' } }, lock)).toEqual([{ name: 'express', wanted: '4.20.0', locked: '4.16.4' }]);
  });

  it('passes a matching lockfile and skips ranges npm cannot check', () => {
    expect(lockProblems({ dependencies: { express: '^4.20.0', mine: 'git+https://x/y.git' }, devDependencies: { jest: '^29.0.0' } }, LOCK_V3)).toEqual([
      { name: 'mine', wanted: 'git+https://x/y.git', locked: null },
    ]);
  });
});

describe('build checks', () => {
  const base = {
    npmrc: 'registry=https://npm.example.com/\nreplace-registry-host=always\n',
    packageJson: { dependencies: { express: '^4.20.0' }, devDependencies: { jest: '^29.0.0' } },
    lockText: LOCK_V3,
    buildScript: 'set -e\nnpm ci --omit=dev\nnpm run build\n',
    buildScriptPath: 'app_build_commands.sh',
    lastPackageChange: { sha: 'abc1234def', files: ['package.json', 'package-lock.json'] },
    packagePath: 'package.json',
    lockPath: 'package-lock.json',
  };

  it('is Exact when all four rules pass', () => {
    const r = runBuildChecks(base);
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(confidenceOf(r, 'lock')).toBe('EXACT');
  });

  it('fails the build rule when the script deletes the lockfile', () => {
    const r = runBuildChecks({ ...base, buildScript: 'rm -f package-lock.json\nnpm install\n' });
    expect(r.checks.find((c) => c.key === 'build-script')?.ok).toBe(false);
    expect(confidenceOf(r, 'lock')).toBe('RESOLVED');
  });

  it('is Out of sync when the lockfile disagrees with package.json', () => {
    const r = runBuildChecks({ ...base, packageJson: { dependencies: { express: '^5.0.0' } } });
    expect(r.lockUsable).toBe(false);
    expect(confidenceOf(r, 'resolved')).toBe('OUT_OF_SYNC');
  });

  it('is an Estimate with only package.json', () => {
    const r = runBuildChecks({ ...base, lockText: null });
    expect(confidenceOf(r, 'manifest')).toBe('ESTIMATE');
    expect(confidenceOf(r, 'resolved')).toBe('RESOLVED');
  });

  it('flags a package.json change committed without the lockfile', () => {
    const r = runBuildChecks({ ...base, lastPackageChange: { sha: 'abc1234def', files: ['package.json'] } });
    expect(r.checks.find((c) => c.key === 'committed-together')?.ok).toBe(false);
  });

  it('wants replace-registry-host=always in .npmrc', () => {
    expect(runBuildChecks({ ...base, npmrc: 'registry=https://npm.example.com/' }).checks[0].ok).toBe(false);
  });
});

describe('packagesFromManifest', () => {
  it('keeps direct runtime packages with a version in their range', () => {
    expect(packagesFromManifest({ dependencies: { a: '^1.2.3', b: 'latest' }, devDependencies: { c: '1.0.0' } })).toEqual([
      { ecosystem: 'npm', name: 'a', version: '1.2.3', direct: true, path: null },
    ]);
  });
});

describe('platform from Dockerfiles', () => {
  it('reads Node and Alpine from the final stage, and nginx from the GUI Dockerfile', () => {
    const backend = 'ARG NODE=18.20.4\nFROM node:${NODE}-alpine3.19 AS build\nRUN npm ci\nFROM build AS prod\nCMD ["node"]\n';
    const gui = 'FROM node:20 AS build\nFROM nginx:1.25.3-alpine3.18\n';
    expect(finalImage(backend)).toBe('node:18.20.4-alpine3.19');
    expect(platformFromDockerfiles(backend, gui).map((r) => `${r.name} ${r.version}`)).toEqual([
      'Node.js 18.20.4',
      'Alpine Linux 3.19',
      'nginx 1.25.3',
      'Alpine Linux 3.18',
    ]);
  });
});

describe('fixed versions from OSV', () => {
  const affected = affectedFromOsv([
    {
      package: { ecosystem: 'npm', name: 'lodash' },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
    },
    {
      package: { ecosystem: 'npm', name: 'qs' },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '6.0.0' }, { fixed: '6.2.4' }, { introduced: '6.3.0' }, { fixed: '6.3.3' }] }],
    },
  ]);

  it('takes the fix of the range the version is in', () => {
    expect(fixedVersionFor(affected, 'lodash', '4.17.20')).toBe('4.17.21');
    expect(fixedVersionFor(affected, 'qs', '6.3.1')).toBe('6.3.3');
    expect(fixedVersionFor(affected, 'qs', '6.1.0')).toBe('6.2.4');
  });

  it('has no fix for packages it does not list', () => {
    expect(fixedVersionFor(affected, 'express', '4.0.0')).toBeNull();
  });
});

describe('vulnerability ids and severity', () => {
  it('files an advisory under its CVE', () => {
    expect(primaryId({ id: 'GHSA-xxxx-yyyy-zzzz', aliases: ['cve-2021-23337'] })).toBe('CVE-2021-23337');
    expect(primaryId({ id: 'GHSA-xxxx-yyyy-zzzz' })).toBe('GHSA-xxxx-yyyy-zzzz');
  });

  it('maps GitHub and CVSS ratings', () => {
    expect(toSeverity('MODERATE')).toBe('MEDIUM');
    expect(severityFromScore(9.8)).toBe('CRITICAL');
    expect(severityFromScore(7.5)).toBe('HIGH');
  });
});

describe('npmrc for the resolver', () => {
  it('drops credentials from the repo and adds the registry token', () => {
    const rc = npmrcFor('//old.example.com/:_authToken=SECRET\n@lime:registry=https://npm.example.com/\n', 'https://npm.example.com', 'TOKEN');
    expect(rc).not.toContain('SECRET');
    expect(rc).toContain('@lime:registry=https://npm.example.com/');
    expect(rc).toContain('//npm.example.com/:_authToken=TOKEN');
    expect(rc).toContain('ignore-scripts=true');
  });
});

describe('CycloneDX', () => {
  it('writes package URLs and the confidence label', () => {
    expect(purlOf('@scope/lib', '1.0.0')).toBe('pkg:npm/%40scope/lib@1.0.0');
    const bom = serviceBom(
      { project: 'DFCC', service: 'web', repo: 'l6projects/x', branch: 'project-dfcc/master', folder: 'gui', sha: 'a'.repeat(40), confidence: 'EXACT', imageTag: null },
      packagesFromLock(LOCK_V3),
    ) as { specVersion: string; components: unknown[]; metadata: { properties: { name: string; value: string }[] } };
    expect(bom.specVersion).toBe('1.5');
    expect(bom.components).toHaveLength(4);
    expect(bom.metadata.properties).toContainEqual({ name: 'lime:confidence', value: 'EXACT' });
  });
});

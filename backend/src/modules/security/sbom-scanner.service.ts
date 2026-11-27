import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getEnv } from '../../config/env.validation';
import { PrismaService } from '../../prisma/prisma.service';
import { GitHubApp, GitHubError } from '../source-code/github-app.client';
import { confidenceOf, runBuildChecks } from './build-checks';
import { serviceBom } from './cyclonedx';
import { PackageJson, PackageRow, packagesFromLock, packagesFromManifest, parseJson } from './lockfile';
import { resolveLockfile } from './npm-resolver';
import { platformFromDockerfiles } from './platform';

/** Snapshots kept per service; older ones are removed. */
const KEEP_SNAPSHOTS = 30;

export interface ScanOutcome {
  mappingId: string;
  ok: boolean;
  changed: boolean;
  message: string;
}

/** Reads a service's code on its PROD branch and saves what it runs as an SBOM snapshot. */
@Injectable()
export class SbomScannerService {
  private readonly logger = new Logger(SbomScannerService.name);
  readonly github = GitHubApp.fromEnv();

  constructor(private readonly prisma: PrismaService) {}

  async scan(mappingId: string, force = false): Promise<ScanOutcome> {
    const mapping = await this.prisma.sbomMapping.findUniqueOrThrow({
      where: { id: mappingId },
      include: { project: { select: { name: true } }, service: { select: { name: true } } },
    });
    const github = this.github;
    if (!github) return this.fail(mappingId, 'The GitHub App is not set up. Add GITHUB_APP_ID and the private key on the server.');

    try {
      const commit = await github.commit(mapping.repo, mapping.branch);
      const latest = await this.prisma.sbomSnapshot.findFirst({ where: { mappingId, isLatest: true } });
      if (!force && latest?.sha === commit.sha && latest.imageTag === mapping.imageTag && mapping.status !== 'ERROR') {
        await this.prisma.sbomMapping.update({ where: { id: mappingId }, data: { lastScanAt: new Date() } });
        return { mappingId, ok: true, changed: false, message: 'No new commit since the last scan.' };
      }

      const dir = mapping.folder.replace(/^\/+|\/+$/g, '');
      const at = (file: string) => (dir ? `${dir}/${file}` : file);
      const read = (path: string) => github.file(mapping.repo, path, commit.sha);
      const readFirst = async (paths: string[]) => {
        for (const p of [...new Set(paths)]) {
          const text = await read(p);
          if (text !== null) return { path: p, text };
        }
        return null;
      };

      const packagePath = at('package.json');
      const lockPath = at('package-lock.json');
      const [pkgText, lockText, npmrc, dockerfile, guiDockerfile, buildScript, lastChange] = await Promise.all([
        read(packagePath),
        read(lockPath),
        readFirst([at('.npmrc'), '.npmrc']),
        readFirst([at('Dockerfile'), 'Dockerfile']),
        readFirst([at('gui/Dockerfile')]),
        readFirst([at('app_build_commands.sh'), 'app_build_commands.sh']),
        github.lastChangeOf(mapping.repo, mapping.branch, packagePath).catch(() => null),
      ]);

      const pkg = parseJson<PackageJson>(pkgText);
      if (!pkg) {
        return this.fail(mappingId, pkgText ? `${packagePath} is not valid JSON.` : `No ${packagePath} on ${mapping.branch}.`);
      }

      const result = runBuildChecks({
        npmrc: npmrc?.text ?? null,
        packageJson: pkg,
        lockText,
        buildScript: buildScript?.text ?? null,
        buildScriptPath: buildScript?.path ?? at('app_build_commands.sh'),
        lastPackageChange: lastChange,
        packagePath,
        lockPath,
      });

      // The lockfile when it matches; otherwise work the tree out, else the lockfile as it is, else direct packages only.
      let packages: PackageRow[];
      let source: 'lock' | 'resolved' | 'manifest';
      const notes: string[] = [];
      if (result.lockUsable && lockText) {
        packages = packagesFromLock(lockText);
        source = 'lock';
      } else {
        try {
          packages = packagesFromLock(await resolveLockfile(pkgText!, npmrc?.text ?? null));
          source = 'resolved';
        } catch (error) {
          notes.push(message(error));
          if (lockText) {
            packages = packagesFromLock(lockText);
            source = 'lock';
          } else {
            packages = packagesFromManifest(pkg);
            source = 'manifest';
          }
        }
      }
      packages = [...packages, ...platformFromDockerfiles(dockerfile?.text ?? null, guiDockerfile?.text ?? null)];
      const confidence = confidenceOf(result, source);

      const bom = serviceBom(
        {
          project: mapping.project.name,
          service: mapping.service.name,
          repo: mapping.repo,
          branch: mapping.branch,
          folder: dir,
          sha: commit.sha,
          confidence,
          imageTag: mapping.imageTag,
        },
        packages,
      );

      await this.prisma.$transaction(async (tx) => {
        await tx.sbomSnapshot.updateMany({ where: { mappingId, isLatest: true }, data: { isLatest: false } });
        const snapshot = await tx.sbomSnapshot.create({
          data: {
            mappingId,
            sha: commit.sha,
            commitUrl: commit.url,
            confidence,
            checks: result.checks as unknown as Prisma.InputJsonValue,
            imageTag: mapping.imageTag,
            packageCount: packages.length,
            cyclonedx: bom as Prisma.InputJsonValue,
          },
        });
        for (let i = 0; i < packages.length; i += 2000) {
          await tx.sbomPackage.createMany({
            data: packages.slice(i, i + 2000).map((p) => ({ snapshotId: snapshot.id, ...p })),
          });
        }
      }, { timeout: 60_000 });
      await this.prune(mappingId);

      const failing = result.checks.filter((c) => !c.ok).length;
      const summary = `${packages.length} packages · ${label(confidence)}${failing ? ` · ${failing} of 4 build rules fail` : ''}`;
      await this.prisma.sbomMapping.update({
        where: { id: mappingId },
        data: {
          lastScanAt: new Date(),
          status: confidence === 'EXACT' ? 'OK' : 'WARN',
          message: [summary, ...notes].join(' · ').slice(0, 1000),
        },
      });
      return { mappingId, ok: true, changed: true, message: summary };
    } catch (error) {
      if (!(error instanceof GitHubError)) this.logger.error(error);
      return this.fail(mappingId, message(error));
    }
  }

  /** Folders in the repo with a package.json, for Auto-discover. node_modules and test folders are left out. */
  async packageFolders(repo: string, branch: string): Promise<{ folders: string[]; skipped: string[]; truncated: boolean }> {
    if (!this.github) throw new GitHubError('The GitHub App is not set up.');
    const { paths, truncated } = await this.github.tree(repo, branch);
    const folders: string[] = [];
    const skipped: string[] = [];
    for (const p of paths) {
      if (!/(^|\/)package\.json$/.test(p) || p.includes('node_modules/')) continue;
      const folder = p.replace(/\/?package\.json$/, '');
      if (/(^|\/)(test|tests|e2e|cypress|docs?|examples?|fixtures?|mocks?|__tests__)(\/|$)/i.test(folder)) skipped.push(folder);
      else folders.push(folder);
    }
    return { folders, skipped, truncated };
  }

  private async prune(mappingId: string): Promise<void> {
    const old = await this.prisma.sbomSnapshot.findMany({
      where: { mappingId },
      orderBy: { createdAt: 'desc' },
      skip: KEEP_SNAPSHOTS,
      select: { id: true },
    });
    if (old.length) await this.prisma.sbomSnapshot.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  }

  private async fail(mappingId: string, reason: string): Promise<ScanOutcome> {
    await this.prisma.sbomMapping.update({
      where: { id: mappingId },
      data: { lastScanAt: new Date(), status: 'ERROR', message: reason.slice(0, 1000) },
    });
    return { mappingId, ok: false, changed: false, message: reason };
  }
}

export function label(confidence: string): string {
  return { EXACT: 'Exact', RESOLVED: 'Resolved', ESTIMATE: 'Estimate', OUT_OF_SYNC: 'Out of sync' }[confidence] ?? confidence;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True when lockfiles can be worked out against the private registry. */
export function canResolve(): boolean {
  return !!getEnv().NPM_TOKEN;
}

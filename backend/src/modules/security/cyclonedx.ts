import { randomUUID } from 'node:crypto';
import { PackageRow } from './lockfile';

export interface BomMeta {
  project: string;
  service: string;
  repo: string;
  branch: string;
  folder: string;
  sha: string;
  confidence: string;
  imageTag: string | null;
}

/** A CycloneDX 1.5 JSON SBOM for one service at one commit. */
export function serviceBom(meta: BomMeta, packages: PackageRow[], at = new Date()): Record<string, unknown> {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: at.toISOString(),
      tools: { components: [{ type: 'application', name: 'Lime EOL', publisher: 'Linear6' }] },
      component: serviceComponent(meta),
      properties: properties(meta),
    },
    components: packages.map(component),
  };
}

/** One SBOM for a whole project: each service is an application with its packages inside it. */
export function projectBom(
  project: string,
  services: { meta: BomMeta; packages: PackageRow[] }[],
  at = new Date(),
): Record<string, unknown> {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: at.toISOString(),
      tools: { components: [{ type: 'application', name: 'Lime EOL', publisher: 'Linear6' }] },
      component: { type: 'application', name: project, 'bom-ref': `project:${project}` },
    },
    components: services.map((s) => ({
      ...serviceComponent(s.meta),
      properties: properties(s.meta),
      components: s.packages.map(component),
    })),
  };
}

function serviceComponent(meta: BomMeta) {
  return {
    type: 'application',
    name: meta.service,
    version: meta.imageTag ?? meta.sha.slice(0, 12),
    'bom-ref': `service:${meta.project}:${meta.service}`,
    externalReferences: [{ type: 'vcs', url: `https://github.com/${meta.repo}/tree/${meta.sha}/${meta.folder}`.replace(/\/$/, '') }],
  };
}

function properties(meta: BomMeta) {
  return [
    { name: 'lime:project', value: meta.project },
    { name: 'lime:repository', value: meta.repo },
    { name: 'lime:branch', value: meta.branch },
    { name: 'lime:folder', value: meta.folder || '/' },
    { name: 'lime:commit', value: meta.sha },
    { name: 'lime:confidence', value: meta.confidence },
    ...(meta.imageTag ? [{ name: 'lime:image-tag', value: meta.imageTag }] : []),
  ];
}

function component(p: PackageRow) {
  if (p.ecosystem === 'platform') {
    return {
      type: p.name === 'Alpine Linux' ? 'operating-system' : 'platform',
      name: p.name,
      version: p.version,
      'bom-ref': `platform:${p.name}@${p.version}`,
    };
  }
  const purl = purlOf(p.name, p.version);
  return {
    type: 'library',
    name: p.name,
    version: p.version,
    purl,
    'bom-ref': purl,
    scope: 'required',
    ...(p.direct ? {} : { properties: [{ name: 'lime:path', value: p.path ?? '' }] }),
  };
}

export function purlOf(name: string, version: string): string {
  const [scope, bare] = name.startsWith('@') ? name.split('/') : [null, name];
  return `pkg:npm/${scope ? `${encodeURIComponent(scope)}/` : ''}${encodeURIComponent(bare)}@${encodeURIComponent(version)}`;
}

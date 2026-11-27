import { PackageRow } from './lockfile';

/**
 * Node.js and Alpine from a Dockerfile's final FROM (the image that ships), and nginx from the
 * GUI Dockerfile. "node:18.20.4-alpine3.19" → Node.js 18.20.4 and Alpine 3.19.
 */
export function platformFromDockerfiles(dockerfile: string | null, guiDockerfile: string | null): PackageRow[] {
  const rows: PackageRow[] = [];
  const final = finalImage(dockerfile);
  if (final) {
    const node = final.match(/(?:^|\/)node:(\d+(?:\.\d+){0,2})/i)?.[1];
    if (node) rows.push(platform('Node.js', node));
    const alpine = final.match(/alpine(\d+\.\d+(?:\.\d+)?)/i)?.[1] ?? final.match(/(?:^|\/)alpine:(\d+\.\d+(?:\.\d+)?)/i)?.[1];
    if (alpine) rows.push(platform('Alpine Linux', alpine));
  }
  const gui = finalImage(guiDockerfile);
  // A web service's own Dockerfile may be the nginx one.
  const nginx = [gui, final].map((image) => image?.match(/(?:^|\/)nginx:(\d+\.\d+(?:\.\d+)?)/i)?.[1]).find(Boolean);
  if (nginx) rows.push(platform('nginx', nginx));
  if (gui) {
    const alpine = gui.match(/alpine(\d+\.\d+(?:\.\d+)?)/i)?.[1];
    if (alpine && !rows.some((r) => r.name === 'Alpine Linux' && r.version === alpine)) rows.push(platform('Alpine Linux', alpine));
  }
  return rows;
}

/** The image of the last FROM, with ARG defaults filled in. */
export function finalImage(dockerfile: string | null): string | null {
  if (!dockerfile) return null;
  const args: Record<string, string> = {};
  for (const m of dockerfile.matchAll(/^\s*ARG\s+(\w+)\s*=\s*"?([^"\s]+)"?/gim)) args[m[1]] = m[2];
  const froms = [...dockerfile.matchAll(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/gim)];
  if (!froms.length) return null;
  const stages = new Map<string, string>();
  let image = '';
  for (const m of froms) {
    let current = m[1].replace(/\$\{?(\w+)\}?/g, (_, name: string) => args[name] ?? '');
    // FROM build AS prod → the image that stage started from.
    current = stages.get(current.toLowerCase()) ?? current;
    if (m[2]) stages.set(m[2].toLowerCase(), current);
    image = current;
  }
  return image || null;
}

function platform(name: string, version: string): PackageRow {
  return { ecosystem: 'platform', name, version, direct: true, path: null };
}

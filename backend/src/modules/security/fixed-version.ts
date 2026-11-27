import { gte, lt, valid } from 'semver';

export interface AffectedRange {
  introduced?: string;
  fixed?: string;
  lastAffected?: string;
}

export interface AffectedPackage {
  name: string;
  ranges: AffectedRange[];
}

/** OSV "affected" entries for npm, flattened to name + [introduced, fixed) ranges. */
export function affectedFromOsv(
  affected: { package?: { ecosystem?: string; name?: string }; ranges?: { type?: string; events?: { introduced?: string; fixed?: string; last_affected?: string }[] }[] }[] | undefined,
): AffectedPackage[] {
  const out: AffectedPackage[] = [];
  for (const a of affected ?? []) {
    if (a.package?.ecosystem !== 'npm' || !a.package.name) continue;
    const ranges: AffectedRange[] = [];
    for (const r of a.ranges ?? []) {
      if (r.type && r.type !== 'SEMVER' && r.type !== 'ECOSYSTEM') continue;
      let open: AffectedRange | null = null;
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) {
          if (open) ranges.push(open);
          open = { introduced: e.introduced };
        } else if (open && e.fixed !== undefined) {
          ranges.push({ ...open, fixed: e.fixed });
          open = null;
        } else if (open && e.last_affected !== undefined) {
          ranges.push({ ...open, lastAffected: e.last_affected });
          open = null;
        }
      }
      if (open) ranges.push(open);
    }
    out.push({ name: a.package.name, ranges });
  }
  return out;
}

/** The version that fixes this install: the "fixed" of the range it falls in, else the lowest fix above it. */
export function fixedVersionFor(affected: AffectedPackage[], name: string, installed: string): string | null {
  const v = valid(installed);
  const ranges = affected.filter((a) => a.name === name).flatMap((a) => a.ranges);
  if (!v) return ranges.find((r) => r.fixed)?.fixed ?? null;

  for (const r of ranges) {
    const from = r.introduced && r.introduced !== '0' ? valid(r.introduced) : '0.0.0';
    if (!from || !gte(v, from)) continue;
    if (r.fixed && valid(r.fixed) && lt(v, r.fixed)) return r.fixed;
  }
  const above = ranges
    .map((r) => r.fixed)
    .filter((f): f is string => !!f && !!valid(f) && gte(f, v))
    .sort((a, b) => (lt(a, b) ? -1 : 1));
  return above[0] ?? null;
}

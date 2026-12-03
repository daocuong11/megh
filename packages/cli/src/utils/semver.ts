/**
 * The small part of semver the CLI needs: parse `x.y.z[-pre]`, compare, and
 * take the release a prerelease leads to (`0.8.0-next.2` → `0.8.0`).
 */

export type Version = { major: number; minor: number; patch: number; pre: (string | number)[] };

const PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): Version | null {
  const m = PATTERN.exec(text.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
  };
}

export function isVersion(text: string): boolean {
  return parseVersion(text) !== null;
}

function must(text: string): Version {
  const v = parseVersion(text);
  if (!v) throw new Error(`Not a version: "${text}"`);
  return v;
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const x = must(a);
  const y = must(b);
  for (const key of ["major", "minor", "patch"] as const) {
    if (x[key] !== y[key]) return x[key] - y[key];
  }
  // A prerelease comes before its release.
  if (!x.pre.length && !y.pre.length) return 0;
  if (!x.pre.length) return 1;
  if (!y.pre.length) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The release a version belongs to, without its prerelease part. */
export function baseVersion(text: string): string {
  const v = must(text);
  return `${v.major}.${v.minor}.${v.patch}`;
}

export function isPrerelease(text: string): boolean {
  return must(text).pre.length > 0;
}

/**
 * The version a dependency range points at: `^0.7.3` → `0.7.3`,
 * `~0.8.0-next.2` → `0.8.0-next.2`. Null for ranges that name no single
 * version (`*`, `latest`, `>=1 <2`, `workspace:*`, `file:`...).
 */
export function versionFromRange(range: string): string | null {
  const m = /^(?:\^|~|=|>=)?\s*(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(range.trim());
  return m ? m[1].replace(/^v/, "") : null;
}

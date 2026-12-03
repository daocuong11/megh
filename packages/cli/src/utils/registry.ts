import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { compareVersions, isPrerelease, isVersion } from "./semver";

/** npm dist-tags of a package, e.g. `{ latest: "0.7.3", next: "0.8.0-next.2" }`. */
export type DistTags = Record<string, string>;

/** Reads the dist-tags of a package. Rejects when the registry can't be reached. */
export type DistTagsFetcher = (pkg: string) => Promise<DistTags>;

/** `npm view <pkg> dist-tags --json`, so the user's registry and proxy settings apply. */
export function npmDistTags(timeoutMs = 15_000): DistTagsFetcher {
  return (pkg) =>
    new Promise((resolve, reject) => {
      const win = process.platform === "win32";
      execFile(
        win ? `npm view ${pkg} dist-tags --json` : "npm",
        win ? [] : ["view", pkg, "dist-tags", "--json"],
        { timeout: timeoutMs, shell: win, windowsHide: true },
        (err, stdout) => {
          if (err) return reject(new Error(`npm view ${pkg} failed: ${err.message.split("\n")[0]}`));
          try {
            const tags = JSON.parse(stdout);
            if (!tags || typeof tags !== "object") throw new Error("unexpected output");
            resolve(tags);
          } catch (e) {
            reject(new Error(`npm view ${pkg} printed no dist-tags: ${(e as Error).message}`));
          }
        },
      );
    });
}

/** Where `megh doctor` keeps the last dist-tags it read. */
export function updateCacheFile(): string {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "megh", "update-check.json");
}

const DAY = 24 * 60 * 60 * 1000;

export type UpdateCheckOptions = {
  fetch?: DistTagsFetcher;
  cacheFile?: string;
  now?: number;
  /** How long a cached answer is used before asking the registry again. */
  maxAgeMs?: number;
};

/**
 * The dist-tags of @meghjs/cli, read at most once a day and cached on disk.
 * Resolves to null instead of failing: offline, a broken registry or an
 * unwritable cache must never get in the way of the command that asked.
 * `MEGH_NO_UPDATE_CHECK=1` turns it off.
 */
export async function cachedDistTags(opts: UpdateCheckOptions = {}): Promise<DistTags | null> {
  if (process.env.MEGH_NO_UPDATE_CHECK) return null;
  const file = opts.cacheFile ?? updateCacheFile();
  const now = opts.now ?? Date.now();
  try {
    const cached = JSON.parse(fs.readFileSync(file, "utf8"));
    if (cached && typeof cached.checkedAt === "number" && now - cached.checkedAt < (opts.maxAgeMs ?? DAY)) {
      return cached.tags ?? null;
    }
  } catch {
    /* no cache yet */
  }
  let tags: DistTags;
  try {
    tags = await (opts.fetch ?? npmDistTags(4000))("@meghjs/cli");
  } catch {
    return null;
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ checkedAt: now, tags }), "utf8");
  } catch {
    /* caching is best effort */
  }
  return tags;
}

/**
 * The newer version to suggest for `current`, if any: `latest` when it is
 * newer, and for someone on a prerelease also a newer `next`.
 */
export function newerVersion(current: string, tags: DistTags): string | null {
  if (!isVersion(current)) return null;
  const candidates = [tags.latest, isPrerelease(current) ? tags.next : undefined].filter(
    (v): v is string => typeof v === "string" && isVersion(v) && compareVersions(v, current) > 0,
  );
  candidates.sort(compareVersions);
  return candidates.pop() ?? null;
}

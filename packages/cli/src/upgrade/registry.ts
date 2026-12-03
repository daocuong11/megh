import type { Codemod } from "./codemod";
import { codemods080, dependencies080 } from "./codemods/v0.8.0";
import { baseVersion, compareVersions } from "../utils/semver";

/**
 * Every release's codemods and dependency changes. A release that breaks
 * something adds its entry here, together with its upgrade-guide section.
 */

export type DependencyChange = {
  version: string;
  /** Packages to remove, unless the project's own code (src/) imports them. */
  remove?: string[];
  /** Packages to add: name → version range. */
  add?: Record<string, string>;
  guide: string;
};

export const CODEMODS: Codemod[] = [...codemods080];

export const DEPENDENCY_CHANGES: DependencyChange[] = [dependencies080];

/**
 * True when moving from `current` to `target` crosses `version`: it is newer
 * than `current` and not newer than the release `target` belongs to. So a
 * prerelease of 0.8.0 (0.8.0-next.2) still gets 0.8.0's codemods, both as the
 * version you come from and the one you go to; they are idempotent.
 */
export function crosses(version: string, current: string, target: string): boolean {
  return compareVersions(version, current) > 0 && compareVersions(version, baseVersion(target)) <= 0;
}

/** The codemods to run from `current` to `target`, oldest release first. */
export function codemodsBetween(current: string, target: string, all: Codemod[] = CODEMODS): Codemod[] {
  return all
    .map((mod, i) => ({ mod, i }))
    .filter(({ mod }) => crosses(mod.version, current, target))
    .sort((a, b) => compareVersions(a.mod.version, b.mod.version) || a.i - b.i)
    .map(({ mod }) => mod);
}

export function dependencyChangesBetween(
  current: string,
  target: string,
  all: DependencyChange[] = DEPENDENCY_CHANGES,
): DependencyChange[] {
  return all
    .filter((c) => crosses(c.version, current, target))
    .sort((a, b) => compareVersions(a.version, b.version));
}

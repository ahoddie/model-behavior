// Matching the name on an official record to a group on the site. Substring matching is not enough: "Meta" is inside
// "Sheet Metal Workers", and "Apple" is inside "Dr Pepper Snapple Group".
const SUFFIX = new Set(["AND", "ITS", "AFFILIATES", "AFFILIATED", "COM", "SERVICES", "AMERICA", "USA", "COMPUTER", "HOLDINGS", "PLATFORMS", "OPCO", "FKA"]);
const DROP = new Set(["INC", "LLC", "CORP", "CORPORATION", "THE", "CO", "LP", "PBC"]);
export const tokens = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length > 1 && !DROP.has(t));

/**
 * Whether a filer is this group. The filer's name must start with the group's, followed only by a corporate suffix:
 * "Apple Inc." and "Google LLC and its affiliates" match, but "California Apple Commission", "Town of Apple Valley", and
 * unions that merely carry "AFL-CIO" in their names do not.
 */
export const sameFiler = (group: string[], filer: string[]) =>
  group.length > 0 && group.every((x, i) => filer[i] === x) && (filer.length === group.length || SUFFIX.has(filer[group.length]));

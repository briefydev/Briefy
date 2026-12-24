// Whether a version is one a manifest's range asks for, read by the runtime's own semver. A range that is none (`file:`,
// `workspace:`, a tag) is met by any version, so nothing is claimed against it.
export const meets = (version: string, range: unknown): boolean => typeof range === 'string' && Bun.semver.satisfies(version, range);

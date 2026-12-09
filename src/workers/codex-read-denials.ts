// Named profiles extend the existing workspace policy. No second OS sandbox is wrapped around Codex.
// Uses the named profile form in the official permissions reference, read 2026-11-18; the boundary test must pass.
export const codexReadDenials = (paths: readonly string[]): readonly string[] => [
  '-c', 'default_permissions="outside-bench"',
  '-c', 'permissions.outside-bench.extends=":workspace"',
  // One table value: the CLI keeps the quotes of a dotted key, so a path written as a key is refused as not absolute.
  '-c', `permissions.outside-bench.filesystem={${paths.map((path) => `${JSON.stringify(path)}="deny"`).join(',')}}`,
];

const buildContradictingNames = (packageCount: number): string[] =>
{
  return Array.from({ length: packageCount }, (_, i) => `p${i}`);
};

// The ranges of a root that requires every package, because only all of them together contradict each other.
export const buildContradictingRootRanges = (packageCount: number): Record<string, string> =>
{
  return Object.fromEntries(buildContradictingNames(packageCount).map((name) => [name, '>=1.0.0']));
};

// Packages of which no two take the same version, each with one version fewer than there are packages, so no graph holds
// them all. By name, the versions of each, newest first.
export const buildContradictingVersions = (
  packageCount: number,
): Record<string, { version: string; dependencies: Record<string, string>; }[]> =>
{
  const names = buildContradictingNames(packageCount);
  const versions = Array.from({ length: packageCount - 1 }, (_, i) => `${packageCount - 1 - i}.0.0`);

  return Object.fromEntries(names.map((name) =>
  {
    const otherNames = names.filter((otherName) => otherName !== name);
    const releases = versions.map((version) =>
    {
      return {
        version: version,
        dependencies: Object.fromEntries(otherNames.map((otherName) => [otherName, `<${version} || >${version}`])),
      };
    });

    return [name, releases];
  }));
};

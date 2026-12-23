// Packages of which no two take the same version, each with one version fewer than there are packages, so no graph holds
// them all. By name, then version, newest first, then the ranges of that version.
export const buildContradictingDependencies = (
  packageCount: number,
): Record<string, Record<string, Record<string, string>>> =>
{
  const names = Array.from({ length: packageCount }, (_, i) => `p${i}`);
  const versions = Array.from({ length: packageCount - 1 }, (_, i) => `${packageCount - 1 - i}.0.0`);

  return Object.fromEntries(names.map((name) =>
  {
    const otherNames = names.filter((otherName) => otherName !== name);
    const rangesByVersion = versions.map((version) =>
    {
      return [version, Object.fromEntries(otherNames.map((otherName) => [otherName, `<${version} || >${version}`]))];
    });

    return [name, Object.fromEntries(rangesByVersion)];
  }));
};

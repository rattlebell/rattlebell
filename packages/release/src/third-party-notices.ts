export type BundledPackage = {
  name: string;
  version: string;
  // null when package.json holds no license as a string.
  license: string | null;
  dependencyNames: string[];
  licenseFileTexts: string[];
};

export type PinnedNotice = {
  license: string;
  text: string;
};

export type ThirdPartyNoticesFailureDependencyNotBundled = {
  reason: 'dependency-not-bundled';
  packageId: string;
  dependencyName: string;
};

export type ThirdPartyNoticesFailureNoticeMissing = {
  reason: 'notice-missing';
  packageId: string;
};

export type ThirdPartyNoticesFailurePinnedLicenseMismatch = {
  reason: 'pinned-license-mismatch';
  packageId: string;
  license: string;
  pinnedLicense: string;
};

export type ThirdPartyNoticesFailureLicenseUnreadable = {
  reason: 'license-unreadable';
  packageId: string;
};

export type ThirdPartyNoticesFailureSourceMapPackageNotInstalled = {
  reason: 'source-map-package-not-installed';
  packageId: string;
  packageName: string;
};

export type ThirdPartyNoticesFailureSourceMapUnparsable = {
  reason: 'source-map-unparsable';
  sourceMapPath: string;
};

export type ThirdPartyNoticesFailure =
  | ThirdPartyNoticesFailureDependencyNotBundled
  | ThirdPartyNoticesFailureNoticeMissing
  | ThirdPartyNoticesFailurePinnedLicenseMismatch
  | ThirdPartyNoticesFailureLicenseUnreadable
  | ThirdPartyNoticesFailureSourceMapPackageNotInstalled
  | ThirdPartyNoticesFailureSourceMapUnparsable;

export type ThirdPartyNoticesBuilt = {
  isBuilt: true;
  text: string;
};

export type ThirdPartyNoticesRefused = {
  isBuilt: false;
  failures: ThirdPartyNoticesFailure[];
};

export type ThirdPartyNotices = ThirdPartyNoticesBuilt | ThirdPartyNoticesRefused;

type PackageNotice = {
  packageId: string;
  license: string;
  text: string;
};

type PackageNoticeResult = PackageNotice | ThirdPartyNoticesFailure;

const NOTICE_DIVIDER = '-'.repeat(80);

const buildPackageId = (bundledPackage: BundledPackage): string =>
{
  return `${bundledPackage.name}@${bundledPackage.version}`;
};

// null for a path outside node_modules, such as a package of the workspace.
export const findPackageNameInPath = (path: string): string | null =>
{
  const segments = path.split(/[/\\]/);
  const nodeModulesIndex = segments.lastIndexOf('node_modules');

  if (nodeModulesIndex === -1)
  {
    return null;
  }

  const firstSegment = segments[nodeModulesIndex + 1];

  if (firstSegment === undefined || firstSegment === '')
  {
    return null;
  }

  if (!firstSegment.startsWith('@'))
  {
    return firstSegment;
  }

  const secondSegment = segments[nodeModulesIndex + 2];

  if (secondSegment === undefined || secondSegment === '')
  {
    return null;
  }

  return `${firstSegment}/${secondSegment}`;
};

const findPackageNotice = (
  bundledPackage: BundledPackage,
  pinnedNotices: Record<string, PinnedNotice>,
): PackageNoticeResult =>
{
  const packageId = buildPackageId(bundledPackage);

  if (bundledPackage.license === null)
  {
    return { reason: 'license-unreadable', packageId: packageId };
  }

  if (bundledPackage.licenseFileTexts.length > 0)
  {
    return {
      packageId: packageId,
      license: bundledPackage.license,
      text: bundledPackage.licenseFileTexts.map((text) => text.trim()).join('\n\n'),
    };
  }

  const pinnedNotice = pinnedNotices[bundledPackage.name];

  if (pinnedNotice === undefined)
  {
    return { reason: 'notice-missing', packageId: packageId };
  }

  if (pinnedNotice.license !== bundledPackage.license)
  {
    return {
      reason: 'pinned-license-mismatch',
      packageId: packageId,
      license: bundledPackage.license,
      pinnedLicense: pinnedNotice.license,
    };
  }

  return { packageId: packageId, license: pinnedNotice.license, text: pinnedNotice.text.trim() };
};

const findUnbundledDependencies = (params: {
  packages: BundledPackage[];
  codelessDependencies: Record<string, string>;
}): ThirdPartyNoticesFailure[] =>
{
  const bundledNames = new Set(params.packages.map((bundledPackage) => bundledPackage.name));

  return params.packages.flatMap((bundledPackage) =>
  {
    return bundledPackage.dependencyNames
      .filter((dependencyName) => !bundledNames.has(dependencyName))
      .filter((dependencyName) => !Object.hasOwn(params.codelessDependencies, dependencyName))
      .map((dependencyName): ThirdPartyNoticesFailure =>
      {
        return {
          reason: 'dependency-not-bundled',
          packageId: buildPackageId(bundledPackage),
          dependencyName: dependencyName,
        };
      });
  });
};

const formatPackageNotice = (notice: PackageNotice): string =>
{
  return `${notice.packageId}
License: ${notice.license}

${notice.text}`;
};

// codelessDependencies names the declared dependencies whose code reaches no bundle, each with why; any other declared
// dependency the bundle does not show fails, since a prebundle without a source map may hold it.
export const buildThirdPartyNotices = (params: {
  // The file name of the bundle, as the header of the notices names it.
  bundleName: string;
  packages: BundledPackage[];
  pinnedNotices: Record<string, PinnedNotice>;
  codelessDependencies: Record<string, string>;
}): ThirdPartyNotices =>
{
  const sortedPackages = params.packages.toSorted((left, right) =>
  {
    return buildPackageId(left).localeCompare(buildPackageId(right), 'en');
  });
  const noticeResults = sortedPackages.map((bundledPackage) =>
  {
    return findPackageNotice(bundledPackage, params.pinnedNotices);
  });
  const notices = noticeResults.filter((result): result is PackageNotice => !('reason' in result));
  const noticeFailures = noticeResults.filter((result): result is ThirdPartyNoticesFailure => 'reason' in result);
  const unbundledDependencies = findUnbundledDependencies({
    packages: sortedPackages,
    codelessDependencies: params.codelessDependencies,
  });
  const failures = [...unbundledDependencies, ...noticeFailures];

  if (failures.length > 0)
  {
    return { isBuilt: false, failures: failures };
  }

  const header =
    `The bundle ${params.bundleName} holds code of the packages below. Each is listed with its version, its licence, and its notice.`;
  const blocks = [header, ...notices.map(formatPackageNotice)];

  return { isBuilt: true, text: `${blocks.join(`\n\n${NOTICE_DIVIDER}\n\n`)}\n` };
};

export const formatThirdPartyNoticesFailure = (failure: ThirdPartyNoticesFailure): string =>
{
  switch (failure.reason)
  {
    case 'dependency-not-bundled':
      return `${failure.packageId} depends on ${failure.dependencyName}, which the bundle does not show: a prebundle without a source map may hold it, or packages/release/src/pinned-notices.ts names it as codeless.`;
    case 'notice-missing':
      return `${failure.packageId} ships no licence file, and packages/release/src/pinned-notices.ts pins no notice for it.`;
    case 'pinned-license-mismatch':
      return `${failure.packageId} declares the licence ${failure.license}, but its pinned notice was written for ${failure.pinnedLicense}.`;
    case 'license-unreadable':
      return `${failure.packageId} holds no licence as a string in its package.json.`;
    case 'source-map-package-not-installed':
      return `The source map of ${failure.packageId} names ${failure.packageName}, which is not installed beside it.`;
    case 'source-map-unparsable':
      return `The source map ${failure.sourceMapPath} is no JSON with a list of sources.`;
  }
};

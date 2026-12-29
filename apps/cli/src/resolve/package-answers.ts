import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

export const isEveryPackageAccepted = (packages: CrateAnswer[]): boolean =>
{
  return packages.every((crate) => crate.answer.state === 'accepted');
};

// Nothing is wrong with such a package, and a run that does not end at another one decides it.
export const isUnreachedPackage = (crate: CrateAnswer): boolean =>
{
  return crate.answer.state === 'undecided' && crate.answer.cause.kind === 'not-reached';
};

// The packages that say why a run ended as it did: those it reached, or all of them where it reached none.
export const listReachedPackages = (packages: CrateAnswer[]): CrateAnswer[] =>
{
  const reached = packages.filter((crate) => !isUnreachedPackage(crate));

  return reached.length === 0 ? packages : reached;
};

export const isTimedOutPackage = (crate: CrateAnswer): boolean =>
{
  return crate.answer.state === 'undecided' && crate.answer.cause.kind === 'timed-out';
};

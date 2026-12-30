import type { PackageName } from '@rattlebell/contract/names';

import type { ProofFinding, ProofFindings, SourceError } from '../proof-system.ts';
import type { CrateFinding, ProveEnd, ProveFindings } from './prove-report.ts';

import { cutMessage } from '@rattlebell/contract/reported-text';

import { KEPT_GOAL_MAX_COUNT } from './prove-report.ts';

// Of a run that says nothing about what a proof would find.
export const unknownFindings: ProofFindings = { entries: [], isComplete: false };

// Of a run that accepted every crate.
export const acceptedFindings: ProofFindings = { entries: [], isComplete: true };

const isRefusal = (finding: CrateFinding): boolean =>
{
  switch (finding.kind)
  {
    case 'goal':
      return !finding.isTimedOut;
    case 'rejection':
      return true;
    case 'unread-include':
    case 'unsupported-setting':
    case 'foreign-call':
    case 'undecided':
      return false;
  }
};

const toProofFinding = (packageName: PackageName, finding: CrateFinding): ProofFinding =>
{
  return {
    crateName: packageName,
    message: finding.message,
    place: finding.place,
    proofName: finding.kind === 'goal' ? finding.declaration : null,
    isRefusal: isRefusal(finding),
  };
};

// Of a run that ended at what it found.
export const buildRefusedFindings = (findings: ProveFindings, end: ProveEnd): ProofFindings =>
{
  const refusedPackages = [...findings.findingsByPackage];

  return {
    entries: refusedPackages.flatMap(([packageName, packageFindings]) =>
    {
      return packageFindings.entries.map((finding) => toProofFinding(packageName, finding));
    }),
    isComplete: end.errors_found === null
      && refusedPackages.every(([, packageFindings]) => packageFindings.goalCount <= KEPT_GOAL_MAX_COUNT),
  };
};

// Of a project the tool would read no crate of, so no proof runs.
export const buildRejectedFindings = (errors: SourceError[]): ProofFindings =>
{
  return {
    entries: errors.map((error) =>
    {
      return { ...error, message: cutMessage(error.message), proofName: null, isRefusal: true };
    }),
    isComplete: true,
  };
};

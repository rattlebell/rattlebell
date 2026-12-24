import type {
  CheckCommandJsonDocument,
  CheckCommandPackage,
  CheckCommandRefusal,
  CheckCommandResult,
} from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type {
  PlatformCheck,
  PlatformCheckIdentity,
  PlatformCheckResultDocument,
} from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';

import type { CommandOutput } from './command-output.ts';

import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { listPackageEntries } from '@rattlebell/contract/names';
import { platformCheckIdentitySchema } from '@rattlebell/contract/platform-checks';

import { checkProjectRootVersion } from './check-project.ts';
import { parseCommandOutput } from './command-output.ts';

export type CheckCommandOutput = CommandOutput<CheckCommandJsonDocument>;

type PlatformCheckResultDocumentUndecided = Extract<PlatformCheckResultDocument, { state: 'undecided'; }>;

// TypeScript narrows a union by a field of its own, not by document.state, so kind names the variant.
type PlatformCheckAnswerDecided = {
  kind: 'decided';
  document: Exclude<PlatformCheckResultDocument, PlatformCheckResultDocumentUndecided>;
};

type PlatformCheckAnswerUndecided = {
  kind: 'undecided';
  document: PlatformCheckResultDocumentUndecided;
  // The text the log names the undecided answer by.
  reason: string;
};

export type PlatformCheckAnswer = PlatformCheckAnswerDecided | PlatformCheckAnswerUndecided;

export const parseCheckCommandOutput = (stdoutLines: string[] | null): CheckCommandOutput =>
{
  return parseCommandOutput({
    stdoutLines: stdoutLines,
    commandText: 'bell check',
    schema: checkCommandJsonDocumentSchema,
  });
};

// The parse strips what a check or the environment holds beside the identity, which the closed document refuses.
const buildResultIdentity = (
  identity: PlatformCheckIdentity,
): PlatformCheckIdentity & Pick<PlatformCheckResultDocument, 'formatVersion'> =>
{
  return { formatVersion: 1, ...platformCheckIdentitySchema.parse(identity) };
};

export const buildUndecidedAnswer = (
  identity: PlatformCheckIdentity,
  reason: string,
): PlatformCheckAnswerUndecided =>
{
  return { kind: 'undecided', document: { ...buildResultIdentity(identity), state: 'undecided' }, reason: reason };
};

// The build of the check holds the version under check and the dependency versions of the check, each once; the entry
// of the root project is taken out before.
const isPackageSetOfCheck = (packages: CheckCommandPackage[], check: PlatformCheck): boolean =>
{
  const expected: [PackageName, Version][] = [[check.name, check.version], ...listPackageEntries(check.dependencies)];
  const versionsByName = new Map(packages.map((entry) => [entry.name, entry.version]));

  if (packages.length !== expected.length || versionsByName.size !== packages.length)
  {
    return false;
  }

  return expected.every(([name, version]) => versionsByName.get(name) === version);
};

// The refusal at the end of the chain of refused dependencies, the given one where it names no dependency. Null where
// the chain leads to no refused entry or in a circle.
const findRootRefusal = (
  refusal: CheckCommandRefusal,
  packages: CheckCommandPackage[],
): CheckCommandRefusal | null =>
{
  if (refusal.kind !== 'dependency-refused')
  {
    return refusal;
  }

  const dependency = packages.find((candidate) =>
    candidate.name === refusal.name && candidate.version === refusal.version
  );

  if (dependency?.state !== 'refused')
  {
    return null;
  }

  // Each entry leads on once, so a circle ends at a missing one.
  return findRootRefusal(dependency.refusal, packages.filter((candidate) => candidate !== dependency));
};

const resultToAnswer = (params: {
  check: PlatformCheck;
  rootName: PackageName;
  result: CheckCommandResult;
}): PlatformCheckAnswer =>
{
  // The document names the target of the check, so a build for another one must not answer it.
  if (params.result.target !== params.check.target)
  {
    return buildUndecidedAnswer(
      params.check,
      params.result.target === undefined
        ? 'the output of bell check names no target'
        : 'bell check ran for another target than the check',
    );
  }

  const packages = params.result.packages.filter((entry) =>
    entry.name !== params.rootName || entry.version !== checkProjectRootVersion
  );
  const entry = packages.find((candidate) =>
    candidate.name === params.check.name && candidate.version === params.check.version
  );

  if (entry === undefined)
  {
    return buildUndecidedAnswer(params.check, 'the output of bell check holds no entry for the version under check');
  }

  if (!isPackageSetOfCheck(packages, params.check))
  {
    return buildUndecidedAnswer(
      params.check,
      'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    );
  }

  const identity = buildResultIdentity(params.check);

  switch (entry.state)
  {
    case 'accepted':
      return { kind: 'decided', document: { ...identity, state: 'accepted' } };
    case 'refused':
    {
      const refusal = entry.refusal;

      // The registry knows no such refusal.
      if (refusal.kind === 'source-rejected')
      {
        return buildUndecidedAnswer(params.check, 'Rattle rejects the source of the version under check');
      }

      const rootRefusal = findRootRefusal(refusal, packages);

      if (rootRefusal === null)
      {
        return buildUndecidedAnswer(
          params.check,
          'the output of bell check does not say why a dependency of the version under check is refused',
        );
      }

      // The registry would store a refusal whose cause it does not know.
      if (rootRefusal.kind === 'source-rejected')
      {
        return buildUndecidedAnswer(
          params.check,
          'bell check refused the version under check for a dependency whose source Rattle rejects',
        );
      }

      return { kind: 'decided', document: { ...identity, state: 'refused', refusal: refusal } };
    }
    case 'undecided':
      return buildUndecidedAnswer(params.check, 'bell check answered undecided for the version under check');
  }
};

export const toPlatformCheckAnswer = (params: {
  check: PlatformCheck;
  // The name of the throwaway project, whose entry at its version is no package of the check.
  rootName: PackageName;
  output: CheckCommandOutput;
}): PlatformCheckAnswer =>
{
  if (params.output.kind === 'unreadable')
  {
    return buildUndecidedAnswer(params.check, params.output.reason);
  }

  const document = params.output.document;

  if (!document.ok)
  {
    return buildUndecidedAnswer(params.check, `bell check ended with the error ${document.error.code}`);
  }

  const answer = resultToAnswer({ check: params.check, rootName: params.rootName, result: document.result });

  // Undecided or not, the answer says what it was made with.
  if (document.result.provenance !== undefined)
  {
    answer.document.provenance = document.result.provenance;
  }

  return answer;
};

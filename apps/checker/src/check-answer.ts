import type {
  CheckCommandJsonDocument,
  CheckCommandPackage,
  CheckCommandResult,
} from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheck, PlatformCheckResultDocument } from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';

import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { findPackageEntry, formatPackageVersionDisplayName, listPackageEntries } from '@rattlebell/contract/names';

import { checkProjectRootVersion } from './check-project.ts';

type CheckCommandOutputParsed = {
  kind: 'parsed';
  document: CheckCommandJsonDocument;
};

type CheckCommandOutputUnreadable = {
  kind: 'unreadable';
  reason: string;
};

export type CheckCommandOutput = CheckCommandOutputParsed | CheckCommandOutputUnreadable;

export type PlatformCheckResultIdentity = Pick<PlatformCheckResultDocument, 'name' | 'version' | 'rattle' | 'target'>;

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

// stdoutLines is null for a stdout past the bound of the runner.
export const parseCheckCommandOutput = (stdoutLines: string[] | null): CheckCommandOutput =>
{
  if (stdoutLines === null)
  {
    return { kind: 'unreadable', reason: 'bell check wrote more to stdout than the runner reads' };
  }

  const [line] = stdoutLines;

  if (line === undefined || stdoutLines.length !== 1)
  {
    return { kind: 'unreadable', reason: `bell check wrote ${stdoutLines.length} lines to stdout, not one` };
  }

  let json: unknown;

  try
  {
    json = JSON.parse(line);
  }
  catch
  {
    return { kind: 'unreadable', reason: 'the stdout line of bell check is not JSON' };
  }

  const document = checkCommandJsonDocumentSchema.safeParse(json);

  if (!document.success)
  {
    return { kind: 'unreadable', reason: 'the stdout line of bell check is not the JSON of bell check' };
  }

  return { kind: 'parsed', document: document.data };
};

const buildResultIdentity = (
  identity: PlatformCheckResultIdentity,
): PlatformCheckResultIdentity & Pick<PlatformCheckResultDocument, 'formatVersion'> =>
{
  return {
    formatVersion: 1,
    name: identity.name,
    version: identity.version,
    rattle: identity.rattle,
    target: identity.target,
  };
};

export const buildUndecidedAnswer = (
  identity: PlatformCheckResultIdentity,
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

      if (
        refusal.kind === 'dependency-refused'
        && findPackageEntry(params.check.dependencies, refusal.name) !== refusal.version
      )
      {
        return buildUndecidedAnswer(
          params.check,
          `bell check refused the version under check for the dependency ${
            formatPackageVersionDisplayName(refusal.name, refusal.version)
          }, which is not a dependency version of the check`,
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

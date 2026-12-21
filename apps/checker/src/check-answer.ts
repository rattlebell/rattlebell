import type { CheckCommandJsonDocument, CheckCommandResult } from '@rattlebell/contract/command-json';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheck, PlatformCheckResultDocument } from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';

import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { findPackageEntry, formatPackageVersionDisplayName, listPackageEntries } from '@rattlebell/contract/names';

import { CHECK_PROJECT_ROOT_NAME } from './check-project.ts';

type CheckCommandOutputParsed = {
  kind: 'parsed';
  document: CheckCommandJsonDocument;
};

type CheckCommandOutputUnreadable = {
  kind: 'unreadable';
  reason: string;
};

export type CheckCommandOutput = CheckCommandOutputParsed | CheckCommandOutputUnreadable;

export type PlatformCheckResultIdentity = Pick<PlatformCheckResultDocument, 'name' | 'version' | 'rattle'>;

// The reason is the text the log names an undecided answer by; null for an answer the build decided.
export type PlatformCheckAnswer = {
  document: PlatformCheckResultDocument;
  reason: string | null;
};

type CheckCommandPackage = CheckCommandResult['packages'][number];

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

export const buildUndecidedAnswer = (identity: PlatformCheckResultIdentity, reason: string): PlatformCheckAnswer =>
{
  return {
    document: {
      formatVersion: 1,
      name: identity.name,
      version: identity.version,
      rattle: identity.rattle,
      state: 'undecided',
    },
    reason: reason,
  };
};

// The build of the check holds the version under check and the dependency versions of the check, each once, and no
// other package beside the root project.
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

export const toPlatformCheckResultDocument = (params: {
  check: PlatformCheck;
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

  const packages = document.result.packages.filter((entry) => entry.name !== CHECK_PROJECT_ROOT_NAME);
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

  const identity = {
    formatVersion: 1,
    name: params.check.name,
    version: params.check.version,
    rattle: params.check.rattle,
  } as const;

  switch (entry.state)
  {
    case 'accepted':
      return { document: { ...identity, state: 'accepted' }, reason: null };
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

      return { document: { ...identity, state: 'refused', refusal: refusal }, reason: null };
    }
    case 'undecided':
      return buildUndecidedAnswer(params.check, 'bell check answered undecided for the version under check');
  }
};

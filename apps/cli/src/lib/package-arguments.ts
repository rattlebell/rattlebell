import type { z } from 'zod';

import type { CommandName } from '@rattlebell/contract/commands';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { CallOptions } from './shell-arguments.ts';

import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  parsePackageDisplayName,
} from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { findRegistryOption } from './registry.ts';
import { listOptionWords } from './shell-arguments.ts';

export type PackageRangeArgument = {
  name: PackageName;
  // null when the argument names no range.
  range: Range | null;
};

// A typed name may be @Scope/Name or Scope__Name in any case; the crate name is lower case.
export const parseArgumentPackageName = (text: string): BellResult<PackageName> =>
{
  return parsePackageDisplayName(text.toLowerCase());
};

// <name> or <name>@<version>, as a person types the package in a command; null names no version.
export const formatPackageArgument = (name: PackageName, version: Range | Version | null): string =>
{
  const packageText = formatPackageDisplayName(name);

  return version === null ? packageText : `${packageText}@${version}`;
};

// A call bell suggests: copied as it stands, it takes the same package of the same registry.
export const formatPackageCall = (params: {
  context: Pick<CommandContext, 'registryUrl' | 'env'>;
  commandText: `bell ${CommandName}`;
  // Without --registry, which the context decides.
  options: CallOptions;
  name: PackageName;
  // null names none.
  version: Version | null;
}): string =>
{
  return [
    params.commandText,
    ...listOptionWords({ ...params.options, registry: findRegistryOption(params.context) }),
    formatPackageArgument(params.name, params.version),
  ].join(' ');
};

type VersionTextFault = {
  versionText: string;
  // As a person types the package.
  displayName: string;
};

// Reads <name>[@<version>], where the schema says what may stand behind the @; the version is null where none does. A
// scoped name starts with @, so only a later @ starts the version.
const parseArgumentParts = <TSchema extends z.ZodType>(params: {
  text: string;
  schema: TSchema;
  buildFaultError: (fault: VersionTextFault) => BellError;
}): BellResult<{ name: PackageName; version: z.infer<TSchema> | null; }> =>
{
  const separatorIndex = params.text.lastIndexOf('@');
  const hasVersion = separatorIndex > 0;
  const name = parseArgumentPackageName(hasVersion ? params.text.slice(0, separatorIndex) : params.text);

  if (!name.success)
  {
    return name;
  }

  if (!hasVersion)
  {
    return { success: true, value: { name: name.value, version: null } };
  }

  const versionText = params.text.slice(separatorIndex + 1);
  const version = params.schema.safeParse(versionText);

  if (!version.success)
  {
    const fault = { versionText: versionText, displayName: formatPackageDisplayName(name.value) };

    return { success: false, error: params.buildFaultError(fault) };
  }

  return { success: true, value: { name: name.value, version: version.data } };
};

// The purpose says what the command does without a range, such as `to take the newest version`.
const parseRangeArgument = (text: string, rangelessPurpose: string): BellResult<PackageRangeArgument> =>
{
  const parts = parseArgumentParts({
    text: text,
    schema: rangeSchema,
    buildFaultError: (fault) =>
    {
      return {
        code: 'invalid-request',
        message:
          `The argument "${text}" names the range "${fault.versionText}", which is not a range of semantic versions.`,
        fix:
          `Write the range after the last @ as a semantic version range, such as ${fault.displayName}@^1.2.0, or leave out the @ ${rangelessPurpose}.`,
      };
    },
  });

  return parts.success ? { success: true, value: { name: parts.value.name, range: parts.value.version } } : parts;
};

const parseArgumentList = <TArgument>(params: {
  positionals: string[];
  usage: string;
  parseArgument: (text: string) => BellResult<TArgument>;
  getArgumentName: (argument: TArgument) => PackageName;
}): BellResult<TArgument[]> =>
{
  if (params.positionals.length === 0)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `No package was named; the usage is \`${params.usage}\`.`,
        fix: `Run the command again with at least one package name, as \`${params.usage}\` shows.`,
      },
    };
  }

  const parsedArguments: TArgument[] = [];
  const seenNames = new Set<PackageName>();

  for (const positional of params.positionals)
  {
    const parsed = params.parseArgument(positional);

    if (!parsed.success)
    {
      return parsed;
    }

    const name = params.getArgumentName(parsed.value);

    if (seenNames.has(name))
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `The package ${formatPackageDisplayName(name)} is named more than once.`,
          fix: `Name the package ${formatPackageDisplayName(name)} once and run the command again.`,
        },
      };
    }

    seenNames.add(name);
    parsedArguments.push(parsed.value);
  }

  return { success: true, value: parsedArguments };
};

export const parseDependencyArguments = (positionals: string[], usage: string): BellResult<PackageRangeArgument[]> =>
{
  return parseArgumentList({
    positionals: positionals,
    usage: usage,
    parseArgument: (text) => parseRangeArgument(text, 'to take the newest version'),
    getArgumentName: (argument) =>
    {
      return argument.name;
    },
  });
};

export const parsePackageNameArguments = (positionals: string[], usage: string): BellResult<PackageName[]> =>
{
  return parseArgumentList({
    positionals: positionals,
    usage: usage,
    parseArgument: parseArgumentPackageName,
    getArgumentName: (name) =>
    {
      return name;
    },
  });
};

// The refusal of the names a command does not work on; null when it holds all of them.
export const findAbsentPackagesError = (params: {
  names: PackageName[];
  heldNames: PackageName[];
  usage: string;
  // What the held names are, such as "kept packages".
  heldText: string;
  formatMessage: (absentList: string, heldList: string) => string;
}): BellError | null =>
{
  const absentNames = params.names.filter((name) => !params.heldNames.includes(name));

  if (absentNames.length === 0)
  {
    return null;
  }

  const heldList = params.heldNames.length === 0 ? 'none' : formatPackageDisplayNames(params.heldNames);

  return {
    code: 'not-found',
    message: params.formatMessage(formatPackageDisplayNames(absentNames), heldList),
    fix: `Run \`${params.usage}\` again with only names of ${params.heldText}: ${heldList}.`,
  };
};

export const parseSingleArgument = <TArgument>(params: {
  positionals: string[];
  usage: string;
  expected: string;
  fix: string;
  parseArgument: (text: string) => BellResult<TArgument>;
}): BellResult<TArgument> =>
{
  const [text, ...rest] = params.positionals;

  if (text === undefined || rest.length > 0)
  {
    const given = text === undefined ? 'none' : `${params.positionals.length}: ${params.positionals.join(' ')}`;

    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The command takes exactly ${params.expected}, and got ${given}; the usage is \`${params.usage}\`.`,
        fix: params.fix,
      },
    };
  }

  return params.parseArgument(text);
};

export const parsePackageNameArgument = (positionals: string[], usage: string): BellResult<PackageName> =>
{
  return parseSingleArgument({
    positionals: positionals,
    usage: usage,
    expected: 'one package name',
    fix: `Run \`${usage}\` with one package name, written as @acme/file_path or as acme__file_path.`,
    parseArgument: parseArgumentPackageName,
  });
};

export const parsePackageRangeArgument = (
  positionals: string[],
  usage: string,
): BellResult<PackageRangeArgument> =>
{
  return parseSingleArgument({
    positionals: positionals,
    usage: usage,
    expected: 'one package as <name>[@<range>]',
    fix:
      `Run \`${usage}\` with one package, written as @acme/file_path or, for a range of its versions, as @acme/file_path@^1.2.0.`,
    parseArgument: (text) => parseRangeArgument(text, 'to name every version'),
  });
};

export type PackageVersionArgument = {
  name: PackageName;
  version: Version;
};

const parseVersionArgument = (text: string, fix: string): BellResult<PackageVersionArgument> =>
{
  const parts = parseArgumentParts({
    text: text,
    schema: versionSchema,
    buildFaultError: (fault) =>
    {
      return {
        code: 'invalid-request',
        message: `The version "${fault.versionText}" is not a semantic version.`,
        fix: fix,
      };
    },
  });

  if (!parts.success)
  {
    return parts;
  }

  if (parts.value.version === null)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The argument "${text}" names no version.`,
        fix: fix,
      },
    };
  }

  return { success: true, value: { name: parts.value.name, version: parts.value.version } };
};

export const parsePackageVersionArgument = (
  positionals: string[],
  usage: string,
): BellResult<PackageVersionArgument> =>
{
  const fix =
    `Run \`${usage}\` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.`;

  return parseSingleArgument({
    positionals: positionals,
    usage: usage,
    expected: 'one package version as <name>@<version>',
    fix: fix,
    parseArgument: (text) => parseVersionArgument(text, fix),
  });
};

export type VersionPairArgument = {
  name: PackageName;
  before: Version;
  // null when the call names one version alone.
  after: Version | null;
};

export const parseVersionPairArguments = (
  [beforeText, afterText, ...rest]: [string, ...string[]],
  usage: string,
): BellResult<VersionPairArgument> =>
{
  const fix =
    `Run \`${usage}\` with the earlier version and the later one, such as @acme/file_path@1.0.0 @acme/file_path@1.1.0, or with the earlier one alone.`;

  if (rest.length > 0)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The command takes at most two versions of one package, and got ${rest.length + 2}.`,
        fix: fix,
      },
    };
  }

  const before = parseVersionArgument(beforeText, fix);
  const after = afterText === undefined ? null : parseVersionArgument(afterText, fix);

  if (!before.success)
  {
    return before;
  }

  if (after === null)
  {
    return { success: true, value: { name: before.value.name, before: before.value.version, after: null } };
  }

  if (!after.success)
  {
    return after;
  }

  if (after.value.name !== before.value.name)
  {
    const names = [before.value.name, after.value.name];

    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The command compares two versions of one package, and got ${formatPackageDisplayNames(names)}.`,
        fix: fix,
      },
    };
  }

  return {
    success: true,
    value: { name: before.value.name, before: before.value.version, after: after.value.version },
  };
};

export type PackageArgument = {
  name: PackageName;
  // null when the argument names no version.
  version: Version | null;
};

export const parsePackageArgument = (positionals: string[], usage: string): BellResult<PackageArgument> =>
{
  return parseSingleArgument({
    positionals: positionals,
    usage: usage,
    expected: 'one package as <name>[@<version>]',
    fix: `Run \`${usage}\` with one package, written as @acme/http or, for one exact version, as @acme/http@1.2.0.`,
    parseArgument: (text) =>
    {
      return parseArgumentParts({
        text: text,
        schema: versionSchema,
        buildFaultError: (fault) =>
        {
          return {
            code: 'invalid-request',
            message: `The argument "${text}" names "${fault.versionText}", which is not one exact version.`,
            fix:
              `Write an exact version after the last @, such as ${fault.displayName}@1.2.0, and no range, or leave out the @ to take the newest version.`,
          };
        },
      });
    },
  });
};

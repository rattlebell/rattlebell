import type { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { CompilerCommandText } from '../toolchain/host.ts';

import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  parsePackageDisplayName,
} from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import { listRegistryOptionWords } from './registry.ts';

export type DependencyArgument = {
  name: PackageName;
  // null when the argument names no range.
  range: Range | null;
};

// A typed name may be @Scope/Name or Scope__Name in any case; the crate name is lower case.
const parseArgumentPackageName = (text: string): BellResult<PackageName> =>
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
  commandText: CompilerCommandText;
  optionWords: string[];
  name: PackageName;
  // null names none.
  version: Version | null;
}): string =>
{
  return [
    params.commandText,
    ...params.optionWords,
    ...listRegistryOptionWords(params.context),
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

const parseDependencyArgument = (text: string): BellResult<DependencyArgument> =>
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
          `Write the range after the last @ as a semantic version range, such as ${fault.displayName}@^1.2.0, or leave out the @ to take the newest version.`,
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

export const parseDependencyArguments = (positionals: string[], usage: string): BellResult<DependencyArgument[]> =>
{
  return parseArgumentList({
    positionals: positionals,
    usage: usage,
    parseArgument: parseDependencyArgument,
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

// The held packages a call names, in the order of its names, or the refusal of the names outside them.
export const selectHeldPackages = <THeld extends { name: PackageName; }>(params: {
  // null when the call names no package, which selects every held one.
  names: PackageName[] | null;
  held: THeld[];
  usage: string;
  // What the held packages are, such as "kept packages".
  heldText: string;
  formatMessage: (absentList: string, heldList: string) => string;
}): BellResult<THeld[]> =>
{
  if (params.names === null)
  {
    return { success: true, value: params.held };
  }

  const heldNames = params.held.map((heldPackage) => heldPackage.name);
  const absentNames = params.names.filter((name) => !heldNames.includes(name));

  if (absentNames.length === 0)
  {
    return {
      success: true,
      value: params.names.flatMap((name) => params.held.filter((heldPackage) => heldPackage.name === name)),
    };
  }

  const heldList = heldNames.length === 0 ? 'none' : formatPackageDisplayNames(heldNames);

  return {
    success: false,
    error: {
      code: 'not-found',
      message: params.formatMessage(formatPackageDisplayNames(absentNames), heldList),
      fix: `Run \`${params.usage}\` again with only names of ${params.heldText}: ${heldList}.`,
    },
  };
};

const findSinglePositional = (params: {
  positionals: string[];
  usage: string;
  expected: string;
  fix: string;
}): BellResult<string> =>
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

  return { success: true, value: text };
};

export const parsePackageNameArgument = (positionals: string[], usage: string): BellResult<PackageName> =>
{
  const text = findSinglePositional({
    positionals: positionals,
    usage: usage,
    expected: 'one package name',
    fix: `Run \`${usage}\` with one package name, written as @acme/file_path or as acme__file_path.`,
  });

  if (!text.success)
  {
    return text;
  }

  return parseArgumentPackageName(text.value);
};

export type PackageVersionArgument = {
  name: PackageName;
  version: Version;
};

export const parsePackageVersionArgument = (
  positionals: string[],
  usage: string,
): BellResult<PackageVersionArgument> =>
{
  const fix =
    `Run \`${usage}\` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.`;
  const single = findSinglePositional({
    positionals: positionals,
    usage: usage,
    expected: 'one package version as <name>@<version>',
    fix: fix,
  });

  if (!single.success)
  {
    return single;
  }

  const parts = parseArgumentParts({
    text: single.value,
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
        message: `The argument "${single.value}" names no version.`,
        fix: fix,
      },
    };
  }

  return { success: true, value: { name: parts.value.name, version: parts.value.version } };
};

export type PackageArgument = {
  name: PackageName;
  // null when the argument names no version.
  version: Version | null;
};

export const parsePackageArgument = (positionals: string[], usage: string): BellResult<PackageArgument> =>
{
  const single = findSinglePositional({
    positionals: positionals,
    usage: usage,
    expected: 'one package as <name>[@<version>]',
    fix: `Run \`${usage}\` with one package, written as @acme/http or, for one exact version, as @acme/http@1.2.0.`,
  });

  if (!single.success)
  {
    return single;
  }

  return parseArgumentParts({
    text: single.value,
    schema: versionSchema,
    buildFaultError: (fault) =>
    {
      return {
        code: 'invalid-request',
        message: `The argument "${single.value}" names "${fault.versionText}", which is not one exact version.`,
        fix:
          `Write an exact version after the last @, such as ${fault.displayName}@1.2.0, and no range, or leave out the @ to take the newest version.`,
      };
    },
  });
};

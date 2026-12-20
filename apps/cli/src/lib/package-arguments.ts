import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName, parsePackageDisplayName } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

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

const parseDependencyArgument = (text: string): BellResult<DependencyArgument> =>
{
  // A scoped name starts with @, so only a later @ starts the range.
  const rangeSeparatorIndex = text.lastIndexOf('@');
  const typesRange = rangeSeparatorIndex > 0;
  const name = parseArgumentPackageName(typesRange ? text.slice(0, rangeSeparatorIndex) : text);

  if (!name.success)
  {
    return name;
  }

  if (!typesRange)
  {
    return { success: true, value: { name: name.value, range: null } };
  }

  const rangeText = text.slice(rangeSeparatorIndex + 1);
  const range = rangeSchema.safeParse(rangeText);

  if (!range.success)
  {
    const displayName = formatPackageDisplayName(name.value);

    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The argument "${text}" names the range "${rangeText}", which is not a range of semantic versions.`,
        fix:
          `Write the range after the last @ as a semantic version range, such as ${displayName}@^1.2.0, or leave out the @ to take the newest version.`,
      },
    };
  }

  return { success: true, value: { name: name.value, range: range.data } };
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

  const text = single.value;
  // A scoped name starts with @, so only a later @ starts the version.
  const versionSeparatorIndex = text.lastIndexOf('@');

  if (versionSeparatorIndex <= 0)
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

  const name = parseArgumentPackageName(text.slice(0, versionSeparatorIndex));

  if (!name.success)
  {
    return name;
  }

  const versionText = text.slice(versionSeparatorIndex + 1);
  const version = versionSchema.safeParse(versionText);

  if (!version.success)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The version "${versionText}" is not a semantic version.`,
        fix: fix,
      },
    };
  }

  return { success: true, value: { name: name.value, version: version.data } };
};

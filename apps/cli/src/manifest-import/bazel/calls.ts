import { findOwnEntry } from '@rattlebell/contract/names';

import type { NearKeys } from '../foreign/keys.ts';
import type { ForeignFile, ForeignKey, ForeignUnreadPart, ManifestKey } from '../foreign/package.ts';
import type { StarlarkCall } from './starlark-calls.ts';

import { buildNearKeys, listForeignKeys, proofNearKeys } from '../foreign/keys.ts';

// What a call of a BUILD.bazel or a MODULE.bazel says in the words of the import.

// The name of the module of the compiler and its library.
export const RATTLE_MODULE_NAME = 'rattle';

const callNearKeys: NearKeys = { license: 'license', licenses: 'license' };

const argumentNearKeys: NearKeys = {
  'package.default_applicable_licenses': 'license',
  'package.default_package_metadata': 'license',
  ...buildNearKeys(['rattle_library', 'rattle_binary'], {
    ...proofNearKeys,
    root: 'root',
    applicable_licenses: 'license',
    licenses: 'license',
    package_metadata: 'license',
  }),
};

// The arguments that pin a module: of a bazel_dep, of the overrides by version, by git, and by archive.
const versionArgumentNames = ['version', 'commit', 'tag', 'integrity'];

const findCallNearKey = (call: StarlarkCall): ManifestKey | null =>
{
  const moduleName = findOwnEntry(call.namedValues, 'module_name') ?? findOwnEntry(call.namedValues, 'name');
  const pinsCompiler = moduleName === RATTLE_MODULE_NAME
    && versionArgumentNames.some((name) => Object.hasOwn(call.namedValues, name));

  return pinsCompiler ? 'rattle' : findOwnEntry(callNearKeys, call.name);
};

// A call bell takes no value of, with the arguments it reads.
export const callToForeignKey = (file: ForeignFile, call: StarlarkCall): ForeignKey =>
{
  const hasNamedValues = Object.keys(call.namedValues).length > 0;
  const mixedValues = hasNamedValues ? [...call.positionalValues, call.namedValues] : call.positionalValues;

  return {
    file: file.path,
    key: call.name,
    value: call.positionalValues.length === 0 ? call.namedValues : mixedValues,
    nearKey: findCallNearKey(call),
  };
};

// The arguments of a call bell takes some of, less those of takenValues.
export const listArgumentKeys = (params: {
  file: ForeignFile;
  call: StarlarkCall;
  // The name of the rule, which a load may give another name.
  ruleName: string;
  takenValues: Record<string, unknown>;
}): ForeignKey[] =>
{
  return listForeignKeys({
    file: params.file.path,
    input: { [params.ruleName]: params.call.namedValues },
    output: { [params.ruleName]: params.takenValues },
    nearKeys: argumentNearKeys,
  });
};

export const listUnreadArguments = (file: ForeignFile, call: StarlarkCall): ForeignUnreadPart[] =>
{
  return call.unreadArguments.map((argument) =>
  {
    return {
      file: file.path,
      line: argument.line,
      key: argument.key === null ? null : `${call.name}.${argument.key}`,
    };
  });
};

export const linesToUnreadParts = (file: ForeignFile, lines: number[]): ForeignUnreadPart[] =>
{
  return lines.map((line) =>
  {
    return { file: file.path, line: line, key: null };
  });
};

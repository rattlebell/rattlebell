import type { BellResult } from '@rattlebell/contract/errors';

import { z } from 'zod';

import type { ForeignFile, ForeignFiles, ForeignKey, ForeignUnreadPart } from '../foreign/package.ts';
import type { StarlarkCall } from './starlark-calls.ts';

import { findForeignFile, optionalTextSchema, parseForeignValue } from '../foreign/documents.ts';
import { callToForeignKey, linesToUnreadParts, listArgumentKeys, listUnreadArguments } from './calls.ts';
import { readStarlarkCalls } from './starlark-calls.ts';

export const MODULE_FILE_NAME = 'MODULE.bazel';

const moduleArgumentsSchema = z.object({ name: optionalTextSchema, version: optionalTextSchema });
const dependencyArgumentsSchema = z.object({
  name: z.string().optional(),
  version: optionalTextSchema,
  repo_name: optionalTextSchema,
});

// Each call that puts a module in a place of its own, with its argument that names the place.
const overridePlaceKeys = { local_path_override: 'path', git_override: 'remote', archive_override: 'urls' } as const;

const overrideArgumentsSchema = z.object({
  module_name: z.string().optional(),
  path: z.string().optional(),
  remote: z.string().optional(),
  urls: z.union([z.string(), z.array(z.string())]).optional(),
});

type TakenCall = {
  call: StarlarkCall;
  // The arguments bell reads of it.
  takenValues: Record<string, unknown>;
};

export type ModuleDependency = TakenCall & {
  moduleName: string;
  version: string | null;
};

export type ModuleOverride = TakenCall & {
  kind: 'folder' | 'origin';
  // The path of a folder on this machine, or the address of a repository or an archive.
  place: string;
};

const isOverrideName = (name: string): name is keyof typeof overridePlaceKeys =>
{
  return Object.hasOwn(overridePlaceKeys, name);
};

export type BazelModule = {
  file: ForeignFile;
  name: string | null;
  version: string | null;
  dependencyByRepository: ReadonlyMap<string, ModuleDependency>;
  overrideByModule: ReadonlyMap<string, ModuleOverride>;
  calls: StarlarkCall[];
  unreadParts: ForeignUnreadPart[];
};

// null where no MODULE.bazel is among the files.
export const readBazelModule = (files: ForeignFiles): BellResult<BazelModule | null> =>
{
  const file = findForeignFile(files, MODULE_FILE_NAME);

  if (file === null)
  {
    return { success: true, value: null };
  }

  const { calls, unreadLines } = readStarlarkCalls(file.text);
  const dependencyByRepository = new Map<string, ModuleDependency>();
  const overrideByModule = new Map<string, ModuleOverride>();
  let name: string | null = null;
  let version: string | null = null;

  for (const call of calls)
  {
    if (call.name === 'module')
    {
      const values = parseForeignValue({ file: file, input: call.namedValues, schema: moduleArgumentsSchema });

      if (!values.success)
      {
        return values;
      }

      name = values.value.name;
      version = values.value.version;
    }

    if (call.name === 'bazel_dep')
    {
      const values = parseForeignValue({ file: file, input: call.namedValues, schema: dependencyArgumentsSchema });

      if (!values.success)
      {
        return values;
      }

      if (values.value.name !== undefined)
      {
        // The schema answers null for an argument the call does not hold.
        const heldValues = Object.entries(values.value).filter(([key]) => Object.hasOwn(call.namedValues, key));

        dependencyByRepository.set(values.value.repo_name ?? values.value.name, {
          call: call,
          takenValues: Object.fromEntries(heldValues),
          moduleName: values.value.name,
          version: values.value.version,
        });
      }
    }

    if (isOverrideName(call.name))
    {
      const values = parseForeignValue({ file: file, input: call.namedValues, schema: overrideArgumentsSchema });

      if (!values.success)
      {
        return values;
      }

      const placeKey = overridePlaceKeys[call.name];
      const placeValue = values.value[placeKey];
      // The further addresses of an archive are mirrors of the first one.
      const place = Array.isArray(placeValue) ? placeValue[0] : placeValue;
      const moduleName = values.value.module_name;

      if (moduleName !== undefined && place !== undefined)
      {
        overrideByModule.set(moduleName, {
          call: call,
          takenValues: { module_name: moduleName, [placeKey]: placeValue },
          kind: placeKey === 'path' ? 'folder' : 'origin',
          place: place,
        });
      }
    }
  }

  return {
    success: true,
    value: {
      file: file,
      name: name,
      version: version,
      dependencyByRepository: dependencyByRepository,
      overrideByModule: overrideByModule,
      calls: calls,
      unreadParts: [
        ...linesToUnreadParts(file, unreadLines),
        ...calls.flatMap((call) => listUnreadArguments(file, call)),
      ],
    },
  };
};

// What the file holds beyond the name and the version of the module and the calls the dependencies rest on.
export const listModuleKeys = (params: {
  module: BazelModule;
  crateName: string;
  takenCalls: TakenCall[];
}): ForeignKey[] =>
{
  const takenValuesByCall = new Map(params.takenCalls.map((taken) => [taken.call, taken.takenValues]));

  return params.module.calls.flatMap((call) =>
  {
    // The name of a module is no name of a crate, so it stays out of what the user settles.
    const moduleValues = params.module.name === params.crateName
      ? { name: params.module.name, version: null }
      : { version: null };
    const takenValues = call.name === 'module' ? moduleValues : takenValuesByCall.get(call);

    return takenValues === undefined
      ? [callToForeignKey(params.module.file, call)]
      : listArgumentKeys({ file: params.module.file, call: call, ruleName: call.name, takenValues: takenValues });
  });
};

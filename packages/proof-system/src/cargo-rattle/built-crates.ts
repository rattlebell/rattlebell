import type { BellError } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';

import type { BuiltCrate } from '../proof-system.ts';
import type { ToolPath } from './tool-places.ts';
import type { ToolProject } from './tool-project.ts';

import {
  buildArtifactFileName,
  buildPackedArtifactFileName,
  requiredArtifactKinds,
} from '@rattlebell/contract/artifact-entry';
import { integritySchema, integrityToHexDigest } from '@rattlebell/contract/versions';

import { buildOutsideCauseError } from './outside-cause-error.ts';

// What a proof takes of a crate an earlier one built, and what it refuses before the tool starts.

// Of the file below, as the release 0.1.0-preview.4 has it. take-crates.py replaces a method of the tool, so it fits the
// very file it was written for.
export const crateTakingToolIntegrity = integritySchema.parse('sha256-c4NRePA3/HcMZgg2JVvi6EWyQwToNrVqxr4G5/tIMoU=');

export const CRATE_TAKING_TOOL_FILE_NAME = 'cargo_rattle.py';

// The files of a crate that the steps of the crates above it and the verdict read, the very ones an artifact entry has to
// hold. The tool also leaves its bodies, which it builds again from the source before each verdict, and its records,
// which no step opens.
export const listBuiltFileNames = (crateName: CrateName): string[] =>
{
  return requiredArtifactKinds.proof.map((kind) => buildArtifactFileName(crateName, kind));
};

export const buildBuiltCrateError = (cause: string): BellError =>
{
  return buildOutsideCauseError({ code: 'build-failed', programText: 'cargo-rattle prove', cause: cause });
};

// null where each one is a crate of a dependency of the project.
export const findNamedCrateFault = (toolProject: ToolProject, builtCrates: BuiltCrate[]): string | null =>
{
  const seenNames = new Set<CrateName>();

  for (const builtCrate of builtCrates)
  {
    const crate = toolProject.crates.find((entry) => entry.name === builtCrate.name);

    if (crate === undefined)
    {
      return `the project has no crate ${builtCrate.name}, which was handed over as built`;
    }

    if (crate.package.name === toolProject.rootPackage.name)
    {
      return `the crate ${builtCrate.name} was handed over as built, and it is of the package the proof is for`;
    }

    if (crate.package.version !== builtCrate.version)
    {
      return `the crate ${builtCrate.name} was handed over as built in the version ${builtCrate.version}, and the project has ${crate.package.version}`;
    }

    if (seenNames.has(builtCrate.name))
    {
      return `the crate ${builtCrate.name} was handed over as built twice`;
    }

    seenNames.add(builtCrate.name);
  }

  return null;
};

// null where the folder holds the files a proof takes, each packed, a regular one, and with an integrity, and nothing
// else.
export const findBuiltFolderFault = (
  builtCrate: BuiltCrate,
  entries: { name: string; isFile: () => boolean; }[],
): string | null =>
{
  const fileNames = new Set(listBuiltFileNames(builtCrate.name));
  const packedNames = new Set([...fileNames].map(buildPackedArtifactFileName));
  const givenNames = new Set(Object.keys(builtCrate.files));
  const heldNames = new Set(entries.map((entry) => entry.name));
  const crateText = `the built crate ${builtCrate.name}`;
  const [unnamedFileName] = fileNames.difference(givenNames);
  const [missingFileName] = packedNames.difference(heldNames);
  const [unknownFileName] = givenNames.difference(fileNames).union(heldNames.difference(packedNames));
  const irregularEntry = entries.find((entry) => !entry.isFile());

  if (unnamedFileName !== undefined)
  {
    return `${crateText} came without the integrity of ${unnamedFileName}`;
  }

  if (missingFileName !== undefined)
  {
    return `${crateText} lacks the file ${missingFileName}`;
  }

  if (unknownFileName !== undefined)
  {
    return `${crateText} came with ${unknownFileName}, which is no file a proof takes`;
  }

  return irregularEntry === undefined ? null : `${crateText} has ${irregularEntry.name}, which is no regular file`;
};

export const TAKE_ORDERS_FILE_NAME = 'orders.json';

type TakeOrder = {
  // The SHA-256 of each unpacked file by its name.
  files: Record<string, string>;
};

// As take-crates.py reads them, with each path as the tool names it and each SHA-256 in hex.
export type TakeOrders = {
  tool: { path: ToolPath; sha256: string; };
  builtCratesFolderPath: ToolPath;
  // By the name of the crate.
  crates: Record<string, TakeOrder>;
};

// For built crates without a fault of findNamedCrateFault.
export const buildTakeOrders = (params: {
  toolPath: ToolPath;
  builtCratesFolderPath: ToolPath;
  builtCrates: BuiltCrate[];
}): TakeOrders =>
{
  const crates = params.builtCrates.map((builtCrate): [string, TakeOrder] =>
  {
    const files = Object.entries(builtCrate.files).map(([fileName, file]): [string, string] =>
    {
      return [fileName, integrityToHexDigest(file.integrity)];
    });

    return [builtCrate.name, { files: Object.fromEntries(files) }];
  });

  return {
    tool: { path: params.toolPath, sha256: integrityToHexDigest(crateTakingToolIntegrity) },
    builtCratesFolderPath: params.builtCratesFolderPath,
    crates: Object.fromEntries(crates),
  };
};

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';

import { collectEachResult } from '@rattlebell/contract/errors';
import { DEFAULT_TACTIC_PROOFS_TEXT } from '@rattlebell/proof-system/proofs-root';

import { listProofsRootPaths } from '../resolve/proofs-roots.ts';
import { createPackageFile, findLinkedSourcePath } from './package-files.ts';

// Answers the entry on the way to the root of the proofs that is a link, for which it writes nothing; null when none is.
const createDefaultTacticProofs = async (params: {
  projectFolderPath: string;
  proofsRootPath: string;
  report: ReportCommandEvent;
}): Promise<BellResult<string | null>> =>
{
  const file = await createPackageFile({
    packageFolderPath: params.projectFolderPath,
    path: params.proofsRootPath,
    content: DEFAULT_TACTIC_PROOFS_TEXT,
  });

  if (!file.success)
  {
    return file;
  }

  switch (file.value.kind)
  {
    case 'created':
      params.report({
        kind: 'notice',
        text: `Wrote ${params.proofsRootPath}, whose default tactic tries every goal.`,
      });

      return { success: true, value: null };
    case 'exists':
      params.report({
        kind: 'notice',
        text: `${params.proofsRootPath} exists, so --default-tactic leaves it as it is.`,
      });

      return { success: true, value: null };
    case 'linked':
      return { success: true, value: file.value.linkedPath };
  }
};

export type ProofsRoot = {
  // Relative to the project.
  path: string;
  // The entry on the way to it that is a link, relative to the project; null where none is. Nothing is written through a
  // link, so an option that writes the root helps only where none stands in the way.
  linkedPath: string | null;
};

// Reports a link in the way of the proofs of one crate, and writes their root where the option asks for it.
const prepareProofsRoot = async (params: {
  projectFolderPath: string;
  proofsRootPath: string;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProofsRoot>> =>
{
  const linkedPath = params.isDefaultTacticWanted
    ? await createDefaultTacticProofs(params)
    : await findLinkedSourcePath(params.projectFolderPath, params.proofsRootPath);

  if (!linkedPath.success)
  {
    return linkedPath;
  }

  if (linkedPath.value !== null)
  {
    params.report({
      kind: 'notice',
      text:
        `${linkedPath.value} is a link, and bell reads no link, so no proof it leads to counts. Put the files themselves in its place.`,
    });
  }

  return { success: true, value: { path: params.proofsRootPath, linkedPath: linkedPath.value } };
};

// Proving and checking contract strength use the same tactic in the main crate and its internal crates.
export const prepareProofsRoots = (params: {
  rootCrate: ProofCrate;
  isDefaultTacticWanted: boolean;
  report: ReportCommandEvent;
}): Promise<BellResult<ProofsRoot[]>> =>
{
  return collectEachResult(listProofsRootPaths(params.rootCrate), (proofsRootPath) =>
  {
    return prepareProofsRoot({
      projectFolderPath: params.rootCrate.folderPath,
      proofsRootPath: proofsRootPath,
      isDefaultTacticWanted: params.isDefaultTacticWanted,
      report: params.report,
    });
  });
};

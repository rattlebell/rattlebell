import { join } from 'node:path';

import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { logicFolderNames } from '@rattlebell/proof-system/source-folders';

import type { ReportCommandEvent } from '../command.ts';

import { listFolderEntries } from './file-system.ts';

// A README or notes in a logic folder are ordinary. More.ANTT and Answers.antt.txt look like proofs.
const looksLikeLogic = (name: string): boolean =>
{
  return /\.antt(?:\.|$)/iu.test(name);
};

// Only the project with its internal crates and programs. The author cannot rename the files of an installed package here.
export const reportIgnoredLogic = async (params: {
  project: ProofProject;
  report: ReportCommandEvent;
  // bell prove already explains each link on the way to a proofs/Lib.antt when it prepares the default tactic.
  reportedLinks: string[];
}): Promise<void> =>
{
  const root = getRootCrate(params.project);

  const visit = async (folder: string, isCrate: boolean): Promise<void> =>
  {
    const entries = await listFolderEntries(join(root.folderPath, folder));

    // The run itself reports any error reading the sources.
    if (!entries.success)
    {
      return;
    }

    for (const entry of entries.value.toSorted((a, b) => compareCodeUnits(a.name, b.name)))
    {
      if (isCrate && !logicFolderNames.includes(entry.name))
      {
        continue;
      }

      const path = folder === '' ? entry.name : `${folder}/${entry.name}`;

      if (entry.isSymbolicLink() && !params.reportedLinks.includes(path))
      {
        params.report({
          kind: 'notice',
          text: `Proofs skip ${
            formatAsciiJsonString(path)
          } because it is a link. Put the files themselves in its place.`,
        });
      }
      else if (entry.isDirectory() && !entry.name.startsWith('.'))
      {
        await visit(path, false);
      }
      else if (
        entry.isFile() && looksLikeLogic(entry.name)
        && (entry.name.startsWith('.') || findSourceLanguage(entry.name) !== 'antt')
      )
      {
        params.report({
          kind: 'notice',
          text: `Proofs skip ${
            formatAsciiJsonString(path)
          }. Use a name with a lowercase .antt ending and no leading dot.`,
        });
      }
    }
  };

  await visit('', true);

  for (const crate of [...root.internalCrates.found, ...params.project.programs.found])
  {
    await visit(crate.folderPath, true);
  }
};

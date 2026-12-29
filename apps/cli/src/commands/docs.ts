import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

import type { Command } from '../command.ts';
import type { ContractsOrigin } from '../resolve/loaded-contracts.ts';

import { listDocsBlocks } from '../output/docs/blocks.ts';
import { buildDocsPage } from '../resolve/docs/page.ts';

export type DocsResult = {
  origin: ContractsOrigin;
  // What the document is narrowed to; null for the whole one.
  path: string | null;
  document: ContractsDocument;
  // The absolute path of the file --format wrote; null without it.
  file: string | null;
};

export const docsCommand: Command<'docs', DocsResult> = {
  run: () =>
  {
    return Promise.reject(new Error('Nothing runs bell docs yet.'));
  },
  blocks: (result) => listDocsBlocks(buildDocsPage(result)),
};

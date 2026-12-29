import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { BuiltContractsDocument } from '@rattlebell/contract/contracts-document';

import { builtContractsDocumentSchema } from '@rattlebell/contract/contracts-document';

// What the adapter of the proof system built from packages as they were published.
const recordedDocumentsPath = join(
  import.meta.dirname,
  '../../../../packages/proof-system/src/cargo-rattle/recorded-documents',
);

export const loadRecordedContracts = async (recordingName: string): Promise<BuiltContractsDocument> =>
{
  const text = await readFile(join(recordedDocumentsPath, `${recordingName}.json`), 'utf8');

  return builtContractsDocumentSchema.parse(JSON.parse(text));
};

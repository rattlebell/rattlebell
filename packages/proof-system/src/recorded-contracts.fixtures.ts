import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { BuiltContractsDocument } from '@rattlebell/contract/contracts-document';

import { builtContractsDocumentSchema } from '@rattlebell/contract/contracts-document';

const RECORDING_EXTENSION = '.json';

const recordedDocumentsPath = join(import.meta.dirname, 'cargo-rattle', 'recorded-documents');

type RecordedContracts = {
  recordingName: string;
  contracts: BuiltContractsDocument;
};

export const buildRecordedContractsPath = (recordingName: string): string =>
{
  return join(recordedDocumentsPath, `${recordingName}${RECORDING_EXTENSION}`);
};

export const loadRecordedDocument = async (recordingName: string): Promise<BuiltContractsDocument> =>
{
  const text = await readFile(buildRecordedContractsPath(recordingName), 'utf8');

  return builtContractsDocumentSchema.parse(JSON.parse(text));
};

// Every document the adapter built from a sample or from a package as it was published.
export const loadRecordedContracts = async (): Promise<RecordedContracts[]> =>
{
  const fileNames = await readdir(recordedDocumentsPath);

  return await Promise.all(
    fileNames.toSorted().map(async (fileName) =>
    {
      const recordingName = basename(fileName, RECORDING_EXTENSION);

      return { recordingName: recordingName, contracts: await loadRecordedDocument(recordingName) };
    }),
  );
};

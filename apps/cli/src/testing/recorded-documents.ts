import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { loadRecordedContracts } from '@rattlebell/proof-system/recorded-contracts.fixtures';

const recordings = await loadRecordedContracts();

const getRecordedDocument = (recordingName: string): ContractsDocument =>
{
  const recording = recordings.find((candidate) => candidate.recordingName === recordingName);

  if (recording === undefined)
  {
    throw new Error(`The adapter recorded no document named ${recordingName}.`);
  }

  return contractsDocumentSchema.parse(recording.contracts);
};

// Documents the adapter built, as a reader takes one, so each function has its empty findings.
export const recordedDocuments = {
  // A declaration of each kind.
  shapes: getRecordedDocument('contracts-loaded'),
  base64: getRecordedDocument('contracts-of-base64'),
  checksum: getRecordedDocument('contracts-of-checksum'),
  hex: getRecordedDocument('contracts-of-hex'),
  // A program, which offers nothing.
  exampleApp: getRecordedDocument('contracts-of-example-app'),
};

import type { ContractsDocument } from '@rattlebell/contract/contracts-document';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { loadRecordedDocument } from '@rattlebell/proof-system/recorded-contracts.fixtures';

const loadServedDocument = async (recordingName: string): Promise<ContractsDocument> =>
{
  return contractsDocumentSchema.parse(await loadRecordedDocument(recordingName));
};

// Documents the adapter built, as a reader takes one, so each function has its empty findings.
export const recordedDocuments = {
  // A declaration of each kind.
  shapes: await loadServedDocument('contracts-loaded'),
  base64: await loadServedDocument('contracts-of-base64'),
  checksum: await loadServedDocument('contracts-of-checksum'),
  hex: await loadServedDocument('contracts-of-hex'),
  // A program, which offers nothing.
  exampleApp: await loadServedDocument('contracts-of-example-app'),
};

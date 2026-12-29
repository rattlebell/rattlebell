import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';

import shapesDocument from './recorded-documents/contracts-loaded.json' with { type: 'json' };
import base64Document from './recorded-documents/contracts-of-base64.json' with { type: 'json' };
import checksumDocument from './recorded-documents/contracts-of-checksum.json' with { type: 'json' };
import exampleAppDocument from './recorded-documents/contracts-of-example-app.json' with { type: 'json' };
import hexDocument from './recorded-documents/contracts-of-hex.json' with { type: 'json' };

// The documents contractsSamples records, for the specs of who reads one.
export const recordedDocuments = {
  // A declaration of each kind.
  shapes: contractsDocumentSchema.parse(shapesDocument),
  base64: contractsDocumentSchema.parse(base64Document),
  checksum: contractsDocumentSchema.parse(checksumDocument),
  hex: contractsDocumentSchema.parse(hexDocument),
  // A program, which offers nothing.
  exampleApp: contractsDocumentSchema.parse(exampleAppDocument),
};

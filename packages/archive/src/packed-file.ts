import type { BellResult } from '@rattlebell/contract/errors';
import type { SizedIntegrity } from '@rattlebell/contract/versions';

import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';

import { createArchiveDecompressor } from './decompress.ts';
import { spoolVerifiedFile } from './served-file.ts';

// Fails with the code integrity-mismatch where the file unpacks to other bytes or to more of them, and with another one
// where it cannot be read or unpacked.
export const unpackVerifiedFile = (params: {
  // Packed with zstd.
  packedFilePath: string;
  // A path where no file stands yet.
  filePath: string;
  // Of the unpacked bytes.
  expected: SizedIntegrity;
  // What an error calls the file, such as `the file core_text.rti`.
  fileText: string;
}): Promise<BellResult<null>> =>
{
  return spoolVerifiedFile({
    // An error of either stream ends the read of the unpacked one, which reports it, so the callback has none left.
    stream: pipeline(createReadStream(params.packedFilePath), createArchiveDecompressor('zstd'), () => null),
    filePath: params.filePath,
    expectedIntegrity: params.expected.integrity,
    expectedSizeBytes: params.expected.sizeBytes,
    fileText: params.fileText,
  });
};

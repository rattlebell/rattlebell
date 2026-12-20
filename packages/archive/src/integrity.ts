import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import type { Integrity } from '@rattlebell/contract/versions';
import { integritySchema } from '@rattlebell/contract/versions';

export type StreamIntegrity = {
  integrity: Integrity;
  sizeBytes: number;
};

const INTEGRITY_ALGORITHM = 'sha256';
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;

export const computeIntegrity = (bytes: Uint8Array): Integrity =>
{
  const digest = createHash(INTEGRITY_ALGORITHM).update(bytes).digest('base64');

  return integritySchema.parse(`${INTEGRITY_ALGORITHM}-${digest}`);
};

// The integrity of a SHA-256 digest as sha256sum prints it, 64 hex digits. Throws for any other text.
export const sha256HexToIntegrity = (hex: string): Integrity =>
{
  if (!SHA256_HEX_PATTERN.test(hex))
  {
    throw new Error('A SHA-256 digest is 64 hex digits.');
  }

  return integritySchema.parse(`${INTEGRITY_ALGORITHM}-${Buffer.from(hex, 'hex').toString('base64')}`);
};

// Hashes each chunk as it arrives, so a stream of any size takes the memory of one chunk. Throws for a stream that
// fails, or that yields anything but bytes.
export const computeStreamIntegrity = async (stream: Readable): Promise<StreamIntegrity> =>
{
  const hash = createHash(INTEGRITY_ALGORITHM);
  const chunks: AsyncIterable<unknown> = stream;
  let sizeBytes = 0;

  for await (const chunk of chunks)
  {
    if (!(chunk instanceof Uint8Array))
    {
      throw new Error('A stream to hash yielded a chunk that is not bytes.');
    }

    hash.update(chunk);
    sizeBytes += chunk.byteLength;
  }

  return {
    integrity: integritySchema.parse(`${INTEGRITY_ALGORITHM}-${hash.digest('base64')}`),
    sizeBytes: sizeBytes,
  };
};

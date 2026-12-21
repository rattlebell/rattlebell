import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import type { Integrity } from '@rattlebell/contract/versions';
import { integritySchema } from '@rattlebell/contract/versions';

export type StreamIntegrity = {
  integrity: Integrity;
  sizeBytes: number;
};

// Hashes a stream chunk by chunk, so a stream of any size takes the memory of one chunk.
export type StreamIntegrityHasher = {
  // Answers the bytes hashed so far, this chunk included.
  update: (chunk: Uint8Array) => number;
  finish: () => StreamIntegrity;
};

const INTEGRITY_ALGORITHM = 'sha256';
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;

const base64DigestToIntegrity = (base64Digest: string): Integrity =>
{
  return integritySchema.parse(`${INTEGRITY_ALGORITHM}-${base64Digest}`);
};

export const buildStreamIntegrityHasher = (): StreamIntegrityHasher =>
{
  const hash = createHash(INTEGRITY_ALGORITHM);
  let sizeBytes = 0;

  return {
    update: (chunk: Uint8Array): number =>
    {
      hash.update(chunk);
      sizeBytes += chunk.byteLength;

      return sizeBytes;
    },
    finish: (): StreamIntegrity =>
    {
      return { integrity: base64DigestToIntegrity(hash.digest('base64')), sizeBytes: sizeBytes };
    },
  };
};

export const computeIntegrity = (bytes: Uint8Array): Integrity =>
{
  const hasher = buildStreamIntegrityHasher();
  hasher.update(bytes);

  return hasher.finish().integrity;
};

// The integrity of a SHA-256 digest as sha256sum prints it, 64 hex digits. Throws for any other text.
export const sha256HexToIntegrity = (hex: string): Integrity =>
{
  if (!SHA256_HEX_PATTERN.test(hex))
  {
    throw new Error('A SHA-256 digest is 64 hex digits.');
  }

  return base64DigestToIntegrity(Buffer.from(hex, 'hex').toString('base64'));
};

// Throws for a stream that fails, or that yields anything but bytes.
export const computeStreamIntegrity = async (stream: Readable): Promise<StreamIntegrity> =>
{
  const hasher = buildStreamIntegrityHasher();
  const chunks: AsyncIterable<unknown> = stream;

  for await (const chunk of chunks)
  {
    if (!(chunk instanceof Uint8Array))
    {
      throw new Error('A stream to hash yielded a chunk that is not bytes.');
    }

    hasher.update(chunk);
  }

  return hasher.finish();
};

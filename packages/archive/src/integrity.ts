import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { Integrity, SizedIntegrity } from '@rattlebell/contract/versions';
import { integritySchema, sha256HexDigestExpression } from '@rattlebell/contract/versions';

// Hashes a stream chunk by chunk, so a stream of any size takes the memory of one chunk.
export type StreamIntegrityHasher = {
  // Answers the bytes hashed so far, this chunk included.
  update: (chunk: Uint8Array) => number;
  finish: () => SizedIntegrity;
};

const INTEGRITY_ALGORITHM = 'sha256';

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
    finish: (): SizedIntegrity =>
    {
      return { integrity: base64DigestToIntegrity(hash.digest('base64')), sizeBytes: sizeBytes };
    },
  };
};

export const computeSizedIntegrity = (bytes: Uint8Array): SizedIntegrity =>
{
  const hasher = buildStreamIntegrityHasher();
  hasher.update(bytes);

  return hasher.finish();
};

export const computeIntegrity = (bytes: Uint8Array): Integrity =>
{
  return computeSizedIntegrity(bytes).integrity;
};

type JsonValue = string | number | boolean | null | JsonValue[] | { [name: string]: JsonValue; };

// Two values share no text as long as each number is finite. The order of the fields counts.
export const computeJsonIntegrity = (value: JsonValue): Integrity =>
{
  return computeIntegrity(new TextEncoder().encode(JSON.stringify(value)));
};

// The integrity of a SHA-256 digest as sha256sum prints it, 64 hex digits. Throws for any other text.
export const sha256HexToIntegrity = (hex: string): Integrity =>
{
  if (!sha256HexDigestExpression.test(hex))
  {
    throw new Error('A SHA-256 digest is 64 hex digits.');
  }

  return base64DigestToIntegrity(Buffer.from(hex, 'hex').toString('base64'));
};

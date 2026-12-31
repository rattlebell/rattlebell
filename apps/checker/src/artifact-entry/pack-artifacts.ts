import type { StreamIntegrityHasher } from '@rattlebell/archive/integrity';
import type { Artifact, ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';
import type { FileHandle } from 'node:fs/promises';

import type { ProverFileFault } from '../prover-file.ts';

import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { constants, createZstdCompress } from 'node:zlib';

import { buildStreamIntegrityHasher } from '@rattlebell/archive/integrity';
import { artifactKinds, buildArtifactFileName, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { ARTIFACT_ENTRY_PACKED_MAX_BYTES, ARTIFACT_ENTRY_PLAIN_MAX_BYTES } from '@rattlebell/contract/limits';
import { getBuiltCrateFolderPath } from '@rattlebell/proof-system/cargo-rattle';

import { formatErrorCause } from '../error-cause.ts';
import { readProverFile } from '../prover-file.ts';

export type PackedArtifact = {
  artifact: Artifact;
  // Of its packed bytes.
  filePath: string;
};

type PackedFile = Pick<Artifact, 'plain' | 'packed'>;

const ZSTD_LEVEL = 9;

// The proof tool builds rtb again from the source.
const packedArtifactKinds = artifactKinds.filter((kind) => kind !== 'rtb');

// Thrown through the streams of one file, which end with it.
class TooManyBytesError extends Error
{}

const hashChunks = (hasher: StreamIntegrityHasher, maxBytes: number, message: string) =>
{
  return async function*(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array>
  {
    for await (const chunk of chunks)
    {
      if (hasher.update(chunk) > maxBytes)
      {
        throw new TooManyBytesError(message);
      }

      yield chunk;
    }
  };
};

// Packs an open file into a new one, and never holds it whole in memory. Its bounds hold while the bytes stream, so a
// file cannot fill the disk.
export const packOpenFile = async (params: {
  file: FileHandle;
  sizeBytes: number;
  packedFilePath: string;
  packedMaxBytes: number;
  signal: AbortSignal;
}): Promise<Result<PackedFile, string>> =>
{
  const plainHasher = buildStreamIntegrityHasher();
  const packedHasher = buildStreamIntegrityHasher();
  const otherSizeText = `its bytes are not the ${params.sizeBytes} of its size`;

  try
  {
    await pipeline(
      params.file.createReadStream({ autoClose: false }),
      hashChunks(plainHasher, params.sizeBytes, otherSizeText),
      createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } }),
      hashChunks(packedHasher, params.packedMaxBytes, `its packed bytes are more than ${params.packedMaxBytes}`),
      createWriteStream(params.packedFilePath, { flags: 'wx' }),
      { signal: params.signal },
    );
  }
  catch (e)
  {
    if (params.signal.aborted)
    {
      return { success: false, error: 'its packing was aborted' };
    }

    return {
      success: false,
      error: e instanceof TooManyBytesError ? e.message : `it could not be packed: ${formatErrorCause(e)}`,
    };
  }

  const plain = plainHasher.finish();

  return plain.sizeBytes === params.sizeBytes
    ? { success: true, value: { plain: plain, packed: packedHasher.finish() } }
    : { success: false, error: otherSizeText };
};

const formatFileFault = (fault: ProverFileFault): string =>
{
  return fault.kind === 'missing' ? 'it is missing' : fault.reason;
};

const sumSizeBytes = (files: SizedIntegrity[]): number =>
{
  return files.reduce((sum, file) => sum + file.sizeBytes, 0);
};

type ArtifactPlace = {
  crateName: CrateName;
  kind: ArtifactKind;
};

// Packs the files the proof built for the crates of a plan, one after the other, into a folder no other user can enter.
// Answers them, or why one of them cannot be saved.
export const packArtifacts = async (params: {
  plan: ArtifactEntryPlan;
  proofFolderPath: string;
  ownerUid: number;
  packedFolderPath: string;
  signal: AbortSignal;
}): Promise<Result<PackedArtifact[], string>> =>
{
  const packedArtifacts: PackedArtifact[] = [];
  const places = params.plan.inputs.crates.flatMap((crate) =>
  {
    return packedArtifactKinds.map((kind): ArtifactPlace => ({ crateName: crate.name, kind: kind }));
  });

  for (const { crateName, kind } of places)
  {
    const fileName = buildArtifactFileName(crateName, kind);
    const packedFilePath = join(params.packedFolderPath, `${fileName}.zst`);
    const plainBytes = sumSizeBytes(packedArtifacts.map((entry) => entry.artifact.plain));
    const packedBytes = sumSizeBytes(packedArtifacts.map((entry) => entry.artifact.packed));

    const packed = await readProverFile({
      filePath: join(getBuiltCrateFolderPath(params.proofFolderPath, crateName), fileName),
      ownerUid: params.ownerUid,
      maxBytes: ARTIFACT_ENTRY_PLAIN_MAX_BYTES - plainBytes,
      read: (file, sizeBytes) =>
      {
        return packOpenFile({
          file: file,
          sizeBytes: sizeBytes,
          packedFilePath: packedFilePath,
          packedMaxBytes: ARTIFACT_ENTRY_PACKED_MAX_BYTES - packedBytes,
          signal: params.signal,
        });
      },
    });

    if (packed.success)
    {
      packedArtifacts.push({
        artifact: { crateName: crateName, kind: kind, ...packed.value },
        filePath: packedFilePath,
      });
    }
    else if (packed.error.kind !== 'missing' || requiredArtifactKinds.proof.includes(kind))
    {
      return { success: false, error: `${fileName}: ${formatFileFault(packed.error)}` };
    }
  }

  return { success: true, value: packedArtifacts };
};

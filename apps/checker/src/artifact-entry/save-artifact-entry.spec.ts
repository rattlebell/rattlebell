import { execFile } from 'node:child_process';
import { mkdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { parseArtifactEntry } from '@rattlebell/contract/artifact-entry';
import { specInternalCrateName, specMainCrateName } from '@rattlebell/contract/artifact-entry.fixtures';
import { ARTIFACT_ENTRY_PLAIN_MAX_BYTES } from '@rattlebell/contract/limits';
import { getBuiltCrateFolderPath } from '@rattlebell/proof-system/cargo-rattle';
import { describe, expect, it } from 'vitest';

import { ownUid } from '../proved-program.fixtures.ts';
import {
  buildSpecArtifactBytes,
  getSpecArtifactPath,
  saveSpecEntry,
  specPlan,
} from './save-artifact-entry.fixtures.ts';

const runCommand = promisify(execFile);

const DOCUMENT_PATH = 'artifacts/entry.json';

const savedPaths = [
  'artifacts/acme__http.rti.zst',
  'artifacts/acme__http.rtc.zst',
  'artifacts/acme__http.contracts.zst',
  'artifacts/acme__http.contracts.below.zst',
  'artifacts/acme__http.contracts.layouts.zst',
  'artifacts/acme__http.contracts.records.zst',
  'artifacts/acme__http.typing.zst',
  'artifacts/acme__http___codec.rti.zst',
  'artifacts/acme__http___codec.rtc.zst',
  'artifacts/acme__http___codec.contracts.zst',
  'artifacts/acme__http___codec.contracts.below.zst',
  'artifacts/acme__http___codec.contracts.layouts.zst',
  'artifacts/acme__http___codec.contracts.records.zst',
  'artifacts/acme__http___codec.typing.zst',
  DOCUMENT_PATH,
];

const getMainPath = (proofFolderPath: string): string =>
{
  return getSpecArtifactPath(proofFolderPath, specMainCrateName, 'rti');
};

// Puts a link in the place of the folder of the main crate, to where its files went.
const linkMainCrateFolder = async (proofFolderPath: string): Promise<void> =>
{
  const crateFolderPath = getBuiltCrateFolderPath(proofFolderPath, specMainCrateName);

  await rename(crateFolderPath, join(proofFolderPath, 'elsewhere'));
  await symlink(join(proofFolderPath, 'elsewhere'), crateFolderPath);
};

describe('saveArtifactEntry', () =>
{
  it('saves the files of the main crate and of the internal one, the document last', async () =>
  {
    expect((await saveSpecEntry({})).askedPaths).toEqual(savedPaths);
  });

  it('answers the integrity and the size of the document it saved', async () =>
  {
    const { saved, objects } = await saveSpecEntry({});
    const document = objects.find((object) => object.path === DOCUMENT_PATH);

    expect(document?.contentType).toBe('application/json');
    expect(saved).toEqual({
      success: true,
      value: {
        integrity: computeIntegrity(document?.bytes ?? Buffer.alloc(0)),
        sizeBytes: document?.bytes.byteLength,
      },
    });
  });

  it('saves a document with the inputs and the key of the plan', async () =>
  {
    const { objects } = await saveSpecEntry({});
    const entry = parseArtifactEntry(objects.at(-1)?.bytes.toString('utf8') ?? '');

    expect(entry).toMatchObject({ success: true, value: { key: specPlan.key, inputs: specPlan.inputs } });
  });

  it('saves files that unpack to the bytes of the proof, with the hashes and the sizes of the entry', async () =>
  {
    const { objects } = await saveSpecEntry({});
    const entry = parseArtifactEntry(objects.at(-1)?.bytes.toString('utf8') ?? '');
    const files = objects.slice(0, -1);

    expect(entry.success && entry.value.artifacts).toEqual(files.map((file) =>
    {
      const plainBytes = zstdDecompressSync(file.bytes);
      const crateName = file.path.includes('___codec') ? specInternalCrateName : specMainCrateName;
      const kind = file.path.slice(`artifacts/${crateName}.`.length, -'.zst'.length);

      return {
        crateName: crateName,
        kind: kind,
        plain: { integrity: computeIntegrity(plainBytes), sizeBytes: plainBytes.byteLength },
        packed: { integrity: computeIntegrity(file.bytes), sizeBytes: file.bytes.byteLength },
      };
    }));
    expect(entry.success && entry.value.artifacts.map((artifact) => artifact.plain.integrity)).toEqual(
      entry.success && entry.value.artifacts.map((artifact) =>
      {
        return computeIntegrity(buildSpecArtifactBytes(artifact.crateName, artifact.kind));
      }),
    );
  });

  it('hands the storage each file with the hash and the size of its packed bytes', async () =>
  {
    const { objects } = await saveSpecEntry({});

    for (const file of objects.slice(0, -1))
    {
      expect(file.contentType).toBe('application/zstd');
      expect(file.body).toMatchObject({
        kind: 'file',
        integrity: computeIntegrity(file.bytes),
        sizeBytes: file.bytes.byteLength,
      });
    }
  });

  it('saves no folder and no file of another name that stands beside the files', async () =>
  {
    const { askedPaths } = await saveSpecEntry({
      leave: async (proofFolderPath) =>
      {
        const crateFolderPath = getBuiltCrateFolderPath(proofFolderPath, specMainCrateName);

        await mkdir(join(crateFolderPath, 'acme__http.cache'));
        await writeFile(join(crateFolderPath, 'acme__http.cache', 'acme__http.rti'), 'cached');
        await writeFile(join(crateFolderPath, 'acme__http.other'), 'other');
      },
    });

    expect(askedPaths).toEqual(savedPaths);
  });

  it('saves an empty file', async () =>
  {
    const { saved, objects } = await saveSpecEntry({
      leave: (proofFolderPath) => writeFile(getMainPath(proofFolderPath), ''),
    });

    expect(saved.success).toBe(true);
    expect(zstdDecompressSync(objects[0]?.bytes ?? Buffer.alloc(0)).byteLength).toBe(0);
  });

  it('saves an entry without the records of the contracts where they are missing', async () =>
  {
    const { saved, askedPaths } = await saveSpecEntry({
      leave: (proofFolderPath) => rm(getSpecArtifactPath(proofFolderPath, specMainCrateName, 'contracts.records')),
    });

    expect(saved.success).toBe(true);
    expect(askedPaths).toEqual(savedPaths.filter((path) => path !== 'artifacts/acme__http.contracts.records.zst'));
  });

  it('takes files of the checker user behind a link in the place of the folder of a crate', async () =>
  {
    const { saved, askedPaths } = await saveSpecEntry({ leave: linkMainCrateFolder });

    expect(saved.success).toBe(true);
    expect(askedPaths).toEqual(savedPaths);
  });

  it.each<{
    title: string;
    leave: (proofFolderPath: string) => Promise<unknown>;
    ownerUid?: number;
    reason: string;
  }>([
    {
      title: 'a link in the place of a file',
      leave: async (proofFolderPath) =>
      {
        await rename(getMainPath(proofFolderPath), join(proofFolderPath, 'elsewhere'));
        await symlink(join(proofFolderPath, 'elsewhere'), getMainPath(proofFolderPath));
      },
      reason: 'acme__http.rti: its file could not be read: ELOOP',
    },
    {
      title: 'a file of another user',
      leave: () => Promise.resolve(),
      ownerUid: ownUid + 1,
      reason: 'acme__http.rti: its file belongs to another user',
    },
    {
      title: 'a file of another user behind a link in the place of the folder of a crate',
      leave: linkMainCrateFolder,
      ownerUid: ownUid + 1,
      reason: 'acme__http.rti: its file belongs to another user',
    },
    {
      title: 'a pipe',
      leave: async (proofFolderPath) =>
      {
        await rm(getMainPath(proofFolderPath));
        await runCommand('mkfifo', [getMainPath(proofFolderPath)]);
      },
      reason: 'acme__http.rti: it is no regular file',
    },
    {
      title: 'a folder',
      leave: async (proofFolderPath) =>
      {
        await rm(getMainPath(proofFolderPath));
        await mkdir(getMainPath(proofFolderPath));
      },
      reason: 'acme__http.rti: it is no regular file',
    },
    {
      title: 'a file above the bound of an entry',
      leave: (proofFolderPath) => truncate(getMainPath(proofFolderPath), ARTIFACT_ENTRY_PLAIN_MAX_BYTES + 1),
      reason: 'acme__http.rti: its file has 17179869185 bytes, more than 17179869184',
    },
    {
      title: 'a file above what the files before it left of the bound',
      leave: async (proofFolderPath) =>
      {
        await writeFile(getMainPath(proofFolderPath), 'four');
        await truncate(
          getSpecArtifactPath(proofFolderPath, specMainCrateName, 'rtc'),
          ARTIFACT_ENTRY_PLAIN_MAX_BYTES - 3,
        );
      },
      reason: 'acme__http.rtc: its file has 17179869181 bytes, more than 17179869180',
    },
    {
      title: 'a missing file the entry has to hold',
      leave: (proofFolderPath) => rm(getSpecArtifactPath(proofFolderPath, specInternalCrateName, 'typing')),
      reason: 'acme__http___codec.typing: it is missing',
    },
    {
      title: 'a link in the place of a file that may be missing',
      leave: async (proofFolderPath) =>
      {
        const filePath = getSpecArtifactPath(proofFolderPath, specMainCrateName, 'contracts.records');

        await rm(filePath);
        await symlink(join(proofFolderPath, 'nowhere'), filePath);
      },
      reason: 'acme__http.contracts.records: its file could not be read: ELOOP',
    },
  ])('saves nothing for $title', async (testCase) =>
  {
    const end = await saveSpecEntry({
      leave: testCase.leave,
      ...(testCase.ownerUid === undefined ? {} : { ownerUid: testCase.ownerUid }),
    });

    expect(end).toEqual({
      saved: { success: false, error: testCase.reason },
      askedPaths: [],
      objects: [],
      leftFileNames: [],
    });
  });

  it.each(savedPaths.map((path, index) => ({ path: path, index: index })))(
    'ends without an entry and without a later save where $path is not saved',
    async ({ path, index }) =>
    {
      const end = await saveSpecEntry({
        refuseSave: (askedPath) => askedPath === path ? 'AccessDenied' : null,
      });
      const subject = path === DOCUMENT_PATH
        ? 'the document of the entry'
        : path.slice('artifacts/'.length, -'.zst'.length);

      expect(end.saved).toEqual({ success: false, error: `${subject} could not be saved: AccessDenied` });
      expect(end.askedPaths).toEqual(savedPaths.slice(0, index + 1));
      expect(end.leftFileNames).toEqual([]);
    },
  );

  it('answers why there is no entry where the storage throws', async () =>
  {
    const { saved } = await saveSpecEntry({
      refuseSave: () =>
      {
        throw new TypeError('a text that may quote a value');
      },
    });

    expect(saved).toEqual({ success: false, error: 'the entry could not be made: TypeError' });
  });

  it('ends without an entry at an abort between two saves', async () =>
  {
    const controller = new AbortController();
    const end = await saveSpecEntry({
      refuseSave: (path) =>
      {
        if (path === savedPaths[1])
        {
          controller.abort();
        }

        return null;
      },
      signal: controller.signal,
    });

    expect(end.saved).toEqual({
      success: false,
      error: 'acme__http.contracts could not be saved: AbortError',
    });
    expect(end.askedPaths).toEqual(savedPaths.slice(0, 3));
  });

  it('leaves nothing of the packed files on the disk', async () =>
  {
    const { saved, leftFileNames } = await saveSpecEntry({});

    expect(saved.success).toBe(true);
    expect(leftFileNames).toEqual([]);
  });
});

import type { ArtifactKind } from '@rattlebell/contract/artifact-entry';

import { mkdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { parseArtifactEntry } from '@rattlebell/contract/artifact-entry';
import { specInternalCrateName, specMainCrateName } from '@rattlebell/contract/artifact-entry.fixtures';
import { ARTIFACT_ENTRY_PLAIN_MAX_BYTES } from '@rattlebell/contract/limits';
import { getMadeCratesFolderPath } from '@rattlebell/proof-system/cargo-rattle';
import { describe, expect, it } from 'vitest';

import { buildSpecArtifactText, getSpecArtifactPath } from '../proof-folder.fixtures.ts';
import { ownUid } from '../proved-program.fixtures.ts';
import { saveSpecEntry, specPlan } from './save-artifact-entry.fixtures.ts';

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

const getMainPath = (proofFolderPath: string, kind: ArtifactKind): string =>
{
  return getSpecArtifactPath({ proofFolderPath: proofFolderPath, crateName: specMainCrateName, kind: kind });
};

// Puts a link in the place of the folder of the main crate, to where its files went.
const linkMainCrateFolder = async (proofFolderPath: string): Promise<void> =>
{
  const crateFolderPath = join(getMadeCratesFolderPath(proofFolderPath), specMainCrateName);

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
        return computeIntegrity(Buffer.from(buildSpecArtifactText(artifact.crateName, artifact.kind)));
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
        const crateFolderPath = join(getMadeCratesFolderPath(proofFolderPath), specMainCrateName);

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
      leave: (proofFolderPath) => writeFile(getMainPath(proofFolderPath, 'rti'), ''),
    });

    expect(saved.success).toBe(true);
    expect(zstdDecompressSync(objects[0]?.bytes ?? Buffer.alloc(0)).byteLength).toBe(0);
  });

  it('saves an entry without the records of the contracts where they are missing', async () =>
  {
    const { saved, askedPaths } = await saveSpecEntry({
      leave: (proofFolderPath) => rm(getMainPath(proofFolderPath, 'contracts.records')),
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
      title: 'a file of another user behind a link in the place of the folder of a crate',
      leave: linkMainCrateFolder,
      ownerUid: ownUid + 1,
      reason: 'acme__http.rti: its file belongs to another user',
    },
    {
      title: 'a file above what the files before it left of the bound',
      leave: async (proofFolderPath) =>
      {
        await writeFile(getMainPath(proofFolderPath, 'rti'), 'four');
        await truncate(getMainPath(proofFolderPath, 'rtc'), ARTIFACT_ENTRY_PLAIN_MAX_BYTES - 3);
      },
      reason: 'acme__http.rtc: its file has 17179869181 bytes, not 0 to 17179869180',
    },
    {
      title: 'a missing file the entry has to hold',
      leave: (proofFolderPath) =>
      {
        return rm(getSpecArtifactPath({
          proofFolderPath: proofFolderPath,
          crateName: specInternalCrateName,
          kind: 'typing',
        }));
      },
      reason: 'acme__http___codec.typing: its file could not be read: ENOENT',
    },
    {
      title: 'a link in the place of a file that may be missing',
      leave: async (proofFolderPath) =>
      {
        const filePath = getMainPath(proofFolderPath, 'contracts.records');

        await rm(filePath);
        await symlink(join(proofFolderPath, 'nowhere'), filePath);
      },
      reason: 'acme__http.contracts.records: its file could not be read: ELOOP',
    },
  ])('saves nothing for $title', async (testCase) =>
  {
    const end = await saveSpecEntry({
      leave: testCase.leave,
      ownerUid: testCase.ownerUid ?? ownUid,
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

  it('ends without an entry, and says that the time ran out, at an abort between two saves', async () =>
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
      error: 'the time of the entry ran out: acme__http.contracts could not be saved: AbortError',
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

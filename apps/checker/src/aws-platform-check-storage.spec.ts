import type { CheckObject, PlatformCheckStorage } from './platform-check-storage.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildPlatformCheckObjectKey, platformCheckResultFolderSchema } from '@rattlebell/contract/checks';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAwsPlatformCheckStorage, parsePlatformCheckCallerId } from './aws-platform-check-storage.ts';

const CALLER_ID = 'AROAEXAMPLEROLEID:4f1c2b7e';

const callerIdentityText = `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
  <GetCallerIdentityResult><UserId>${CALLER_ID}</UserId></GetCallerIdentityResult>
</GetCallerIdentityResponse>`;

const packedText = 'the bytes of a packed artifact';

type SpecSave = {
  path: string;
  lengthHeader: string | undefined;
  checksumHeader: string | string[] | undefined;
  text: string;
};

// The storage against a server of this machine that stands for STS and for the bucket, and what the bucket was sent.
const createSpecStorage = async (saveStatus = 200): Promise<{ storage: PlatformCheckStorage; saves: SpecSave[]; }> =>
{
  const saves: SpecSave[] = [];
  const url = await startLoopbackServer((request, response) =>
  {
    const chunks: Buffer[] = [];

    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () =>
    {
      if (request.method === 'POST')
      {
        response.writeHead(200, { 'content-type': 'text/xml' });
        response.end(callerIdentityText);

        return;
      }

      saves.push({
        path: decodeURIComponent(new URL(request.url ?? '', url).pathname),
        lengthHeader: request.headers['content-length'],
        checksumHeader: request.headers['x-amz-checksum-sha256'],
        text: Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(saveStatus);
      response.end();
    });
  });

  vi.stubEnv('AWS_ENDPOINT_URL', url);
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'made-up-key-id');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'made-up-key');

  const storage = await createAwsPlatformCheckStorage({
    region: 'eu-central-1',
    registryBucketName: 'registry-objects',
    resultsBucketName: 'platform-check-results',
    resultFolder: platformCheckResultFolderSchema.parse('runs/2026-12-21'),
  });

  if (!storage.success)
  {
    throw new Error(`The storage of the spec is not available: ${storage.error.kind}.`);
  }

  return { storage: storage.value, saves: saves };
};

const buildFileObject = (filePath: string): CheckObject =>
{
  return {
    buildKey: (task) => buildPlatformCheckObjectKey(task, 'artifacts/acme__http.rti.zst'),
    body: {
      kind: 'file',
      filePath: filePath,
      integrity: computeIntegrity(Buffer.from(packedText)),
      sizeBytes: packedText.length,
    },
    contentType: 'application/zstd',
  };
};

const createPackedFile = async (): Promise<string> =>
{
  const filePath = join(await createTemporaryFolder(), 'packed');

  await writeFile(filePath, packedText);

  return filePath;
};

afterEach(() =>
{
  vi.unstubAllEnvs();
});

describe('parsePlatformCheckCallerId', () =>
{
  it('parses the UserId of the role session of a task', () =>
  {
    expect(parsePlatformCheckCallerId('AROAEXAMPLEROLEID:4f1c2b7e9a0d4e5f8a6b3c2d1e0f9a8b')).toBe(
      'AROAEXAMPLEROLEID:4f1c2b7e9a0d4e5f8a6b3c2d1e0f9a8b',
    );
  });

  it.each([
    { title: 'a missing UserId', userId: undefined },
    { title: 'an empty UserId', userId: '' },
    { title: 'a UserId with a slash', userId: 'AROAEXAMPLEROLEID:task/1' },
    { title: 'a UserId with a space', userId: 'AROAEXAMPLEROLEID: task' },
  ])('answers null for $title', (testCase) =>
  {
    expect(parsePlatformCheckCallerId(testCase.userId)).toBeNull();
  });
});

describe('saveObject', () =>
{
  it('sends a file with its length and its hash, below the folder of the task', async () =>
  {
    const { storage, saves } = await createSpecStorage();
    const saved = await storage.saveObject(buildFileObject(await createPackedFile()), null);

    expect(saved).toEqual({ success: true, value: null });
    expect(saves).toEqual([{
      path: `/platform-check-results/runs/2026-12-21/${CALLER_ID}/artifacts/acme__http.rti.zst`,
      lengthHeader: String(packedText.length),
      checksumHeader: computeIntegrity(Buffer.from(packedText)).slice('sha256-'.length),
      text: packedText,
    }]);
  });

  it('answers why a file it cannot read is not saved, and waits for no missing byte', async () =>
  {
    const { storage, saves } = await createSpecStorage();
    const saved = await storage.saveObject(buildFileObject(join(await createTemporaryFolder(), 'none')), null);

    expect(saved).toEqual({ success: false, error: 'its file could not be read: ENOENT' });
    expect(saves).toEqual([]);
  });

  it('answers the refusal of the bucket', async () =>
  {
    const { storage } = await createSpecStorage(403);
    const saved = await storage.saveObject(buildFileObject(await createPackedFile()), null);

    expect(saved.success).toBe(false);
  });

  it('ends a save its signal aborts', async () =>
  {
    const { storage } = await createSpecStorage();
    const saved = await storage.saveObject(buildFileObject(await createPackedFile()), AbortSignal.abort());

    expect(saved).toEqual({ success: false, error: 'AbortError' });
  });
});

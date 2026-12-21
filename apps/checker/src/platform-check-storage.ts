import type {
  PlatformCheckCallerId,
  PlatformCheckResultDocument,
  PlatformCheckResultFolder,
} from '@rattlebell/contract/platform-checks';

import { Readable } from 'node:stream';

import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { buildPlatformCheckResultKey, platformCheckCallerIdSchema } from '@rattlebell/contract/platform-checks';

import { formatErrorCause } from './error-cause.ts';

type RegistryObjectLoadFound = {
  kind: 'found';
  body: Readable;
  // null when the store named no length.
  contentLength: number | null;
};

type RegistryObjectLoadNotFound = {
  kind: 'not-found';
};

type RegistryObjectLoadFailed = {
  kind: 'failed';
  reason: string;
};

export type RegistryObjectLoad = RegistryObjectLoadFound | RegistryObjectLoadNotFound | RegistryObjectLoadFailed;

type PlatformCheckResultSaveSaved = {
  kind: 'saved';
};

type PlatformCheckResultSaveFailed = {
  kind: 'failed';
  reason: string;
};

export type PlatformCheckResultSave = PlatformCheckResultSaveSaved | PlatformCheckResultSaveFailed;

// The objects the run reads from the registry bucket, by the keys of registry-layout.ts, and the one it writes.
export type PlatformCheckStorage = {
  loadRegistryObject: (key: string) => Promise<RegistryObjectLoad>;
  saveResultDocument: (document: PlatformCheckResultDocument) => Promise<PlatformCheckResultSave>;
};

type AwsPlatformCheckStorageCreationCreated = {
  kind: 'created';
  storage: PlatformCheckStorage;
};

type AwsPlatformCheckStorageCreationCallerUnknown = {
  kind: 'caller-unknown';
  reason: string;
};

type AwsPlatformCheckStorageCreationCallerIdInvalid = {
  kind: 'caller-id-invalid';
};

export type AwsPlatformCheckStorageFailure =
  | AwsPlatformCheckStorageCreationCallerUnknown
  | AwsPlatformCheckStorageCreationCallerIdInvalid;

export type AwsPlatformCheckStorageCreation = AwsPlatformCheckStorageCreationCreated | AwsPlatformCheckStorageFailure;

// null for a UserId that is missing or no caller id of the contract.
export const parsePlatformCheckCallerId = (userId: string | undefined): PlatformCheckCallerId | null =>
{
  const callerId = platformCheckCallerIdSchema.safeParse(userId);

  return callerId.success ? callerId.data : null;
};

type CallerIdLoad = { kind: 'loaded'; callerId: PlatformCheckCallerId; } | AwsPlatformCheckStorageFailure;

const loadCallerId = async (region: string): Promise<CallerIdLoad> =>
{
  const sts = new STSClient({ region: region });

  try
  {
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    const callerId = parsePlatformCheckCallerId(identity.UserId);

    if (callerId === null)
    {
      return { kind: 'caller-id-invalid' };
    }

    return { kind: 'loaded', callerId: callerId };
  }
  catch (e)
  {
    return { kind: 'caller-unknown', reason: formatErrorCause(e) };
  }
  finally
  {
    sts.destroy();
  }
};

const loadS3Object = async (params: {
  s3: S3Client;
  bucketName: string;
  key: string;
}): Promise<RegistryObjectLoad> =>
{
  try
  {
    const object = await params.s3.send(new GetObjectCommand({ Bucket: params.bucketName, Key: params.key }));

    if (!(object.Body instanceof Readable))
    {
      return { kind: 'failed', reason: 'the body of the object is no stream of node' };
    }

    return { kind: 'found', body: object.Body, contentLength: object.ContentLength ?? null };
  }
  catch (e)
  {
    if (e instanceof NoSuchKey)
    {
      return { kind: 'not-found' };
    }

    return { kind: 'failed', reason: formatErrorCause(e) };
  }
};

const saveS3ResultDocument = async (params: {
  s3: S3Client;
  bucketName: string;
  key: string;
  document: PlatformCheckResultDocument;
}): Promise<PlatformCheckResultSave> =>
{
  try
  {
    await params.s3.send(
      new PutObjectCommand({
        Bucket: params.bucketName,
        Key: params.key,
        Body: JSON.stringify(params.document),
        ContentType: 'application/json',
      }),
    );

    return { kind: 'saved' };
  }
  catch (e)
  {
    return { kind: 'failed', reason: formatErrorCause(e) };
  }
};

// Asks STS once for the caller id that names the folder of the result; the clients take their credentials from the
// default chain of the SDK.
export const createAwsPlatformCheckStorage = async (params: {
  region: string;
  registryBucketName: string;
  resultsBucketName: string;
  resultFolder: PlatformCheckResultFolder;
}): Promise<AwsPlatformCheckStorageCreation> =>
{
  const callerId = await loadCallerId(params.region);

  if (callerId.kind !== 'loaded')
  {
    return callerId;
  }

  const s3 = new S3Client({ region: params.region });
  const resultKey = buildPlatformCheckResultKey({ resultFolder: params.resultFolder, callerId: callerId.callerId });

  return {
    kind: 'created',
    storage: {
      loadRegistryObject: (key) =>
      {
        return loadS3Object({ s3: s3, bucketName: params.registryBucketName, key: key });
      },
      saveResultDocument: (document) =>
      {
        return saveS3ResultDocument({
          s3: s3,
          bucketName: params.resultsBucketName,
          key: resultKey,
          document: document,
        });
      },
    },
  };
};

import type {
  CheckResultDocument,
  PlatformCheckCallerId,
  PlatformCheckResultFolder,
} from '@rattlebell/contract/checks';

import { addAbortSignal, Readable } from 'node:stream';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { buildPlatformCheckResultKey, platformCheckCallerIdSchema } from '@rattlebell/contract/checks';

import type { CheckResultSave, PlatformCheckStorage, RegistryObjectLoad } from './platform-check-storage.ts';

import { formatErrorCause } from './error-cause.ts';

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

type CallerIdLoadLoaded = {
  kind: 'loaded';
  callerId: PlatformCheckCallerId;
};

type CallerIdLoad = CallerIdLoadLoaded | AwsPlatformCheckStorageFailure;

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
  signal: AbortSignal;
}): Promise<RegistryObjectLoad> =>
{
  try
  {
    const object = await params.s3.send(
      new GetObjectCommand({ Bucket: params.bucketName, Key: params.key }),
      { abortSignal: params.signal },
    );

    if (!(object.Body instanceof Readable))
    {
      return { kind: 'failed', reason: 'the body of the object is no stream of node' };
    }

    return { kind: 'found', body: addAbortSignal(params.signal, object.Body) };
  }
  catch (e)
  {
    return { kind: 'failed', reason: formatErrorCause(e) };
  }
};

const saveS3ResultDocument = async (params: {
  s3: S3Client;
  bucketName: string;
  key: string;
  document: CheckResultDocument;
}): Promise<CheckResultSave> =>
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
      loadRegistryObject: (key, signal) =>
      {
        return loadS3Object({ s3: s3, bucketName: params.registryBucketName, key: key, signal: signal });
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

import type {
  CheckResultDocument,
  PlatformCheckCallerId,
  PlatformCheckResultFolder,
} from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import { addAbortSignal, Readable } from 'node:stream';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { buildPlatformCheckResultKey, platformCheckCallerIdSchema } from '@rattlebell/contract/checks';

import type { CheckResultSave, PlatformCheckStorage, RegistryObjectLoad } from './platform-check-storage.ts';

import { formatErrorCause } from './error-cause.ts';

type AwsPlatformCheckStorageFailureCallerUnknown = {
  kind: 'caller-unknown';
  reason: string;
};

type AwsPlatformCheckStorageFailureCallerIdInvalid = {
  kind: 'caller-id-invalid';
};

export type AwsPlatformCheckStorageFailure =
  | AwsPlatformCheckStorageFailureCallerUnknown
  | AwsPlatformCheckStorageFailureCallerIdInvalid;

// null for a UserId that is missing or no caller id of the contract.
export const parsePlatformCheckCallerId = (userId: string | undefined): PlatformCheckCallerId | null =>
{
  const callerId = platformCheckCallerIdSchema.safeParse(userId);

  return callerId.success ? callerId.data : null;
};

const loadCallerId = async (region: string): Promise<Result<PlatformCheckCallerId, AwsPlatformCheckStorageFailure>> =>
{
  const sts = new STSClient({ region: region });

  try
  {
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    const callerId = parsePlatformCheckCallerId(identity.UserId);

    if (callerId === null)
    {
      return { success: false, error: { kind: 'caller-id-invalid' } };
    }

    return { success: true, value: callerId };
  }
  catch (e)
  {
    return { success: false, error: { kind: 'caller-unknown', reason: formatErrorCause(e) } };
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
      return { success: false, error: 'the body of the object is no stream of node' };
    }

    return { success: true, value: addAbortSignal(params.signal, object.Body) };
  }
  catch (e)
  {
    return { success: false, error: formatErrorCause(e) };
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

    return { success: true, value: null };
  }
  catch (e)
  {
    return { success: false, error: formatErrorCause(e) };
  }
};

// Asks STS once for the caller id that names the folder of the result; the clients take their credentials from the
// default chain of the SDK.
export const createAwsPlatformCheckStorage = async (params: {
  region: string;
  registryBucketName: string;
  resultsBucketName: string;
  resultFolder: PlatformCheckResultFolder;
}): Promise<Result<PlatformCheckStorage, AwsPlatformCheckStorageFailure>> =>
{
  const callerId = await loadCallerId(params.region);

  if (!callerId.success)
  {
    return callerId;
  }

  const s3 = new S3Client({ region: params.region });
  const resultKey = buildPlatformCheckResultKey({ resultFolder: params.resultFolder, callerId: callerId.value });

  return {
    success: true,
    value: {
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

import type { PutObjectCommandInput } from '@aws-sdk/client-s3';
import type { PlatformCheckCallerId, PlatformCheckResultFolder, PlatformCheckTask } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import { createReadStream } from 'node:fs';
import { addAbortSignal, Readable } from 'node:stream';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { platformCheckCallerIdSchema } from '@rattlebell/contract/checks';
import { integrityToBase64Digest } from '@rattlebell/contract/versions';

import type {
  CheckObject,
  CheckObjectSave,
  PlatformCheckStorage,
  RegistryObjectLoad,
} from './platform-check-storage.ts';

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

const putS3Object = async (params: {
  s3: S3Client;
  input: PutObjectCommandInput;
  // null for a save nothing ends early.
  signal: AbortSignal | null;
}): Promise<CheckObjectSave> =>
{
  try
  {
    await params.s3.send(
      new PutObjectCommand(params.input),
      params.signal === null ? {} : { abortSignal: params.signal },
    );

    return { success: true, value: null };
  }
  catch (e)
  {
    return { success: false, error: formatErrorCause(e) };
  }
};

const saveS3Object = async (params: {
  s3: S3Client;
  bucketName: string;
  key: string;
  object: CheckObject;
  signal: AbortSignal | null;
}): Promise<CheckObjectSave> =>
{
  const { body, contentType } = params.object;
  const input = { Bucket: params.bucketName, Key: params.key, ContentType: contentType };

  if (body.kind === 'bytes')
  {
    return putS3Object({ s3: params.s3, input: { ...input, Body: body.bytes }, signal: params.signal });
  }

  const stream = createReadStream(body.filePath);
  const streamFault = new AbortController();

  // The SDK listens to no error of a stream: without this the error would end the runner, and the save would wait for the
  // missing bytes.
  stream.on('error', (e) =>
  {
    streamFault.abort(e);
  });

  const saved = await putS3Object({
    s3: params.s3,
    input: {
      ...input,
      Body: stream,
      ContentLength: body.sizeBytes,
      ChecksumSHA256: integrityToBase64Digest(body.integrity),
    },
    signal: params.signal === null ? streamFault.signal : AbortSignal.any([params.signal, streamFault.signal]),
  });

  stream.destroy();

  return streamFault.signal.aborted
    ? { success: false, error: `its file could not be read: ${formatErrorCause(streamFault.signal.reason)}` }
    : saved;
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
  const task: PlatformCheckTask = { resultFolder: params.resultFolder, callerId: callerId.value };

  return {
    success: true,
    value: {
      loadRegistryObject: (key, signal) =>
      {
        return loadS3Object({ s3: s3, bucketName: params.registryBucketName, key: key, signal: signal });
      },
      saveObject: (object, signal) =>
      {
        return saveS3Object({
          s3: s3,
          bucketName: params.resultsBucketName,
          key: object.buildKey(task),
          object: object,
          signal: signal,
        });
      },
    },
  };
};

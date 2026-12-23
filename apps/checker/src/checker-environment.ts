import { parseTimeoutSeconds } from '@rattlebell/child-process/child-process';
import { packageNameSchema } from '@rattlebell/contract/names';
import { platformCheckResultFolderSchema } from '@rattlebell/contract/platform-checks';
import { toolchainIdentitySchema } from '@rattlebell/contract/toolchains';
import { versionSchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

const RUN_ID_MAX_LENGTH = 256;

// The checker passes its budget to bell check --timeout, which reads it by the same rule.
const timeoutSecondsSchema = z.string().transform((text, context) =>
{
  const seconds = parseTimeoutSeconds(text);

  if (seconds === null)
  {
    context.addIssue({ code: 'custom', message: 'not a whole number of seconds in the bound of a child timeout' });

    return z.NEVER;
  }

  return seconds;
});

const httpsOriginSchema = z.string().refine((text) =>
{
  const url = URL.parse(text);

  return url !== null && url.protocol === 'https:' && url.origin === text;
}, 'not an https origin');

// The rule of S3 for a bucket of a general purpose: 3 to 63 lower-case letters, digits, dots, and hyphens.
const bucketNameSchema = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u, 'not an S3 bucket name');

const awsRegionSchema = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/u, 'not an AWS region');

const checkerEnvironmentSchema = z.object({
  // Names the run in every log line and nowhere else.
  PLATFORM_CHECK_RUN_ID: z.string().min(1).max(RUN_ID_MAX_LENGTH),
  PLATFORM_CHECK_NAME: packageNameSchema,
  PLATFORM_CHECK_VERSION: versionSchema,
  PLATFORM_CHECK_RATTLE: toolchainIdentitySchema.shape.rattle,
  // A registry that names no target asks for the one its checks without a target ran on.
  PLATFORM_CHECK_TARGET: toolchainIdentitySchema.shape.target,
  PLATFORM_CHECK_TIMEOUT_SECONDS: timeoutSecondsSchema,
  PLATFORM_CHECK_REGISTRY_URL: httpsOriginSchema,
  PLATFORM_CHECK_REGISTRY_BUCKET_NAME: bucketNameSchema,
  PLATFORM_CHECK_RESULTS_BUCKET_NAME: bucketNameSchema,
  PLATFORM_CHECK_RESULT_FOLDER: platformCheckResultFolderSchema,
  AWS_REGION: awsRegionSchema,
}).transform((env) =>
{
  return {
    runId: env.PLATFORM_CHECK_RUN_ID,
    name: env.PLATFORM_CHECK_NAME,
    version: env.PLATFORM_CHECK_VERSION,
    rattle: env.PLATFORM_CHECK_RATTLE,
    target: env.PLATFORM_CHECK_TARGET,
    timeoutSeconds: env.PLATFORM_CHECK_TIMEOUT_SECONDS,
    registryUrl: env.PLATFORM_CHECK_REGISTRY_URL,
    registryBucketName: env.PLATFORM_CHECK_REGISTRY_BUCKET_NAME,
    resultsBucketName: env.PLATFORM_CHECK_RESULTS_BUCKET_NAME,
    resultFolder: env.PLATFORM_CHECK_RESULT_FOLDER,
    awsRegion: env.AWS_REGION,
  };
});

export type CheckerEnvironment = z.infer<typeof checkerEnvironmentSchema>;

type CheckerEnvironmentParseSuccess = {
  success: true;
  value: CheckerEnvironment;
};

// Names the variables alone, never a value, since the log carries the failure.
type CheckerEnvironmentParseFailure = {
  success: false;
  variableNames: string[];
};

export type CheckerEnvironmentParse = CheckerEnvironmentParseSuccess | CheckerEnvironmentParseFailure;

export const parseCheckerEnvironment = (env: Record<string, string | undefined>): CheckerEnvironmentParse =>
{
  const parsed = checkerEnvironmentSchema.safeParse(env);

  if (!parsed.success)
  {
    const variableNames = parsed.error.issues.map((issue) => String(issue.path[0] ?? ''));

    return { success: false, variableNames: [...new Set(variableNames)].toSorted() };
  }

  return { success: true, value: parsed.data };
};

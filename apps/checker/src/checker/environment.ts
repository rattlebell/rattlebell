import type { Result } from '@rattlebell/contract/errors';
import type { PackageName, Scope } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import { parseTimeoutSeconds } from '@rattlebell/child-process/child-process';
import { signedUrlSchema } from '@rattlebell/contract/check-assignment';
import { platformCheckResultFolderSchema } from '@rattlebell/contract/checks';
import { compilerKeySchema, compilerKeyToIdentity } from '@rattlebell/contract/compilers';
import { getPackageScope, packageNameSchema } from '@rattlebell/contract/names';
import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

const RUN_ID_MAX_LENGTH = 256;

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

// The rule of S3 for a bucket of a general purpose: 3 to 63 lower-case letters, digits, dots, and hyphens.
const bucketNameSchema = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u, 'not an S3 bucket name');

const awsRegionSchema = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/u, 'not an AWS region');

// What the run reads the private packages of one scope with.
export type MemberAccess = {
  scope: Scope;
  readToken: string;
};

// A name without a scope is never private, so a token beside one is a fault of the caller.
const buildMemberAccess = (name: PackageName, readToken: string | null): MemberAccess | 'without-scope' | null =>
{
  if (readToken === null)
  {
    return null;
  }

  const scope = getPackageScope(name);

  return scope === null ? 'without-scope' : { scope: scope, readToken: readToken };
};

// Where the CheckAssignment of the run lies, and the hash of the very bytes the run was started with.
export type SignedAssignment = {
  url: string;
  integrity: Integrity;
};

// The variable that is missing beside the other one, as the error. null for a run without an assignment.
const buildSignedAssignment = (
  url: string | null,
  integrity: Integrity | null,
): Result<SignedAssignment | null, 'PLATFORM_CHECK_ASSIGNMENT_URL' | 'PLATFORM_CHECK_ASSIGNMENT_INTEGRITY'> =>
{
  if (url === null)
  {
    return integrity === null
      ? { success: true, value: null }
      : { success: false, error: 'PLATFORM_CHECK_ASSIGNMENT_URL' };
  }

  return integrity === null
    ? { success: false, error: 'PLATFORM_CHECK_ASSIGNMENT_INTEGRITY' }
    : { success: true, value: { url: url, integrity: integrity } };
};

// The bearer token of RFC 6750, so it stands in a header as it is.
const readTokenSchema = z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/u, 'not a bearer token');

const checkerEnvironmentSchema = z.object({
  // Names the run in every log line and nowhere else.
  PLATFORM_CHECK_RUN_ID: z.string().min(1).max(RUN_ID_MAX_LENGTH),
  PLATFORM_CHECK_NAME: packageNameSchema,
  PLATFORM_CHECK_VERSION: versionSchema,
  // The key of the compiler of the check, as the route of the check takes it.
  PLATFORM_CHECK_COMPILER: compilerKeySchema,
  PLATFORM_CHECK_TIMEOUT_SECONDS: timeoutSecondsSchema,
  PLATFORM_CHECK_REGISTRY_URL: z.string().refine(
    (text) => findRegistryOrigin(text) === text,
    'not the origin of a registry',
  ),
  PLATFORM_CHECK_REGISTRY_BUCKET_NAME: bucketNameSchema,
  PLATFORM_CHECK_RESULTS_BUCKET_NAME: bucketNameSchema,
  PLATFORM_CHECK_RESULT_FOLDER: platformCheckResultFolderSchema,
  AWS_REGION: awsRegionSchema,
  // Set for a check of a private package alone. An empty one is refused, since taking it for none would log the names
  // of a private check.
  PLATFORM_CHECK_READ_TOKEN: readTokenSchema.optional(),
  // Whoever starts a check asks by this, and by no other value, for the files its proof built. No check saves them on its
  // own, since its answer needs none of them.
  PLATFORM_CHECK_SAVE_ARTIFACTS: z.literal('true').optional(),
  // The signed address of the CheckAssignment of this run. Whoever holds it can load every file the assignment hands on,
  // so it is kept as the read token is. An empty one is refused, since taking it for none would prove another run.
  PLATFORM_CHECK_ASSIGNMENT_URL: signedUrlSchema.optional(),
  // Of the bytes behind that address, which alone says where they lie.
  PLATFORM_CHECK_ASSIGNMENT_INTEGRITY: integritySchema.optional(),
}).transform((env, context) =>
{
  const memberAccess = buildMemberAccess(env.PLATFORM_CHECK_NAME, env.PLATFORM_CHECK_READ_TOKEN ?? null);

  if (memberAccess === 'without-scope')
  {
    context.addIssue({
      code: 'custom',
      path: ['PLATFORM_CHECK_READ_TOKEN'],
      message: 'a read token beside a name without a scope',
    });

    return z.NEVER;
  }

  const assignment = buildSignedAssignment(
    env.PLATFORM_CHECK_ASSIGNMENT_URL ?? null,
    env.PLATFORM_CHECK_ASSIGNMENT_INTEGRITY ?? null,
  );

  if (!assignment.success)
  {
    context.addIssue({
      code: 'custom',
      path: [assignment.error],
      message: 'the address and the integrity of an assignment stand together',
    });

    return z.NEVER;
  }

  return {
    runId: env.PLATFORM_CHECK_RUN_ID,
    name: env.PLATFORM_CHECK_NAME,
    version: env.PLATFORM_CHECK_VERSION,
    compiler: compilerKeyToIdentity(env.PLATFORM_CHECK_COMPILER),
    timeoutSeconds: env.PLATFORM_CHECK_TIMEOUT_SECONDS,
    registryUrl: env.PLATFORM_CHECK_REGISTRY_URL,
    registryBucketName: env.PLATFORM_CHECK_REGISTRY_BUCKET_NAME,
    resultsBucketName: env.PLATFORM_CHECK_RESULTS_BUCKET_NAME,
    resultFolder: env.PLATFORM_CHECK_RESULT_FOLDER,
    awsRegion: env.AWS_REGION,
    // null for a check of a public package.
    memberAccess: memberAccess,
    savesArtifacts: env.PLATFORM_CHECK_SAVE_ARTIFACTS === 'true',
    // null for a check that asks the registry for its run.
    assignment: assignment.value,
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

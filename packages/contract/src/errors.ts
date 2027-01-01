import { z } from 'zod';

// The HTTP status a route answers the code with; null for a code only the CLI raises.
export const bellErrorStatus = {
  'invalid-request': 400,
  'invalid-package-name': 400,
  'invalid-manifest': 400,
  'device-code-pending': 400,
  'device-code-expired': 400,
  'unauthenticated': 401,
  'oidc-token-refused': 401,
  'token-kind-refused': 403,
  'origin-refused': 403,
  'scope-not-owned': 403,
  'github-account-mismatch': 403,
  'organization-check-due': 403,
  'no-trusted-publisher': 403,
  'not-found': 404,
  'proof-kit-not-found': 404,
  'toolchain-not-found': 404,
  'program-not-found': 404,
  'advisory-not-found': 404,
  'name-taken': 409,
  'version-exists': 409,
  'unpublish-window-closed': 409,
  'unpublish-has-dependents': 409,
  'version-unpublished': 409,
  'publish-in-progress': 409,
  'archive-too-large': 413,
  'archive-entry-refused': 422,
  'integrity-mismatch': 422,
  'manifest-mismatch': 422,
  'path-dependency-refused': 422,
  'private-package-refused': 422,
  'dependency-unsatisfied': 422,
  'version-unsatisfied': 422,
  'rate-limited': 429,
  'internal': 500,
  'not-implemented': 501,
  'github-unreachable': 502,
  'proof-kit-unavailable': 503,
  'toolchain-unavailable': 503,
  'program-unavailable': 503,
  'manifest-not-found': null,
  'lockfile-frozen': null,
  'resolution-conflict': null,
  'resolution-gave-up': null,
  'release-age-unmet': null,
  'version-yanked': null,
  'version-not-accepted': null,
  'toolchain-not-pinned': null,
  'toolchain-not-installed': null,
  'toolchain-too-old': null,
  'toolchain-busy': null,
  'host-unsupported': null,
  'docker-not-found': null,
  'docker-not-running': null,
  'docker-run-failed': null,
  'proof-kit-not-installed': null,
  'disk-space-insufficient': null,
  'not-logged-in': null,
  'registry-unreachable': null,
  'network-required': null,
  'not-stored': null,
  'oidc-token-unavailable': null,
  'manifest-exists': null,
  'folder-exists': null,
  'foreign-manifest-not-found': null,
  'invalid-foreign-manifest': null,
  'invalid-lockfile': null,
  'earlier-lockfile-not-found': null,
  'invalid-credentials': null,
  'upload-failed': null,
  'build-failed': null,
  'format-failed': null,
  'project-not-proved': null,
  'function-not-found': null,
  'not-installed': null,
  'file-system-failed': null,
  'crate-links-blocked': null,
  'project-folder-linked': null,
  'project-busy': null,
  'command-taken': null,
  'registry-mismatch': null,
  'kept-programs-busy': null,
  'invalid-package-folder': null,
  'tarball-exists': null,
  'docs-exists': null,
  'diff-report-exists': null,
  'docs-report-exists': null,
  'lint-report-exists': null,
  'mutate-report-exists': null,
  'strength-report-exists': null,
  'test-report-exists': null,
  'not-in-graph': null,
  'confirmation-required': null,
  // For a request that must not simply run again, unlike one that ends with registry-unreachable.
  'outcome-unknown': null,
} as const satisfies Record<string, number | null>;

export type BellErrorCode = keyof typeof bellErrorStatus;

// Object.keys widens the keys of the table to string; the table itself declares them.
const bellErrorCodes = Object.keys(bellErrorStatus) as [BellErrorCode, ...BellErrorCode[]];

export const bellErrorSchema = z.object({
  code: z.enum(bellErrorCodes),
  message: z.string(),
  // The ready prompt with which an agent fixes the cause. The agent follows it as it stands, so a text a stranger may have
  // chosen, such as the path of a file in a package, stands in the message alone.
  fix: z.string(),
});

export type BellError = z.infer<typeof bellErrorSchema>;

// A document of a stranger can hold a fault in every entry of a list.
const INVALID_FIELD_MAX_COUNT = 20;

// The failing fields of a parse, one `field: message` each, for the message of a BellError. Past the first ones it says
// only how many more there are.
export const formatInvalidFields = (issues: z.core.$ZodIssue[]): string =>
{
  const fields = issues.map((issue) =>
  {
    const field = issue.path.length === 0 ? '(root)' : issue.path.map(String).join('.');

    return `${field}: ${issue.message}`;
  });

  const distinctFields = [...new Set(fields)];
  const listedFields = distinctFields.slice(0, INVALID_FIELD_MAX_COUNT).join('; ');
  const moreCount = distinctFields.length - INVALID_FIELD_MAX_COUNT;

  return moreCount > 0 ? `${listedFields}; and ${moreCount} more` : listedFields;
};

type ResultSuccess<TValue> = {
  success: true;
  value: TValue;
};

type ResultFailure<TError> = {
  success: false;
  error: TError;
};

export type Result<TValue, TError> = ResultSuccess<TValue> | ResultFailure<TError>;

export type BellResult<TValue> = Result<TValue, BellError>;

// The values of the results in their order, or the first failure in that order.
export const collectResults = <TValue, TError>(results: Result<TValue, TError>[]): Result<TValue[], TError> =>
{
  const values: TValue[] = [];

  for (const result of results)
  {
    if (!result.success)
    {
      return result;
    }

    values.push(result.value);
  }

  return { success: true, value: values };
};

// The values in the order of the items, or the first failure to arrive. After a failure no item starts, and the answer
// waits for those that run.
export const collectEachResultConcurrently = async <TItem, TValue, TError>(params: {
  items: TItem[];
  // How many items run at once, at least one.
  concurrency: number;
  loadResult: (item: TItem) => Promise<Result<TValue, TError>>;
}): Promise<Result<TValue[], TError>> =>
{
  const pending = params.items.entries();
  const values = new Map<number, TValue>();
  const failures: ResultFailure<TError>[] = [];

  const loadPendingResults = async (): Promise<void> =>
  {
    for (const [index, item] of pending)
    {
      const result = await params.loadResult(item);

      if (!result.success)
      {
        failures.push(result);
      }
      else
      {
        values.set(index, result.value);
      }

      if (failures.length > 0)
      {
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(params.concurrency, params.items.length) }, loadPendingResults));

  const [firstFailure] = failures;

  if (firstFailure !== undefined)
  {
    return firstFailure;
  }

  const orderedValues = [...values].toSorted(([left], [right]) => left - right).map(([, value]) => value);

  return { success: true, value: orderedValues };
};

// Each item starts only once the one before it succeeded, so the failure is the first in the order of the items too.
export const collectEachResult = <TItem, TValue, TError>(
  items: TItem[],
  loadResult: (item: TItem) => Promise<Result<TValue, TError>>,
): Promise<Result<TValue[], TError>> =>
{
  return collectEachResultConcurrently({ items: items, concurrency: 1, loadResult: loadResult });
};

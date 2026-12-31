import type { BellError } from '@rattlebell/contract/errors';

// The same for each scoped name of a registry, since the registry gives a private package nobody may read the answer of
// a missing one.
export const buildPrivatePackageHint = (loginCall: string): string =>
{
  return `If the package is private, log in with \`${loginCall}\` as an account that reads its scope, or set RATTLEBELL_READ_TOKEN, which stands before the login, to a read token of the scope.`;
};

export const addPrivatePackageHint = (error: BellError, loginCall: string): BellError =>
{
  return { ...error, fix: `${error.fix} ${buildPrivatePackageHint(loginCall)}` };
};

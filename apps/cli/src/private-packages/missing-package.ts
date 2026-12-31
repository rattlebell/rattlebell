import type { BellError } from '@rattlebell/contract/errors';

// The same for each scoped name, since the registry gives a private package nobody may read the answer of a missing one.
export const PRIVATE_PACKAGE_HINT =
  'If the package is private, log in with `bell login` as an account that reads its scope, or set RATTLEBELL_READ_TOKEN, which stands before the login, to a read token of the scope.';

export const addPrivatePackageHint = (error: BellError): BellError =>
{
  return { ...error, fix: `${error.fix} ${PRIVATE_PACKAGE_HINT}` };
};

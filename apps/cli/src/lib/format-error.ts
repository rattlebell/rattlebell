import type { BellError } from '@rattlebell/contract/errors';

// An error as a person reads it. Its parts may hold text from outside bell, which only the terminal strips.
export const formatErrorText = (error: BellError): string =>
{
  return `${error.message}

Fix prompt for an agent:
${error.fix}`;
};

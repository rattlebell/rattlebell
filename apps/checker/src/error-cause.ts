// What a log line names a caught error by: its system code, such as EACCES, else its name, such as AccessDenied; never
// its message, which may quote a value.
export const formatErrorCause = (error: unknown): string =>
{
  if (!(error instanceof Error))
  {
    return 'unknown';
  }

  if ('code' in error && typeof error.code === 'string')
  {
    return error.code;
  }

  return error.name;
};

// The argument by which bell starts itself for this request alone, with the URL behind it.
export const PRINT_ANSWER_ARGUMENT = '__print-answer';

// Prints nothing for an error status. The timeout ends a request whose bell is gone.
export const printAnswer = async (url: string): Promise<void> =>
{
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });

  if (response.ok)
  {
    process.stdout.write(await response.text());
  }
};

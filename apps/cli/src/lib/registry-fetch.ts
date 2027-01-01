import { setTimeout as waitFor } from 'node:timers/promises';

import { isSystemError } from '@rattlebell/contract/system-call';

const READ_TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_MS = 5000;
const retryDelaysMs = [250, 1000];
const temporaryStatuses = [408, 429, 500, 502, 503, 504];
const temporaryFaults = ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'];

// Retry-After can be a number of seconds or a date. Where the server asks for a long wait, return its refusal
// to the caller instead of asking again early.
const findRetryDelay = (answer: Response, delayMs: number): number | null =>
{
  if (!temporaryStatuses.includes(answer.status))
  {
    return null;
  }

  const after = answer.headers.get('retry-after');

  if (after === null)
  {
    return delayMs;
  }

  const waitMs = /^[0-9]+$/u.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();

  if (Number.isNaN(waitMs))
  {
    return delayMs;
  }

  return waitMs > MAX_RETRY_AFTER_MS ? null : Math.max(delayMs, waitMs);
};

const readRepeatedly = async (send: () => Promise<Response>, signal: AbortSignal): Promise<Response> =>
{
  for (const delayMs of retryDelaysMs)
  {
    signal.throwIfAborted();
    let waitMs = delayMs;

    try
    {
      const answer = await send();
      const delay = findRetryDelay(answer, delayMs);

      if (delay === null)
      {
        return answer;
      }

      void answer.body?.cancel().catch(() => undefined);
      waitMs = delay;
    }
    catch (error)
    {
      if (!(error instanceof Error) || !isSystemError(error.cause) || !temporaryFaults.includes(error.cause.code))
      {
        throw error;
      }
    }

    await waitFor(waitMs, undefined, { signal: signal });
  }

  signal.throwIfAborted();

  return send();
};

// Repeats a GET after a temporary failure and ends one without headers after the limit, whatever its host. Every other
// method passes as it is, since a write may already have reached the host.
export const buildRepeatingFetch = (startRequest: typeof fetch): typeof fetch =>
{
  return async (input, init) =>
  {
    const request = input instanceof Request ? input : null;
    const method = init?.method ?? request?.method ?? 'GET';

    if (method !== 'GET')
    {
      return startRequest(input, init);
    }

    // The limit covers all attempts and the whole JSON answer. Lift it at the headers for a file, since a
    // compiler archive can take much longer to transfer. Cancellation still ends the transfer.
    const isJson = new Headers(init?.headers ?? request?.headers).get('accept') === 'application/json';
    const headersDeadline = new AbortController();
    const timer = isJson ? null : setTimeout(() => headersDeadline.abort(), READ_TIMEOUT_MS);
    const deadline = isJson ? AbortSignal.timeout(READ_TIMEOUT_MS) : headersDeadline.signal;
    const callerSignal = init?.signal ?? request?.signal;
    const signal = callerSignal === undefined ? deadline : AbortSignal.any([deadline, callerSignal]);

    try
    {
      return await readRepeatedly(() => startRequest(input, { ...init, signal: signal }), signal);
    }
    finally
    {
      if (timer !== null)
      {
        clearTimeout(timer);
      }
    }
  };
};

// Requests to other services, such as for an identity token, keep their own rules even for GET.
export const buildRegistryFetch = (startRequest: typeof fetch, registryUrl: string): typeof fetch =>
{
  const repeatingFetch = buildRepeatingFetch(startRequest);

  return (input, init) =>
  {
    const { origin } = new URL(input instanceof Request ? input.url : input);

    return origin === registryUrl ? repeatingFetch(input, init) : startRequest(input, init);
  };
};

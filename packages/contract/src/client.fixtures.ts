// Unreachable stands for a fetch that rejects, as one without a network does.
export type FakeRegistryAnswer =
  | { kind: 'json'; status: number; body: unknown; }
  | { kind: 'bytes'; status: number; body: Uint8Array | null; }
  | { kind: 'unreachable'; };

export type FakeRegistryRequest = {
  method: string;
  path: string;
  authorization: string | null;
};

export type FakeRegistry = {
  requests: FakeRegistryRequest[];
  // The route is `<METHOD> <path>`; the answers come in order, the last one repeating.
  answerRoute: (route: string, answers: FakeRegistryAnswer[]) => void;
  reset: () => void;
  fetch: typeof fetch;
};

export const createFakeRegistry = (): FakeRegistry =>
{
  const requests: FakeRegistryRequest[] = [];
  const answers = new Map<string, FakeRegistryAnswer[]>();

  const fetchFromRegistry = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  {
    if (typeof input !== 'string')
    {
      throw new Error('The registry client passes each URL as a string.');
    }

    // The fetch of Node.js sends no request then either.
    if (init?.signal?.aborted === true)
    {
      return Promise.reject(new DOMException('This operation was aborted', 'AbortError'));
    }

    const method = init?.method ?? 'GET';
    const path = new URL(input).pathname;

    requests.push({ method: method, path: path, authorization: new Headers(init?.headers).get('authorization') });

    const queue = answers.get(`${method} ${path}`) ?? [];
    const answer = queue.length > 1 ? queue.shift() : queue[0];

    if (answer === undefined)
    {
      throw new Error(`The spec gave no answer for ${method} ${path}.`);
    }

    switch (answer.kind)
    {
      case 'json':
        return Promise.resolve(Response.json(answer.body, { status: answer.status }));
      case 'bytes':
        return Promise.resolve(new Response(answer.body, { status: answer.status }));
      case 'unreachable':
        return Promise.reject(new TypeError('fetch failed'));
    }
  };

  return {
    requests: requests,
    answerRoute: (route, routeAnswers) =>
    {
      answers.set(route, routeAnswers.slice());
    },
    reset: () =>
    {
      requests.splice(0);
      answers.clear();
    },
    fetch: fetchFromRegistry,
  };
};

// The one registry of a spec file, which buildFakeRegistrySpecContext puts behind the fetch of its context.
export const fakeRegistry = createFakeRegistry();

export const buildJsonAnswer = (status: number, body: unknown): FakeRegistryAnswer =>
{
  return { kind: 'json', status: status, body: body };
};

export const buildBytesAnswer = (status: number, body: Uint8Array | null): FakeRegistryAnswer =>
{
  return { kind: 'bytes', status: status, body: body };
};

export const UNREACHABLE_ANSWER: FakeRegistryAnswer = { kind: 'unreachable' };

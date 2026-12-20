// Unreachable stands for a fetch that rejects, as one without a network does.
export type FakeRegistryAnswer =
  | { kind: 'json'; status: number; body: unknown; }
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

    const method = init?.method ?? 'GET';
    const path = new URL(input).pathname;

    requests.push({ method: method, path: path, authorization: new Headers(init?.headers).get('authorization') });

    const queue = answers.get(`${method} ${path}`) ?? [];
    const answer = queue.length > 1 ? queue.shift() : queue[0];

    if (answer === undefined)
    {
      throw new Error(`The spec gave no answer for ${method} ${path}.`);
    }

    if (answer.kind === 'unreachable')
    {
      return Promise.reject(new TypeError('fetch failed'));
    }

    return Promise.resolve(Response.json(answer.body, { status: answer.status }));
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

export const UNREACHABLE_ANSWER: FakeRegistryAnswer = { kind: 'unreachable' };

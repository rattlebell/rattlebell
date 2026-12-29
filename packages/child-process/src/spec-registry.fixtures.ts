import type { RequestListener } from 'node:http';

import { startLoopbackServer } from './loopback-server.fixtures.ts';

export type SpecRequest = {
  // With its query.
  path: string;
  authorization: string | null;
};

export type SpecRegistry = {
  // Without a slash at its end, as bell takes the origin of a registry.
  url: string;
  // In the order they came.
  requests: SpecRequest[];
  // Adds the answers to those of the registry, in the place of one it had for a path.
  publish: (added: Record<string, RequestListener>) => void;
};

export const answerJson = (status: number, text: string): RequestListener =>
{
  return (_, response) =>
  {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(text);
  };
};

export const answerBytes = (bytes: Buffer): RequestListener =>
{
  return (_, response) =>
  {
    response.end(bytes);
  };
};

export const answerRedirect = (url: string): RequestListener =>
{
  return (_, response) =>
  {
    response.writeHead(302, { location: url });
    response.end();
  };
};

const answerUnknownPath = answerJson(
  404,
  JSON.stringify({ code: 'not-found', message: 'There is nothing here.', fix: 'Look elsewhere.' }),
);

// A registry on this machine that answers each path, its query included, and records every request.
export const startSpecRegistry = async (
  firstAnswers: Record<string, RequestListener>,
  // Of every other path.
  answerOtherPath: RequestListener = answerUnknownPath,
): Promise<SpecRegistry> =>
{
  const answers = { ...firstAnswers };
  const requests: SpecRequest[] = [];
  const url = await startLoopbackServer((request, response) =>
  {
    const path = request.url ?? '';

    requests.push({ path: path, authorization: request.headers.authorization ?? null });
    (answers[path] ?? answerOtherPath)(request, response);
  });

  return {
    url: new URL(url).origin,
    requests: requests,
    publish: (added) =>
    {
      Object.assign(answers, added);
    },
  };
};

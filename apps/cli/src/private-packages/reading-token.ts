export type ReadingToken = {
  // Decides what a refusal of the token does to the run: a read token is set for private packages alone.
  origin: 'read-token' | 'environment-token' | 'login';
  secret: string;
};

// The one token that reads private packages in this run. A CI system sets a variable to an empty text when its secret
// is missing.
export const findReadingToken = (params: {
  env: Record<string, string>;
  // The token of the run: that of RATTLEBELL_TOKEN, else the stored login.
  token: string | null;
}): ReadingToken | null =>
{
  const readToken = params.env['RATTLEBELL_READ_TOKEN'] ?? '';

  if (readToken !== '')
  {
    return { origin: 'read-token', secret: readToken };
  }

  if (params.token === null)
  {
    return null;
  }

  return {
    origin: (params.env['RATTLEBELL_TOKEN'] ?? '') === '' ? 'login' : 'environment-token',
    secret: params.token,
  };
};

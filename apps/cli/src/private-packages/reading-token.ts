export const registryTokenNames = ['RATTLEBELL_TOKEN', 'RATTLEBELL_READ_TOKEN'] as const;

export type RegistryTokenName = (typeof registryTokenNames)[number];

// The token of a run, which every command carries.
export type RegistryToken = {
  origin: 'environment-token' | 'login';
  secret: string;
};

export type ReadingToken = {
  // Decides what a refusal of the token does to the run: a read token is set for private packages alone.
  origin: 'read-token' | RegistryToken['origin'];
  secret: string;
};

// A CI system sets a variable to an empty text when its secret is missing, so an empty one counts as not set.
export const findEnvironmentToken = (env: Record<string, string>, name: RegistryTokenName): string | null =>
{
  const token = env[name] ?? '';

  return token === '' ? null : token;
};

// The one token that reads private packages in this run.
export const findReadingToken = (params: {
  env: Record<string, string>;
  token: RegistryToken | null;
}): ReadingToken | null =>
{
  const readToken = findEnvironmentToken(params.env, 'RATTLEBELL_READ_TOKEN');

  return readToken === null ? params.token : { origin: 'read-token', secret: readToken };
};

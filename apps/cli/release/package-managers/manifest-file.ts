export type ManifestFile = {
  // Below the folder packaging of the repository.
  path: string;
  content: string;
};

export const buildJsonFile = (path: string, value: object): ManifestFile =>
{
  return { path: path, content: `${JSON.stringify(value, null, 2)}\n` };
};

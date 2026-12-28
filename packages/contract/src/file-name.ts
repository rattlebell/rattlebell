export const getFileName = (path: string): string =>
{
  return path.slice(path.lastIndexOf('/') + 1);
};

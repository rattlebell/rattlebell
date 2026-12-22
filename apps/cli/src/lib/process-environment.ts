export const readProcessEnvironment = (): Record<string, string> =>
{
  const entries = Object.entries(process.env).flatMap(([name, value]) =>
  {
    return value === undefined ? [] : [[name, value] as const];
  });

  return Object.fromEntries(entries);
};

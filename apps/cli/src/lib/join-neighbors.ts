// Folds each item into the one kept before it where join returns the two as one; null keeps them apart.
export const joinNeighbors = <T>(items: T[], join: (last: T, next: T) => T | null): T[] =>
{
  const joined: T[] = [];

  for (const item of items)
  {
    const last = joined.at(-1);
    const both = last === undefined ? null : join(last, item);

    if (both === null)
    {
      joined.push(item);
    }
    else
    {
      joined[joined.length - 1] = both;
    }
  }

  return joined;
};

// The least number of characters to insert, delete, or replace, or any greater number than the limit once no answer
// within it is possible. Count characters as the text iterator does, also for a name outside the basic plane.
const measureEditDistance = (from: string[], name: string, limit: number): number =>
{
  const to = [...name];

  if (Math.abs(from.length - to.length) > limit)
  {
    return limit + 1;
  }

  let distances = Array.from({ length: to.length + 1 }, (_, index) => index);
  let nextDistances = [...distances];

  for (const [row, fromCharacter] of from.entries())
  {
    let nearest = row + 1;
    nextDistances[0] = nearest;

    for (let column = 0; column < to.length; column += 1)
    {
      const replaced = (distances[column] ?? 0) + (fromCharacter === to[column] ? 0 : 1);
      const deleted = (distances[column + 1] ?? 0) + 1;
      const inserted = (nextDistances[column] ?? 0) + 1;
      const distance = Math.min(replaced, deleted, inserted);

      nextDistances[column + 1] = distance;
      nearest = Math.min(nearest, distance);
    }

    // Every way to the last row has to cross this one.
    if (nearest > limit)
    {
      return limit + 1;
    }

    [distances, nextDistances] = [nextDistances, distances];
  }

  return distances.at(-1) ?? 0;
};

// A name further off than this share of its length is another word, not a mistyped one.
const DISTANCE_MAX_SHARE = 0.4;

// The name a mistyped one most likely means, the first of several as close; null when none is close. A name of two words
// is also meant by its first word alone.
export const findClosestName = (mistyped: string, names: string[]): string | null =>
{
  const characters = [...mistyped];
  let closest: string | null = null;
  let limit = Math.ceil(mistyped.length * DISTANCE_MAX_SHARE);

  for (const name of names)
  {
    const space = name.indexOf(' ');
    const full = measureEditDistance(characters, name, limit);
    const distance = space === -1
      ? full
      : Math.min(full, measureEditDistance(characters, name.slice(0, space), limit));

    if (distance === 0)
    {
      return name;
    }

    if (distance <= limit)
    {
      closest = name;
      // The first wins a tie. A later name must be strictly closer.
      limit = distance - 1;
    }
  }

  return closest;
};

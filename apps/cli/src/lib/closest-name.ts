// The least number of characters to insert, delete, or replace that turns one text into the other.
const measureEditDistance = (from: string, to: string): number =>
{
  let distances = Array.from({ length: to.length + 1 }, (_, index) => index);

  for (const [row, fromCharacter] of [...from].entries())
  {
    const nextDistances = [row + 1];

    for (const [column, toCharacter] of [...to].entries())
    {
      const replaced = (distances[column] ?? 0) + (fromCharacter === toCharacter ? 0 : 1);
      const deleted = (distances[column + 1] ?? 0) + 1;
      const inserted = (nextDistances[column] ?? 0) + 1;

      nextDistances.push(Math.min(replaced, deleted, inserted));
    }

    distances = nextDistances;
  }

  return distances.at(-1) ?? 0;
};

// A name further off than this share of its length is another word, not a mistyped one.
const DISTANCE_MAX_SHARE = 0.4;

// The name a mistyped one most likely means, the first of several as close; null when none is close. A name of two words
// is also meant by its first word alone.
export const findClosestName = (mistyped: string, names: string[]): string | null =>
{
  const candidates = names.map((name) =>
  {
    const [firstWord = name] = name.split(' ');
    const distance = Math.min(measureEditDistance(mistyped, name), measureEditDistance(mistyped, firstWord));

    return { name: name, distance: distance };
  });
  const [closest = null] = candidates.toSorted((a, b) => a.distance - b.distance);

  return closest !== null && closest.distance <= Math.ceil(mistyped.length * DISTANCE_MAX_SHARE) ? closest.name : null;
};

const PATH_SEPARATOR = '::';

// The path in Rattle, such as geometry::codec::encode, that a mistyped end of one most likely means; null when none is
// close. A path is only close to an end of as many segments.
export const findClosestPath = (path: string, paths: string[]): string | null =>
{
  const segmentCount = path.split(PATH_SEPARATOR).length;
  const pathsByEnd = new Map(paths.map((candidate) =>
  {
    return [candidate.split(PATH_SEPARATOR).slice(-segmentCount).join(PATH_SEPARATOR), candidate];
  }));
  const closestEnd = findClosestName(path, [...pathsByEnd.keys()]);

  return closestEnd === null ? null : pathsByEnd.get(closestEnd) ?? null;
};

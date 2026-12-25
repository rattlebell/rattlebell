// Builds the value of a key once and keeps it in the map; a later call takes what stands there.
export const getOrBuildValue = <TKey, TValue>(
  values: Map<TKey, TValue>,
  key: TKey,
  buildValue: () => TValue,
): TValue =>
{
  const known = values.get(key);

  if (known !== undefined)
  {
    return known;
  }

  const built = buildValue();

  values.set(key, built);

  return built;
};

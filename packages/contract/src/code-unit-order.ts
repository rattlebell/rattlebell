// By UTF-16 code unit, never by locale, so every machine orders the strings alike.
export const compareCodeUnits = (left: string, right: string): number =>
{
  if (left === right)
  {
    return 0;
  }

  return left < right ? -1 : 1;
};

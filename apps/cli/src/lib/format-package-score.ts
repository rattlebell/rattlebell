// A listing from an older registry can have only the whole part. Do not invent a decimal place for it.
export const formatPackageScore = (reading: { score: number | null; scoreTenths: number | null; }): string | null =>
{
  return reading.scoreTenths === null ? reading.score?.toString() ?? null : (reading.scoreTenths / 10).toFixed(1);
};

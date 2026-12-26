const numberFormat = new Intl.NumberFormat('en-US');

// A whole number with a comma for each thousand, such as 1,606.
export const formatNumber = (value: number): string =>
{
  return numberFormat.format(value);
};

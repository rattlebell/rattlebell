let numberFormat: Intl.NumberFormat | undefined;

// A whole number with a comma for each thousand, such as 1,606.
export const formatNumber = (value: number): string =>
{
  numberFormat ??= new Intl.NumberFormat('en-US');

  return numberFormat.format(value);
};

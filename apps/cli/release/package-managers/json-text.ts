export const formatJsonFileText = (value: object): string =>
{
  return `${JSON.stringify(value, null, 2)}\n`;
};

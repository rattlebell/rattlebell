// The first texts up to the limit, then how many more there are.
export const formatLimitedList = (params: {
  texts: string[];
  limit: number;
  separator: string;
}): string =>
{
  const listText = params.texts.slice(0, params.limit).join(params.separator);
  const restCount = params.texts.length - params.limit;

  return restCount > 0 ? `${listText}, and ${restCount} more` : listText;
};

// How many texts a short list names before it counts the rest.
const SHORT_LIST_MAX_COUNT = 5;

export const formatShortList = (texts: string[]): string =>
{
  return formatLimitedList({ texts: texts, limit: SHORT_LIST_MAX_COUNT, separator: ', ' });
};

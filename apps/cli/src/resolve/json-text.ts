type JsonTextOutcomeJson = {
  kind: 'json';
  value: unknown;
};

export type JsonTextOutcomeNotJson = {
  kind: 'not-json';
  syntaxError: string;
};

type JsonTextOutcome = JsonTextOutcomeJson | JsonTextOutcomeNotJson;

// Throws every error of JSON.parse other than a SyntaxError.
export const parseJsonText = (text: string): JsonTextOutcome =>
{
  try
  {
    const value: unknown = JSON.parse(text);

    return { kind: 'json', value: value };
  }
  catch (error)
  {
    if (error instanceof SyntaxError)
    {
      return { kind: 'not-json', syntaxError: error.message };
    }

    throw error;
  }
};

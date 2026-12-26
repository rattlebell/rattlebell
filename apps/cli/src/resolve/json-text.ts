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

// Two spaces of indent and a final newline: the bytes of every JSON file bell writes.
export const formatJsonFileText = (value: unknown): string =>
{
  return `${JSON.stringify(value, null, 2)}\n`;
};

// The part of a zod issue a message names, so the CLI reads the issues of a contract schema without depending on zod.
type SchemaIssue = {
  path: PropertyKey[];
  message: string;
  // Only an issue of unknown keys carries them.
  keys?: string[];
};

type SchemaParseResult<TValue> =
  | { success: true; data: TValue; }
  | { success: false; error: { issues: SchemaIssue[]; }; };

// A schema of the contract, by the one method this module calls.
export type JsonFileSchema<TValue> = {
  safeParse: (value: unknown) => SchemaParseResult<TValue>;
};

type JsonValueOutcomeInvalid = {
  kind: 'invalid';
  // Each issue of the schema with its key, joined by semicolons.
  issueList: string;
  // What the schema refused.
  json: unknown;
};

type JsonValueOutcomeParsed<TValue> = {
  kind: 'parsed';
  value: TValue;
};

export type JsonValueOutcome<TValue> = JsonValueOutcomeInvalid | JsonValueOutcomeParsed<TValue>;

const formatIssueKeyPath = (keys: PropertyKey[]): string =>
{
  if (keys.length === 0)
  {
    return '(root)';
  }

  return keys.map(String).join('.');
};

const formatSchemaIssues = (issues: SchemaIssue[]): string =>
{
  const lines = issues.flatMap((issue) =>
  {
    if (issue.keys === undefined)
    {
      return [`${formatIssueKeyPath(issue.path)}: ${issue.message}`];
    }

    return issue.keys.map((key) => `${formatIssueKeyPath([...issue.path, key])}: unknown key`);
  });

  return lines.join('; ');
};

export const parseJsonValue = <TValue>(json: unknown, schema: JsonFileSchema<TValue>): JsonValueOutcome<TValue> =>
{
  const parsed = schema.safeParse(json);

  if (!parsed.success)
  {
    return { kind: 'invalid', issueList: formatSchemaIssues(parsed.error.issues), json: json };
  }

  return { kind: 'parsed', value: parsed.data };
};

// The top-level calls of a BUILD.bazel or a MODULE.bazel, read in one pass from the start to the end. Nothing is
// evaluated: a value that is no plain literal, such as a glob, a select, or a sum of two lists, stays unread.

export type StarlarkLiteral = string | number | boolean | string[];

export type StarlarkCall = {
  // With its dots, such as crates.from_file.
  name: string;
  line: number;
  positionalValues: StarlarkLiteral[];
  namedValues: Record<string, StarlarkLiteral>;
  // The key is null for an argument without a name.
  unreadArguments: { key: string | null; line: number; }[];
};

export type StarlarkCalls = {
  calls: StarlarkCall[];
  // Where a statement starts that is no call and no text alone, or a call that never closes.
  unreadLines: number[];
};

type StarlarkToken = {
  // An unread string has an escape bell does not decode, or no end.
  kind: 'name' | 'number' | 'string' | 'unread-string' | 'symbol';
  // Of a string its value.
  text: string;
  line: number;
  isFirstOfLine: boolean;
};

const blankExpression = /[ \t\r\f]+|\\\r?\n|#[^\n]*/uy;
const nameExpression = /[A-Za-z_][A-Za-z0-9_]*/uy;
const numberExpression = /[0-9][A-Za-z0-9_.]*/uy;
const stringStartExpression = /([rRbB]{0,2})("""|'''|"|')/uy;
const symbolExpression = /==|[^]/uy;

const decodedEscapes = new Map([
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['\\', '\\'],
  ['"', '"'],
  [`'`, `'`],
  ['\n', ''],
]);

const matchAt = (expression: RegExp, text: string, index: number): RegExpExecArray | null =>
{
  expression.lastIndex = index;

  return expression.exec(text);
};

const countLineBreaks = (text: string): number =>
{
  return text.split('\n').length - 1;
};

type ScannedString = {
  // null where bell does not read it.
  value: string | null;
  endIndex: number;
};

const scanString = (params: {
  text: string;
  // Behind the opening quotes.
  startIndex: number;
  quotes: string;
  prefix: string;
}): ScannedString =>
{
  const isRaw = params.prefix.toLowerCase().includes('r');
  const parts: string[] = [];
  let isReadable = !params.prefix.toLowerCase().includes('b');
  let index = params.startIndex;

  while (index < params.text.length)
  {
    const character = params.text.charAt(index);

    if (params.text.startsWith(params.quotes, index))
    {
      return { value: isReadable ? parts.join('') : null, endIndex: index + params.quotes.length };
    }

    if (character === '\n' && params.quotes.length === 1)
    {
      return { value: null, endIndex: index };
    }

    if (character === '\\')
    {
      const escaped = params.text.charAt(index + 1);
      const decoded = isRaw ? `\\${escaped}` : decodedEscapes.get(escaped);

      isReadable = isReadable && decoded !== undefined;
      parts.push(decoded ?? '');
      index += 2;
    }
    else
    {
      parts.push(character);
      index += 1;
    }
  }

  return { value: null, endIndex: params.text.length };
};

const splitTokens = (text: string): StarlarkToken[] =>
{
  const tokens: StarlarkToken[] = [];
  let index = 0;
  let line = 1;
  let isFirstOfLine = true;

  while (index < text.length)
  {
    const blank = matchAt(blankExpression, text, index);

    if (text.charAt(index) === '\n')
    {
      index += 1;
      line += 1;
      isFirstOfLine = true;
      continue;
    }

    // A blank before a token makes the line go on with the statement above it, as the body of a def does.
    if (blank !== null)
    {
      index += blank[0].length;
      line += countLineBreaks(blank[0]);
      isFirstOfLine = false;
      continue;
    }

    const stringStart = matchAt(stringStartExpression, text, index);

    if (stringStart !== null)
    {
      const [opening, prefix = '', quotes = ''] = stringStart;
      const scanned = scanString({ text: text, startIndex: index + opening.length, quotes: quotes, prefix: prefix });

      tokens.push({
        kind: scanned.value === null ? 'unread-string' : 'string',
        text: scanned.value ?? '',
        line: line,
        isFirstOfLine: isFirstOfLine,
      });
      line += countLineBreaks(text.slice(index, scanned.endIndex));
      index = scanned.endIndex;
      isFirstOfLine = false;
      continue;
    }

    const name = matchAt(nameExpression, text, index);
    const number = matchAt(numberExpression, text, index);
    const tokenText = (name ?? number ?? matchAt(symbolExpression, text, index))?.[0] ?? text.charAt(index);

    tokens.push({
      kind: name !== null ? 'name' : number !== null ? 'number' : 'symbol',
      text: tokenText,
      line: line,
      isFirstOfLine: isFirstOfLine,
    });
    index += tokenText.length;
    isFirstOfLine = false;
  }

  return tokens;
};

const isSymbol = (token: StarlarkToken | undefined, symbols: string): boolean =>
{
  return token !== undefined && token.kind === 'symbol' && symbols.includes(token.text);
};

const getDepthChange = (token: StarlarkToken): number =>
{
  if (isSymbol(token, '([{'))
  {
    return 1;
  }

  return isSymbol(token, ')]}') ? -1 : 0;
};

const splitStatements = (tokens: StarlarkToken[]): StarlarkToken[][] =>
{
  const statements: StarlarkToken[][] = [];
  let statement: StarlarkToken[] = [];
  let depth = 0;

  for (const token of tokens)
  {
    const isSeparator = depth === 0 && isSymbol(token, ';');

    if (depth === 0 && (token.isFirstOfLine || isSeparator))
    {
      statements.push(statement);
      statement = [];
    }

    if (!isSeparator)
    {
      statement.push(token);
    }

    depth = Math.max(0, depth + getDepthChange(token));
  }

  statements.push(statement);

  return statements.filter((tokensOfStatement) => tokensOfStatement.length > 0);
};

// Between the commas outside of every bracket; a comma at the end opens no further part.
const splitArguments = (tokens: StarlarkToken[]): StarlarkToken[][] =>
{
  const parts: StarlarkToken[][] = [];
  let part: StarlarkToken[] = [];
  let depth = 0;

  for (const token of tokens)
  {
    if (depth === 0 && isSymbol(token, ','))
    {
      parts.push(part);
      part = [];
    }
    else
    {
      part.push(token);
    }

    depth += getDepthChange(token);
  }

  return [...parts, part].filter((tokensOfPart) => tokensOfPart.length > 0);
};

const readNumber = (text: string): number | null =>
{
  const number = Number(text);

  return Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)) ? number : null;
};

const readStringList = (tokens: StarlarkToken[]): string[] | null =>
{
  const isList = tokens.every((token, index) =>
  {
    return index % 2 === 0 ? token.kind === 'string' : isSymbol(token, ',');
  });

  return isList ? tokens.filter((token) => token.kind === 'string').map((token) => token.text) : null;
};

const readLiteral = (tokens: StarlarkToken[]): StarlarkLiteral | null =>
{
  const [first, second] = tokens;

  if (first === undefined)
  {
    return null;
  }

  if (tokens.length > 1)
  {
    if (isSymbol(first, '[') && isSymbol(tokens.at(-1), ']'))
    {
      return readStringList(tokens.slice(1, -1));
    }

    return tokens.length === 2 && isSymbol(first, '-') && second?.kind === 'number'
      ? readNumber(`-${second.text}`)
      : null;
  }

  if (first.kind === 'string')
  {
    return first.text;
  }

  if (first.kind === 'number')
  {
    return readNumber(first.text);
  }

  return first.kind === 'name' && (first.text === 'True' || first.text === 'False') ? first.text === 'True' : null;
};

// null where the statement is no call, or holds more than one.
const readCall = (statement: StarlarkToken[]): StarlarkCall | null =>
{
  const openingIndex = statement.findIndex((token) => isSymbol(token, '('));
  const nameTokens = statement.slice(0, Math.max(0, openingIndex));
  const [firstToken] = nameTokens;
  const isName = nameTokens.length % 2 === 1 && nameTokens.every((token, index) =>
  {
    return index % 2 === 0 ? token.kind === 'name' : isSymbol(token, '.');
  });

  if (firstToken === undefined || !isName)
  {
    return null;
  }

  let depth = 0;
  const closingIndex = statement.findIndex((token, index) =>
  {
    depth += getDepthChange(token);

    return index >= openingIndex && depth === 0;
  });

  if (closingIndex !== statement.length - 1 || !isSymbol(statement[closingIndex], ')'))
  {
    return null;
  }

  const positionalValues: StarlarkLiteral[] = [];
  const namedValues: [string, StarlarkLiteral][] = [];
  const unreadArguments: StarlarkCall['unreadArguments'] = [];

  for (const tokens of splitArguments(statement.slice(openingIndex + 1, -1)))
  {
    const [first] = tokens;
    const key = first?.kind === 'name' && isSymbol(tokens[1], '=') ? first.text : null;
    const value = readLiteral(key === null ? tokens : tokens.slice(2));

    if (value === null)
    {
      unreadArguments.push({ key: key, line: first?.line ?? firstToken.line });
    }
    else if (key === null)
    {
      positionalValues.push(value);
    }
    else
    {
      namedValues.push([key, value]);
    }
  }

  return {
    name: nameTokens.map((token) => token.text).join(''),
    line: firstToken.line,
    positionalValues: positionalValues,
    // Takes a key such as __proto__ as one of its own.
    namedValues: Object.fromEntries(namedValues),
    unreadArguments: unreadArguments,
  };
};

export const readStarlarkCalls = (text: string): StarlarkCalls =>
{
  const calls: StarlarkCall[] = [];
  const unreadLines: number[] = [];

  for (const statement of splitStatements(splitTokens(text)))
  {
    // A text that stands alone is a comment, as the docstring of a file is.
    if (statement.every((token) => token.kind === 'string'))
    {
      continue;
    }

    const call = readCall(statement);

    if (call === null)
    {
      unreadLines.push(statement[0]?.line ?? 1);
    }
    else
    {
      calls.push(call);
    }
  }

  return { calls: calls, unreadLines: unreadLines };
};

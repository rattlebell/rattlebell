import type { FunctionStrength } from '@rattlebell/contract/strength-command';

import { isCodeToken, listCodeTokens } from '@rattlebell/contract/source-text';

type Mark = { name: string; reason: string; };

// preview.4 can give a function the reason written above its neighbour, even when the call asks for that
// function alone. Follow each comment in the compiler's copy up to just the first declaration. The tokens
// keep comments apart from the text of a string, a block comment, and the logic of a contract.
const indexMarks = (path: string, text: string): Map<number, Mark> =>
{
  const marks = new Map<number, Mark>();
  let line = 1;
  let start = 0;
  let end = text.indexOf('\n');
  let reason: string | null = null;
  let functionLine: number | null = null;

  for (const token of listCodeTokens(text, path.endsWith('.rs') ? '.rs' : '.rt'))
  {
    while (end !== -1 && end < token.start)
    {
      line += 1;
      start = end + 1;
      end = text.indexOf('\n', start);
    }

    if (token.kind === 'comment')
    {
      const match = /^\/\/\s*strength:\s*loose:(.*)/u.exec(token.text);

      if (match?.[1] !== undefined && text.slice(start, token.start).trim() === '')
      {
        reason = match[1].trim();
      }

      continue;
    }

    if (token.kind === 'gap' || reason === null)
    {
      continue;
    }

    if (functionLine !== null)
    {
      if (token.kind === 'word')
      {
        marks.set(functionLine, { name: token.text, reason: reason });
      }

      functionLine = null;
      reason = null;
    }
    else if (isCodeToken(token, 'fn'))
    {
      functionLine = line;
    }
    else if (isCodeToken(token, '{', '}', ';'))
    {
      reason = null;
    }
  }

  return marks;
};

// Never add a reason the compiler did not give. Two declarations can even have the same line.
export const keepOwnStrengthMarks = (functions: FunctionStrength[], sources: Map<string, string>): FunctionStrength[] =>
{
  const byPath = new Map<string, Map<number, Mark>>();

  for (const [path, text] of sources)
  {
    byPath.set(path, indexMarks(path, text));
  }

  return functions.map((entry) =>
  {
    if (entry.markedLoose === null)
    {
      return entry;
    }

    const mark = byPath.get(entry.place.path)?.get(entry.place.line);
    const name = entry.name.split('::').at(-1);

    return mark?.reason === entry.markedLoose && mark.name === name ? entry : { ...entry, markedLoose: null };
  });
};

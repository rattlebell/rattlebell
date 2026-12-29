import { quoteForeignLine, toShortLine } from './foreign-text.ts';
import { parseJsonText } from './json-text.ts';

export const stripByteOrderMark = (text: string): string => text.replace(/^\uFEFF/u, '');

// Only after JSON.parse has accepted the text. A colon outside a string always follows a key. Match each whole
// string so braces and colons in its contents never change the object we are looking at.
const tokens = /"(?:[^"\\]|\\.)*"|[{}:]|\r\n?|\n/gu;

// JSON.parse keeps the last value alone. Walk the original text to find the first key that would lose a value.
export const findRepeatedJsonKey = (text: string): string | null =>
{
  const objects: Map<string, number>[] = [];
  let line = 1;
  let keyLine = 1;
  let keyText = '';

  for (const [token] of text.matchAll(tokens))
  {
    switch (token)
    {
      case '{':
        objects.push(new Map());
        break;
      case '}':
        objects.pop();
        break;
      case '\r':
      case '\n':
      case '\r\n':
        line += 1;
        break;
      case ':':
      {
        const keys = objects.at(-1);
        // Different spellings of the same key, such as a letter and its Unicode escape, name one field.
        const key = parseJsonText(keyText);

        if (keys !== undefined && typeof key === 'string')
        {
          const firstLine = keys.get(key);

          if (firstLine !== undefined)
          {
            const place = firstLine === keyLine ? `twice on line ${keyLine}` : `on lines ${firstLine} and ${keyLine}`;

            return `the key ${quoteForeignLine(toShortLine(key))} appears ${place}`;
          }

          keys.set(key, keyLine);
        }
        break;
      }
      default:
        keyText = token;
        keyLine = line;
    }
  }

  return null;
};

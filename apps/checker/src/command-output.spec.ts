import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { describe, expect, it } from 'vitest';

import type { CommandOutput } from './command-output.ts';

import { buildCheckOutput, dependencyEntry } from './check-answer.fixtures.ts';
import { parseCommandOutput } from './command-output.ts';

const parseSpecOutput = (stdoutLines: string[] | null): CommandOutput<unknown> =>
{
  return parseCommandOutput({
    stdoutLines: stdoutLines,
    commandText: 'bell check',
    schema: checkCommandJsonDocumentSchema,
  });
};

describe('parseCommandOutput', () =>
{
  it('parses the one line of a command under --json', () =>
  {
    const document = buildCheckOutput([dependencyEntry]);

    expect(parseSpecOutput([JSON.stringify(document)])).toEqual({ kind: 'parsed', document: document });
  });

  it.each<{ title: string; stdoutLines: string[] | null; reason: string; }>([
    {
      title: 'a stdout past the bound',
      stdoutLines: null,
      reason: 'bell check wrote more to stdout than the runner reads',
    },
    { title: 'no line', stdoutLines: [], reason: 'bell check wrote 0 lines to stdout, not one' },
    {
      title: 'two lines',
      stdoutLines: ['{"ok":true}', '{"ok":true}'],
      reason: 'bell check wrote 2 lines to stdout, not one',
    },
    { title: 'a line that is not JSON', stdoutLines: ['{"ok":'], reason: 'the stdout line of bell check is not JSON' },
    {
      title: 'JSON of another shape',
      stdoutLines: ['{"ok":true,"result":{}}'],
      reason: 'the stdout line of bell check is not the JSON of bell check',
    },
  ])('answers unreadable for $title', (testCase) =>
  {
    expect(parseSpecOutput(testCase.stdoutLines)).toEqual({ kind: 'unreadable', reason: testCase.reason });
  });
});

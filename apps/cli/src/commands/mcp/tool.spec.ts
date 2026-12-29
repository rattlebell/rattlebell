import type { BellResult } from '@rattlebell/contract/errors';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { Tool } from './tool.ts';

import { getSpecValue } from '../../testing/bell-result.ts';
import { buildSpecCommandContext } from '../../testing/dependency-commands.ts';
import { defineTool } from './tool.ts';

type SpecResult = {
  text: string;
  entries: { id: string; }[];
};

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const defineSpecTool = (hasList: boolean): Tool =>
{
  return defineTool({
    name: 'spec_tool',
    title: 'A tool of the spec',
    description: 'Answers its input.',
    annotations: annotations,
    input: { text: z.string() },
    takesTurn: false,
    plan: {
      trustedKeys: ['text'],
      list: hasList ? { key: 'entries', trustedKeys: ['id'], maxCount: 5, hint: 'Ask for less.' } : null,
      wholeHint: 'Read it.',
    },
    run: (input): Promise<BellResult<SpecResult>> =>
    {
      return Promise.resolve({ success: true, value: { text: input.text, entries: [] } });
    },
  });
};

describe('defineTool', () =>
{
  it('adds the folder and the start to the fields of a tool with a list', () =>
  {
    const input = { text: 'a', folder: 'packages/app', start: 50 };

    expect(defineSpecTool(true).inputSchema.parse(input)).toEqual(input);
  });

  it('takes no start for a tool without a list', () =>
  {
    const { inputSchema } = defineSpecTool(false);

    expect(inputSchema.safeParse({ text: 'a', folder: '.' }).success).toBe(true);
    expect(inputSchema.safeParse({ text: 'a', start: 0 }).success).toBe(false);
  });

  it.each([
    { title: 'a key the tool does not name', input: { text: 'a', other: true } },
    { title: 'a call without a field of the tool', input: {} },
    { title: 'a negative start', input: { text: 'a', start: -1 } },
    { title: 'a start between two entries', input: { text: 'a', start: 1.5 } },
  ])('refuses $title', ({ input }) =>
  {
    expect(defineSpecTool(true).inputSchema.safeParse(input).success).toBe(false);
  });

  it('hands the fields of the tool to its run', async () =>
  {
    const tool = defineSpecTool(true);
    const outcome = await tool.run(tool.inputSchema.parse({ text: 'a' }), buildSpecCommandContext());

    expect(getSpecValue(outcome)).toEqual({ text: 'a', entries: [] });
  });
});

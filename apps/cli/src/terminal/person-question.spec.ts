import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readPersonLine } from './person-question.ts';

const buildInput = (chunks: (Buffer | string)[], isEnded: boolean): PassThrough =>
{
  const input = new PassThrough();

  for (const chunk of chunks)
  {
    input.write(chunk);
  }

  if (isEnded)
  {
    input.end();
  }

  return input;
};

const umlautBytes = Buffer.from('\u00fc\n', 'utf8');

describe('readPersonLine', () =>
{
  it.each([
    { title: 'a line', chunks: ['yes\n'], isEnded: false, answer: 'yes' },
    { title: 'a line that ends with a carriage return too', chunks: ['yes\r\n'], isEnded: false, answer: 'yes' },
    { title: 'a line with blanks around it', chunks: [' yes \n'], isEnded: false, answer: ' yes ' },
    { title: 'an empty line', chunks: ['\n'], isEnded: false, answer: '' },
    { title: 'a line in several chunks', chunks: ['y', 'es', '\n'], isEnded: false, answer: 'yes' },
    {
      title: 'a character cut in two chunks',
      chunks: [umlautBytes.subarray(0, 1), umlautBytes.subarray(1)],
      isEnded: false,
      answer: '\u00fc',
    },
    { title: 'an input that ends at once', chunks: [], isEnded: true, answer: '' },
    { title: 'an input that ends after some text', chunks: ['yes'], isEnded: true, answer: '' },
  ])('answers "$answer" for $title', async (testCase) =>
  {
    expect(await readPersonLine(buildInput(testCase.chunks, testCase.isEnded))).toBe(testCase.answer);
  });

  it('answers a second question from the rest of one chunk, and the empty text once the input ended', async () =>
  {
    const input = buildInput(['first\nsecond\n'], true);

    expect(await readPersonLine(input)).toBe('first');
    expect(await readPersonLine(input)).toBe('second');
    expect(await readPersonLine(input)).toBe('');
    expect(await readPersonLine(input)).toBe('');
  });

  it('answers a second question from a line typed after the first answer', async () =>
  {
    const input = buildInput(['first\n'], false);

    expect(await readPersonLine(input)).toBe('first');

    const second = readPersonLine(input);
    input.write('second\n');

    expect(await second).toBe('second');
  });

  it('leaves the input paused and without a listener of its own after the answer', async () =>
  {
    const input = buildInput([], false);
    const listenerCounts = (): number[] => ['data', 'end', 'close', 'error'].map((name) => input.listenerCount(name));
    const before = listenerCounts();
    const answer = readPersonLine(input);
    input.write('yes\n');
    await answer;

    expect(input.isPaused()).toBe(true);
    expect(listenerCounts()).toEqual(before);
  });

  it('fails when the input fails', async () =>
  {
    const input = buildInput([], false);
    const answer = readPersonLine(input);
    input.destroy(new Error('The terminal is gone.'));

    await expect(answer).rejects.toThrow('The terminal is gone.');
  });
});

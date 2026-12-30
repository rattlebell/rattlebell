import { describe, expect, it } from 'vitest';

import { listBarParts, parseAsideProse, parseProse, shouldShowDetail, toStepCommand } from './blocks.ts';

describe('toStepCommand', () =>
{
  it('cuts the name of the program off a whole call, and keeps the rest of it', () =>
  {
    expect(toStepCommand('bell update --latest @acme/http json')).toBe('update --latest @acme/http json');
  });

  it('refuses a text that is no call of bell, rather than cutting it', () =>
  {
    expect(() => toStepCommand('npm update')).toThrow('this one is not: npm update');
  });
});

describe('shouldShowDetail', () =>
{
  it.each(
    [
      { form: 'person', isVerbose: false, isShown: false },
      { form: 'person', isVerbose: true, isShown: true },
      { form: 'plain', isVerbose: false, isShown: true },
      { form: 'plain', isVerbose: true, isShown: true },
    ] as const,
  )('answers $isShown for the form $form with isVerbose $isVerbose', ({ form, isVerbose, isShown }) =>
  {
    expect(shouldShowDetail({ form: form, isVerbose: isVerbose, platform: 'linux' })).toBe(isShown);
  });
});

describe('listBarParts', () =>
{
  it('lists the parts in the order of the table, and none that counts nothing', () =>
  {
    const counts = { won: 2, drawn: 0, lost: 1 };
    const parts = listBarParts({
      won: { role: 'done', label: 'won' },
      drawn: { role: 'aside', label: 'drawn' },
      lost: { role: 'broken', label: 'lost' },
    }, (state) => counts[state]);

    expect(parts).toEqual([
      { role: 'done', label: 'won', count: 2 },
      { role: 'broken', label: 'lost', count: 1 },
    ]);
  });
});

describe('parseProse', () =>
{
  it('reads what stands in backticks as something to type, and a call of bell as a command', () =>
  {
    expect(parseProse('Wait until `docker version` answers, then run `bell build` again.')).toEqual([
      { role: 'content', text: 'Wait until ' },
      { role: 'input', text: 'docker version' },
      { role: 'content', text: ' answers, then run ' },
      { role: 'command', words: 'build' },
      { role: 'content', text: ' again.' },
    ]);
  });

  it('keeps an opening backtick that nothing closes', () =>
  {
    expect(parseProse('Run `bell build` or `bell')).toEqual([
      { role: 'content', text: 'Run ' },
      { role: 'command', words: 'build' },
      { role: 'content', text: ' or ' },
      { role: 'content', text: '`bell' },
    ]);
  });
});

describe('parseAsideProse', () =>
{
  it('turns the words around a command into a side matter', () =>
  {
    expect(parseAsideProse('Run `bell login`.')).toEqual([
      { role: 'aside', text: 'Run ' },
      { role: 'command', words: 'login' },
      { role: 'aside', text: '.' },
    ]);
  });
});

import { describe, expect, it } from 'vitest';

import { parseAsideProse, parseProse } from './blocks.ts';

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

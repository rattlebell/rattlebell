import { describe, expect, it } from 'vitest';

import { findClosestName } from './closest-name.ts';

const names = ['init', 'install', 'build', 'publish', 'unpublish', 'toolchain install', 'toolchain ls', 'store prune'];

describe('findClosestName', () =>
{
  it.each([
    { mistyped: 'instal', closest: 'install' },
    { mistyped: 'biuld', closest: 'build' },
    { mistyped: 'publsh', closest: 'publish' },
    { mistyped: 'toolchain lst', closest: 'toolchain ls' },
    { mistyped: 'store', closest: 'store prune' },
    { mistyped: 'toolchan', closest: 'toolchain install' },
  ])('answers $closest for $mistyped', (example) =>
  {
    expect(findClosestName(example.mistyped, names)).toBe(example.closest);
  });

  it.each(['frobnicate', 'x'])('answers nothing for %s, which no name is close to', (mistyped) =>
  {
    expect(findClosestName(mistyped, names)).toBeNull();
  });

  it('answers nothing where there is no name', () =>
  {
    expect(findClosestName('build', [])).toBeNull();
  });

  it.each([
    { mistyped: 'abcd', choices: ['cd', 'ab'], closest: 'cd' },
    { mistyped: 'abcd', choices: ['ab', 'abce', 'abcf'], closest: 'abce' },
    { mistyped: 'ship', choices: ['shim', 'ship it', 'ship'], closest: 'ship it' },
    { mistyped: 'toolchain l', choices: ['toolchain install', 'toolchain ls'], closest: 'toolchain ls' },
    { mistyped: 'ab', choices: ['ba'], closest: null },
    { mistyped: 'α𐌰b', choices: ['αb', 'α𐌰c'], closest: 'αb' },
    { mistyped: 'é', choices: ['e', 'ê'], closest: 'e' },
    { mistyped: '', choices: ['add', ''], closest: '' },
  ])('keeps the first closest match to $mistyped within the limit', ({ mistyped, choices, closest }) =>
  {
    expect(findClosestName(mistyped, choices)).toBe(closest);
  });
});

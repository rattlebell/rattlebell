import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { findVisibilityRefusal, parseVisibilityOptions } from './publish-visibility.ts';

const scopedName = packageNameSchema.parse('acme__billing');
const flatName = packageNameSchema.parse('billing');

describe('parseVisibilityOptions', () =>
{
  it.each([
    { options: { private: false, public: false }, name: scopedName, visibility: null },
    { options: { private: true, public: false }, name: scopedName, visibility: 'private' },
    { options: { private: false, public: true }, name: scopedName, visibility: 'public' },
    { options: { private: false, public: true }, name: flatName, visibility: 'public' },
  ])('reads $options for $name as $visibility', ({ options, name, visibility }) =>
  {
    expect(parseVisibilityOptions({ options: options, name: name })).toEqual({ success: true, value: visibility });
  });

  it('refuses both flags together', () =>
  {
    const error = getSpecError(parseVisibilityOptions({ options: { private: true, public: true }, name: scopedName }));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toBe('bell publish takes --private or --public, not both.');
  });

  it('refuses --private for a name without a scope', () =>
  {
    const error = getSpecError(parseVisibilityOptions({ options: { private: true, public: false }, name: flatName }));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('but billing has none');
    expect(error.fix).toContain('acme__billing');
  });
});

describe('findVisibilityRefusal', () =>
{
  it.each(
    [
      { asked: null, answered: null },
      { asked: null, answered: 'public' },
      { asked: null, answered: 'private' },
      { asked: 'public', answered: null },
      { asked: 'public', answered: 'public' },
      { asked: 'private', answered: 'private' },
    ] as const,
  )('takes the answer $answered for a call that asks $asked', (answer) =>
  {
    expect(findVisibilityRefusal(answer)).toBeNull();
  });

  it.each(
    [
      { asked: 'private', answered: null, readers: 'everybody' },
      { asked: 'private', answered: 'public', readers: 'everybody' },
      { asked: 'public', answered: 'private', readers: 'the readers of its scope alone' },
    ] as const,
  )('refuses the answer $answered for a call that asks $asked', ({ asked, answered, readers }) =>
  {
    const refusal = findVisibilityRefusal({ asked: asked, answered: answered });

    expect(refusal?.code).toBe('not-implemented');
    expect(refusal?.message).toBe(
      `The call asks for a ${asked} package, but the registry would publish it for ${readers}. Nothing was uploaded.`,
    );
    expect(refusal?.fix).toContain('bell publish --private');
  });
});

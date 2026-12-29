import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bellErrorStatus } from '@rattlebell/contract/errors';
import { describe, expect, it } from 'vitest';

describe('docs/errors.md', () =>
{
  it('gives every error code an explanation of its own below the status table', async () =>
  {
    const page = await readFile(join(import.meta.dirname, '..', 'errors.md'), 'utf8');
    const [, explanations = ''] = page.split('<!-- bell:error-codes -->');

    // A code can have separate explanations for different commands. A mention in another entry
    // alone leaves the reader without a way out.
    const entries = explanations.matchAll(/^- `([a-z-]+)`:? \S.+$/gmu);
    const described = new Set(Array.from(entries, (entry) => entry[1]));

    expect([...described].toSorted()).toEqual(Object.keys(bellErrorStatus).toSorted());
  });
});

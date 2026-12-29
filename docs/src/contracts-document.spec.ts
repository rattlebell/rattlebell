import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { contractsDocumentReadingSchema } from '@rattlebell/contract/contracts-document';
import { scoredDimensions } from '@rattlebell/contract/package-scores';
import { describe, expect, it } from 'vitest';

import { listSchemaKeys } from './schema-keys.fixtures.ts';

const page = await readFile(join(import.meta.dirname, '..', 'contracts-document.md'), 'utf8');
const answerKeys = listSchemaKeys(contractsDocumentReadingSchema.toJSONSchema({ io: 'input' }));

describe('docs/contracts-document.md', () =>
{
  it('is held for the keys of a list and of a union too', () =>
  {
    expect(answerKeys.map((key) => key.path)).toEqual(expect.arrayContaining([
      'state',
      'functions.owner.trait',
      'functions.findings.counterexample.values.value',
      'types.variants.fields.type.written',
    ]));
  });

  it.each([...new Set(answerKeys.map((key) => key.name))])('names the field %s', (name) =>
  {
    expect(page).toContain(`\`${name}\``);
  });

  it.each(scoredDimensions)('names the claim %s', (claim) =>
  {
    expect(page).toContain(`\`${claim}\``);
  });

  it('shows an answer that the contract reads as it stands', () =>
  {
    const [, exampleText = ''] = /```json\n(.*?)\n```/su.exec(page) ?? [];
    const example: unknown = JSON.parse(exampleText);

    expect(contractsDocumentReadingSchema.parse(example)).toEqual(example);
  });
});

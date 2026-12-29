import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { capabilitySchema, unknownCapabilityReasonSchema } from '@rattlebell/contract/capabilities';
import { contractsDocumentReadingSchema } from '@rattlebell/contract/contracts-document';
import { scoredDimensions } from '@rattlebell/contract/package-scores';
import { versionCapabilitiesSchema } from '@rattlebell/contract/version-capabilities';
import { describe, expect, it } from 'vitest';

import { listSchemaKeys } from './schema-keys.fixtures.ts';

// Each page that describes the answer of a route for whoever writes a tool. The first JSON block of the page is an
// example of the answer.
describe.each([
  {
    page: 'contracts-document.md',
    schema: contractsDocumentReadingSchema,
    nestedKeyPaths: [
      'functions.owner.trait',
      'functions.findings.counterexample.values.value',
      'types.variants.fields.type.written',
    ],
    values: scoredDimensions,
  },
  {
    page: 'capabilities.md',
    schema: versionCapabilitiesSchema,
    nestedKeyPaths: ['own.functions.place.line', 'own.reason', 'throughDependencies.unknownPackages'],
    values: [...capabilitySchema.options, ...unknownCapabilityReasonSchema.options],
  },
])('docs/$page', async (answer) =>
{
  const text = await readFile(join(import.meta.dirname, '..', answer.page), 'utf8');
  const answerKeys = listSchemaKeys(answer.schema.toJSONSchema({ io: 'input' }));

  it('is held for the keys of a list and of a union too', () =>
  {
    expect(answerKeys.map((key) => key.path)).toEqual(expect.arrayContaining(['state', ...answer.nestedKeyPaths]));
  });

  it.each([...new Set(answerKeys.map((key) => key.name))])('names the field %s', (name) =>
  {
    expect(text).toContain(`\`${name}\``);
  });

  it.each(answer.values)('names the value %s', (value) =>
  {
    expect(text).toContain(`\`${value}\``);
  });

  it('shows an answer that the contract reads as it stands', () =>
  {
    const [, exampleText = ''] = /```json\n(.*?)\n```/su.exec(text) ?? [];
    const example: unknown = JSON.parse(exampleText);

    expect(answer.schema.parse(example)).toEqual(example);
  });
});

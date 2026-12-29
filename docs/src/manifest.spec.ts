import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import manifestJsonSchema from '@rattlebell/contract/schema/rattlebell.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';

import { listSchemaKeys } from './schema-keys.fixtures.ts';

const describedKeys = listSchemaKeys(manifestJsonSchema);

// The section of the page has the name of a top-level key.
const loadKeySection = async (sectionName: string): Promise<string> =>
{
  const page = await readFile(join(import.meta.dirname, '..', 'manifest.md'), 'utf8');
  const [, section] = page.split(`\n### ${sectionName}\n`);

  if (section === undefined)
  {
    throw new Error(`docs/manifest.md has no section ${sectionName}.`);
  }

  return section.split(/\n##+ /u)[0] ?? '';
};

describe('docs/manifest.md', () =>
{
  it('is held for the nested keys too', () =>
  {
    expect(describedKeys.map((key) => key.path)).toEqual(expect.arrayContaining([
      'proof.proved',
      'proof.unprovedModules',
      'proof.axioms',
      'dependencies.path',
      'dependencies.version',
    ]));
  });

  it.each(describedKeys)('holds the description an editor shows for $path, word for word', async (key) =>
  {
    expect(key.description).not.toBeNull();
    expect(await loadKeySection(key.rootName)).toContain(key.description);
  });
});

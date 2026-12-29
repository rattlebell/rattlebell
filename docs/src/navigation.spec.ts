import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { describe, expect, it } from 'vitest';

import { docNavigation } from './navigation.ts';

const DOC_FILE_EXTENSION = '.md';
const docsDirectory = join(import.meta.dirname, '..');
const skillPath = join(docsDirectory, '../plugins/rattlebell/skills/rattlebell/SKILL.md');

const navigationSlugs = docNavigation.flatMap((group) => group.slugs);

const loadDocFileSlugs = async (): Promise<string[]> =>
{
  const fileNames = await readdir(docsDirectory);

  return fileNames
    .filter((fileName) => fileName.endsWith(DOC_FILE_EXTENSION))
    .map((fileName) => fileName.slice(0, -DOC_FILE_EXTENSION.length));
};

describe('the docs navigation', () =>
{
  it('names every page of the folder docs exactly once', async () =>
  {
    const fileSlugs = await loadDocFileSlugs();
    const missing = fileSlugs.filter((slug) => !navigationSlugs.includes(slug));
    const repeated = navigationSlugs.filter((slug, index) => navigationSlugs.indexOf(slug) !== index);

    expect({ missing: missing, repeated: repeated }).toEqual({ missing: [], repeated: [] });
  });

  it('names no slug without its page in the folder docs', async () =>
  {
    const fileSlugs = await loadDocFileSlugs();

    expect(navigationSlugs.filter((slug) => !fileSlugs.includes(slug))).toEqual([]);
  });

  it('names every page the skill of the plugin of Claude Code links to', async () =>
  {
    const skill = await readFile(skillPath, 'utf8');
    const linkedSlugs = skill.split(`${PRODUCTION_ORIGIN}/docs/`).slice(1).map((rest) => rest.split(/[)#\s]/u)[0]);

    expect(linkedSlugs).not.toEqual([]);
    expect(navigationSlugs).toEqual(expect.arrayContaining(linkedSlugs));
  });
});

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ProjectScaffold } from './project-scaffold.ts';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { crateRootFileNames } from '@rattlebell/proof-system/proof-project';

import { buildProjectScaffold } from './project-scaffold.ts';

const CI_DOC_PATH = join(import.meta.dirname, '../../../../docs/ci.md');

const name = packageNameSchema.parse('acme__thing');
const crateKinds = ['library', 'program'] as const;

const getContent = (scaffold: ProjectScaffold, path: string): string | undefined =>
{
  return scaffold.otherFiles.find((file) => file.path === path)?.content;
};

describe('buildProjectScaffold', () =>
{
  it.each(crateKinds)('names the first root file of a %s and the same other files for each kind', (kind) =>
  {
    const scaffold = buildProjectScaffold({ name: name, kind: kind });

    expect(scaffold.rootFile.path).toBe(`src/${crateRootFileNames[kind][0]}`);
    expect(scaffold.otherFiles.map((file) => file.path)).toEqual([
      '.gitignore',
      'README.md',
      'AGENTS.md',
      '.github/workflows/package.yml',
      'proofs/Lib.antt',
    ]);
  });

  it('holds the last workflow of docs/ci.md byte for byte', async () =>
  {
    const text = await readFile(CI_DOC_PATH, 'utf8');
    const workflows = [...text.matchAll(/^```yaml\n(.*?)^```$/gmsu)].map((match) => match[1]);

    expect(getContent(buildProjectScaffold({ name: name, kind: 'library' }), '.github/workflows/package.yml'))
      .toBe(workflows.at(-1));
  });

  it('titles the README with the name a person types', () =>
  {
    expect(getContent(buildProjectScaffold({ name: name, kind: 'library' }), 'README.md'))
      .toMatch(/^# @acme\/thing\n/u);
  });

  it.each(['README.md', 'AGENTS.md'])('names bell run in the %s of a program alone', (path) =>
  {
    expect(getContent(buildProjectScaffold({ name: name, kind: 'program' }), path)).toContain('bell run');
    expect(getContent(buildProjectScaffold({ name: name, kind: 'library' }), path)).not.toContain('bell run');
  });

  it.each(['README.md', 'AGENTS.md'])('names in the %s only commands bell has', (path) =>
  {
    const content = getContent(buildProjectScaffold({ name: name, kind: 'program' }), path) ?? '';
    const commandNames = [...content.matchAll(/\bbell ([a-z]+)/gu)].map((match) => match[1]);

    expect(commandNames).not.toEqual([]);
    expect(Object.keys(commandCatalogue)).toEqual(expect.arrayContaining(commandNames));
  });
});

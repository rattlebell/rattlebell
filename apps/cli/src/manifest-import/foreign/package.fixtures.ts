import { rangeSchema } from '@rattlebell/contract/versions';

import type { ForeignDependency, ForeignFile, ForeignPackage } from './package.ts';

export const buildForeignFile = (path: string, text: string, currentFolderPath = ''): ForeignFile =>
{
  return { path: path, text: text, currentFolderPath: currentFolderPath };
};

export const buildForeignPackage = (fields: Partial<ForeignPackage> = {}): ForeignPackage =>
{
  return {
    tool: 'maraca',
    crateName: 'demo',
    version: '1.2.0',
    description: 'A demo.',
    license: 'MIT',
    repository: 'https://github.com/acme/demo',
    readme: 'README.md',
    keywords: ['bits'],
    root: { kind: 'sought', paths: ['src/lib.rt', 'src/lib.rs', 'lib.rt'] },
    dependencies: [],
    libraryCrateNames: [],
    otherCrates: [],
    foreignKeys: [],
    unreadParts: [],
    decisions: [],
    ...fields,
  };
};

export const buildForeignDependency = (fields: Partial<ForeignDependency> = {}): ForeignDependency =>
{
  return {
    crateName: 'bits',
    requirement: '1.0.0',
    range: rangeSchema.parse('^1.0.0'),
    source: { kind: 'unnamed' },
    ...fields,
  };
};

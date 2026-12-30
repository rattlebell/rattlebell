import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { expect, it } from 'vitest';

import manifest from '../package.json' with { type: 'json' };
import { bellCommandKinds } from './core/bell-command.ts';
import { settingNames } from './core/setting-names.ts';

const { commands, configuration, jsonValidation } = manifest.contributes;

it('gives the registry of bell as the default address', () =>
{
  expect(configuration.properties['rattlebell.registry'].default).toBe(DEFAULT_REGISTRY_URL);
});

// Open VSX takes a prerelease such as 0.2.0-beta.1, which the Marketplace refuses, so the two stores would differ.
it('has a version both stores take', () =>
{
  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/u);
});

it('puts the schema on the file name of the manifest', () =>
{
  expect(jsonValidation.map((entry) => entry.fileMatch)).toEqual([MANIFEST_FILE_NAME]);
});

it('contributes each command the extension registers', () =>
{
  expect(commands.map((entry) => entry.command).toSorted())
    .toEqual(bellCommandKinds.map((kind) => `rattlebell.${kind}`).toSorted());
  expect(commands.every((entry) => entry.enablement === 'isWorkspaceTrusted')).toBe(true);
});

it('contributes each setting the extension reads', () =>
{
  expect(Object.keys(configuration.properties).toSorted()).toEqual(Object.values(settingNames).toSorted());
});

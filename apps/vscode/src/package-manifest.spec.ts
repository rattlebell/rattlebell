import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { compilerTargets } from '@rattlebell/contract/compiler-targets';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { expect, it } from 'vitest';

import manifest from '../package.json' with { type: 'json' };
import {
  bellCommandKinds,
  DISCOVER_TESTS_COMMAND,
  FORMAT_DOCUMENT_COMMAND,
  MUTATE_FILE_COMMAND,
  problemCommands,
  PROJECT_TASK_TYPE,
} from './core/bell-command.ts';
import { projectTaskActions } from './core/project-task.ts';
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
    .toEqual(
      [
        ...bellCommandKinds.map((kind) => `rattlebell.${kind}`),
        DISCOVER_TESTS_COMMAND,
        FORMAT_DOCUMENT_COMMAND,
        MUTATE_FILE_COMMAND,
        ...problemCommands.map(({ id }) => id),
      ]
        .toSorted(),
    );
  expect(commands.every((entry) => entry.enablement === 'isWorkspaceTrusted')).toBe(true);
});

it('keeps compiler errors apart from proof and lint findings', () =>
{
  const id = 'rattlebell.checkSources';

  expect(problemCommands).toContainEqual({ id: id, command: 'build --check', collection: 'sources' });
  expect(commands.find((entry) => entry.command === id)?.title).toContain('bell build --check');
});

it('keeps contract coverage separate from a proof and from contract strength', () =>
{
  const id = 'rattlebell.contractCoverage';

  expect(problemCommands).toContainEqual({ id: id, command: 'docs --contract-coverage', collection: 'coverage' });
  expect(commands.find((entry) => entry.command === id)).toMatchObject({
    title: 'Show missing and incomplete contracts in Problems (bell docs)',
    enablement: 'isWorkspaceTrusted',
  });
});

it('keeps the changes a proof accepts apart from the proof itself', () =>
{
  const id = 'rattlebell.mutateProjects';

  expect(problemCommands).toContainEqual({ id: id, command: 'mutate', collection: 'mutation' });
  expect(commands.find((entry) => entry.command === id)).toMatchObject({
    title: 'Show changes the proof accepts in Problems (bell mutate)',
    enablement: 'isWorkspaceTrusted',
  });
});

it('contributes each setting the extension reads', () =>
{
  expect(Object.keys(configuration.properties).toSorted()).toEqual(Object.values(settingNames).toSorted());
  expect(configuration.properties[settingNames.sourceCheckTarget]).toMatchObject({
    type: 'string',
    scope: 'machine',
    default: 'x86_64-linux',
    enum: compilerTargets,
  });
  expect(configuration.properties[settingNames.macCompilerPath]).toMatchObject({
    type: 'string',
    scope: 'machine',
    default: '',
  });
});

// VS Code derives the activation event onTaskType from this definition, so activationEvents does not list it.
it('declares each option of a project task the extension reads', () =>
{
  expect(manifest.contributes.taskDefinitions).toMatchObject([{
    type: PROJECT_TASK_TYPE,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: projectTaskActions },
      bin: { type: 'string' },
      target: { type: 'string', enum: compilerTargets },
      release: { type: 'boolean' },
    },
    when: 'processExecutionSupported && isWorkspaceTrusted',
  }]);
});

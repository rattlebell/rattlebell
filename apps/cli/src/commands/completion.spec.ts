import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { COMPLETION_SHELLS, globalCommandOptions } from '@rattlebell/contract/commands';
import { buildLockfileDocument } from '@rattlebell/contract/lockfile';

import type { CommandEntry } from '../command.ts';
import type { CompletionResult } from './completion.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { buildRecordingSpecContext } from '../testing/command-context.ts';
import { buildLockedRegistryPackage, buildSpecLockfile, buildSpecManifest } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildCompletionCommand } from './completion.ts';
import { commands } from './index.ts';

const runCompletion = (
  getCommands: () => CommandEntry[],
  positionals: string[],
): Promise<BellResult<CompletionResult>> =>
{
  const run = buildRecordingSpecContext({ cwd: '/project', answers: [] });

  return buildCompletionCommand(getCommands).run({ options: { list: null }, positionals: positionals }, run.context);
};

describe('completionCommand', () =>
{
  it('can print the script and complete names with the working folder alone', async () =>
  {
    const cwd = await createTemporaryFolder();
    await writeFile(
      join(cwd, 'rattlebell.json'),
      JSON.stringify({
        name: 'project',
        description: 'A project.',
        version: '0.1.0',
        license: 'MIT',
        scripts: { verify: 'bell check' },
        dependencies: { acme__file_path: '^1.0.0' },
      }),
    );

    const run = (...args: string[]) =>
      runSpecBell({
        argv: ['completion', ...args],
        commandEntries: commands,
        getWorkingFolder: () => cwd,
        buildContext: () => Promise.reject(new Error('Shell completion opened the full command context.')),
      });

    expect(await run('--list', 'scripts')).toEqual({ exitStatus: 0, stdout: 'verify\n', stderr: '' });
    expect(await run('--list', 'run')).toEqual({ exitStatus: 0, stdout: 'verify\n', stderr: '' });
    expect(await run('--list', 'run-programs')).toEqual({ exitStatus: 0, stdout: '', stderr: '' });
    expect(await run('--list', 'packages')).toEqual({ exitStatus: 0, stdout: '@acme/file_path\n', stderr: '' });
    expect(await run('--list', 'dependencies')).toEqual({ exitStatus: 0, stdout: '@acme/file_path\n', stderr: '' });
    expect(await run('--list', 'programs')).toEqual({ exitStatus: 0, stdout: '', stderr: '' });
    expect(await run('--list', 'tests')).toEqual({ exitStatus: 0, stdout: '', stderr: '' });
    expect((await run('fish')).stdout).toContain('--arguments mutate');
    expect((await run('--list', 'unknown')).exitStatus).toBe(1);
    expect((await run('--list', 'scripts', '--registry', 'no-url')).exitStatus).toBe(1);
  });

  it('completes reachable names for tree and why, keeping packages direct even with a lockfile', async () =>
  {
    const root = await createTemporaryFolder();
    const cwd = join(root, 'src');
    await mkdir(cwd);
    const manifest = buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { io: '1.0.0' } });
    const lockfile = buildSpecLockfile({
      json: buildLockedRegistryPackage('json', '1.0.0', ['acme__text', 'missing']),
      io: buildLockedRegistryPackage('io', '1.0.0', ['acme__text']),
      acme__text: buildLockedRegistryPackage('acme__text', '1.0.0', ['json']),
      stale: buildLockedRegistryPackage('stale', '1.0.0'),
    });
    await writeFile(join(root, 'rattlebell.json'), JSON.stringify(manifest));
    await writeFile(join(root, 'rattlebell.lock'), JSON.stringify(buildLockfileDocument(lockfile)));
    const run = (list: string) =>
      runSpecBell({
        argv: ['completion', '--list', list],
        commandEntries: commands,
        getWorkingFolder: () => cwd,
        buildContext: () => Promise.reject(new Error('Shell completion opened the full command context.')),
      });

    expect(await run('dependencies')).toEqual({
      exitStatus: 0,
      stdout: '@acme/text\nio\njson\nmissing\n',
      stderr: '',
    });
    const direct = { exitStatus: 0, stdout: 'io\njson\n', stderr: '' };
    expect(await run('packages')).toEqual(direct);
    await writeFile(join(root, 'rattlebell.lock'), '{');
    expect(await run('dependencies')).toEqual(direct);
    expect(await run('packages')).toEqual(direct);
  });

  it('prints the script of the shell for the table it reads when it runs', async () =>
  {
    let table: CommandEntry[] = [];
    const command = buildCompletionCommand(() => table);
    const run = buildRecordingSpecContext({ cwd: '/project', answers: [] });
    table = commands;

    const outcome = await command.run({ options: { list: null }, positionals: ['zsh'] }, run.context);
    const script = formatCompletionScript({ shell: 'zsh', commands: commands, globalOptions: globalCommandOptions });

    expect(outcome).toEqual({ success: true, value: { shell: 'zsh', script: script } });
    expect(run.requestedUrls).toEqual([]);
  });

  it('completes bell completion itself from the table of bell', async () =>
  {
    const outcome = await runCompletion(() => commands, ['fish']);

    expect(outcome.success && 'script' in outcome.value && outcome.value.script).toContain('--arguments completion');
  });

  it('lists only local names in the nearest project without running a script or querying a registry', async () =>
  {
    const directory = await createTemporaryFolder();
    const cwd = join(directory, 'src');
    const spec = buildRecordingSpecContext({ cwd: cwd, answers: [] });
    const command = buildCompletionCommand(() => commands);

    await mkdir(cwd);
    for (
      const path of [
        'src/main.rt',
        'bins/serve/src/main.rt',
        'bins/worker/src/main.rs',
        'bins/Bad-Name/src/main.rt',
        'bins/notes/main.rt',
        'tests/volume.rt',
        'tests/Extra-Case/main.rt',
        'tests/small.rs',
        'tests/common/mod.rt',
        'tests/invalid name.rt',
        'tests/data/shared/main.rt',
      ]
    )
    {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, '');
    }

    await writeFile(
      join(directory, 'rattlebell.json'),
      JSON.stringify({
        name: 'acme__project',
        root: 'src/main.rt',
        description: 'A project.',
        version: '0.1.0',
        license: 'MIT',
        scripts: { verify: 'bell check', 'test:all': 'bell test', worker: 'bell run --bin worker' },
        dependencies: { acme__file_path: '^1.0.0', text: { path: '../text' } },
        unsafeDependencies: { json: '^2.0.0' },
        failedProofDependencies: { glob: '2.0.1' },
      }),
    );

    for (
      const [list, text] of [
        ['scripts', 'test:all\nverify\nworker\n'],
        ['run', 'project\nserve\ntest:all\nverify\nworker\n'],
        ['run-programs', 'project\nserve\n'],
        [
          'packages',
          '@acme/file_path\nglob\njson\ntext\n',
        ],
        ['programs', 'project\nserve\nworker\n'],
        ['tests', 'Extra-Case\nsmall\nvolume\n'],
      ] as const
    )
    {
      const answer = await command.run({ options: { list: list }, positionals: [] }, spec.context);

      expect(drawSpecResult(command, getSpecValue(answer))).toEqual({ person: text, plain: text });
    }

    await writeFile(join(cwd, 'rattlebell.json'), '{');
    for (const list of ['scripts', 'packages', 'dependencies', 'programs', 'tests', 'run', 'run-programs'])
    {
      const broken = await command.run({ options: { list: list }, positionals: [] }, spec.context);

      expect(drawSpecResult(command, getSpecValue(broken)).plain).toBe('');
    }
    expect(spec.requestedUrls).toEqual([]);
    expect(spec.reportedEvents).toEqual([]);
  });

  it.each([
    { list: 'scripts', positionals: ['bash'] },
    { list: 'unknown', positionals: [] },
  ])('refuses a list of $list with $positionals', async ({ list, positionals }) =>
  {
    const spec = buildRecordingSpecContext({ cwd: '/project', answers: [] });
    const command = buildCompletionCommand(() => commands);
    const result = await command.run({ options: { list: list }, positionals: positionals }, spec.context);

    expect(getSpecError(result).code).toBe('invalid-request');
    expect(spec.requestedUrls).toEqual([]);
  });

  it.each(COMPLETION_SHELLS)('prints the script of %s byte for byte and nothing beside it in both forms', (shell) =>
  {
    const command = buildCompletionCommand(() => commands);
    const script = formatCompletionScript({ shell: shell, commands: commands, globalOptions: globalCommandOptions });

    expect(drawSpecResult(command, { shell: shell, script: script })).toEqual({
      person: `${script}\n`,
      plain: `${script}\n`,
    });
  });

  it.each([
    { positionals: [], given: 'no shell' },
    { positionals: ['tcsh'], given: '"tcsh"' },
    { positionals: ['bash', 'zsh'], given: '"bash zsh"' },
  ])('refuses $given, naming the shells it takes', async (params) =>
  {
    const error = getSpecError(await runCompletion(() => commands, params.positionals));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toBe(`bell completion takes one shell, bash, zsh, or fish, and got ${params.given}.`);
    expect(error.fix).toContain('bell completion <bash|zsh|fish>');
  });
});

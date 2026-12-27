import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { specAppLockfile, specPulledAppLockfile } from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { buildCommand } from './build.ts';
import { checkCommand } from './check.ts';
import { proveCommand } from './prove.ts';
import { runCommand } from './run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

type CompilingCommand = {
  commandLine: string;
  run: (context: CommandContext) => Promise<BellResult<unknown>>;
};

const runOptions = { release: false, bin: null, package: null, target: null };

const compilingCommands: CompilingCommand[] = [
  {
    commandLine: 'bell build --release',
    run: (context) => buildCommand.run({ options: { release: true, target: null }, positionals: [] }, context),
  },
  {
    commandLine: 'bell check',
    run: (context) => checkCommand.run({ options: { timeout: null }, positionals: [] }, context),
  },
  {
    commandLine: 'bell prove',
    run: (context) => proveCommand.run({ options: { 'default-tactic': false }, positionals: [] }, context),
  },
  {
    commandLine: 'bell run',
    run: (context) =>
    {
      return runCommand.run(
        { options: runOptions, positionals: [], programArguments: [] },
        context,
      );
    },
  },
  {
    commandLine: 'bell run app',
    run: (context) =>
    {
      return runCommand.run({ options: runOptions, positionals: ['app'], programArguments: [] }, context);
    },
  },
  {
    // Nobody has the name, so the search in the dependencies meets the package first.
    commandLine: 'bell run migrate',
    run: (context) =>
    {
      return runCommand.run({ options: runOptions, positionals: ['migrate'], programArguments: [] }, context);
    },
  },
  {
    commandLine: 'bell run --package geometry serve',
    run: (context) =>
    {
      const options = { ...runOptions, package: 'geometry' };

      return runCommand.run({ options: options, positionals: ['serve'], programArguments: [] }, context);
    },
  },
];

describe('a command that compiles the installed packages', () =>
{
  it.each(compilingCommands)(
    'stops $commandLine at an installed package the lockfile does not lock, before it starts the proof system',
    async (command) =>
    {
      const proofSystem = createSpecProofSystem({});
      const project = await setUpSpecCompilerProject({
        proofSystem: proofSystem,
        lockfile: specPulledAppLockfile,
        installedLockfile: specAppLockfile,
      });

      expect(getSpecError(await command.run(project.context))).toEqual({
        code: 'not-installed',
        message: 'rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0).',
        fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`${command.commandLine}\` again.`,
      });
      expect(proofSystem.starts).toEqual([]);
    },
  );
});

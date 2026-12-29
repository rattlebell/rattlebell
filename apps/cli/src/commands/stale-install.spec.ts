import { describe, expect, it, vi } from 'vitest';

import { runSpecBellInContext } from '../testing/command-run.ts';
import { specAppLockfile, specPulledAppLockfile } from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const compilingCommandLines = [
  'bell build --release',
  'bell check',
  'bell docs',
  'bell prove',
  'bell lint',
  'bell capabilities',
  'bell run',
  'bell run app',
  // Nobody has the name, so the search in the dependencies meets the package first.
  'bell run migrate',
  'bell run --package geometry serve',
  'bell test',
];

describe('a command that compiles the installed packages', () =>
{
  it.each(compilingCommandLines)(
    'stops %s at an installed package the lockfile does not lock, before it starts the proof system',
    async (commandLine) =>
    {
      const proofSystem = createSpecProofSystem({});
      const project = await setUpSpecCompilerProject({
        proofSystem: proofSystem,
        lockfile: specPulledAppLockfile,
        installedLockfile: specAppLockfile,
      });

      const run = await runSpecBellInContext(project.context, ['--json', ...commandLine.split(' ').slice(1)]);

      expect(JSON.parse(run.stdout)).toEqual({
        ok: false,
        error: {
          code: 'not-installed',
          message: 'rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0).',
          fix: `Run \`bell install\` in ${project.projectFolderPath}, then run \`${commandLine}\` again.`,
        },
      });
      expect(proofSystem.starts).toEqual([]);
    },
  );
});

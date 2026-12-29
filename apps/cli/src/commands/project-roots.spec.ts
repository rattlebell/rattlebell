import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { runSpecBellInContext } from '../testing/command-run.ts';
import { specAppManifest } from '../testing/project-crates.ts';
import {
  buildSpecCrateAnswer,
  buildSpecPrograms,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
} from '../testing/proof-system.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

describe('a project with more than one crate root', () =>
{
  it.each(['check', 'prove', 'build'])('says which file bell %s leaves out while keeping the result', async (command) =>
  {
    const crates = [
      buildSpecCrateAnswer('geometry', specAcceptedAnswer),
      buildSpecCrateAnswer('app', specAcceptedAnswer),
    ];
    const proofSystem = createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: crates } }),
      proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: crates } }),
      buildProject: (run) => buildSpecPrograms(run, { app: 'program' }),
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const folder = join(project.projectFolderPath, 'src');

    await mkdir(folder);
    await writeFile(join(folder, 'main.rt'), 'fn main() {}');
    await writeFile(join(folder, 'lib.rt'), 'not a module');
    await writeFile(join(folder, 'main.rs'), 'not the program');
    await writeFile(join(folder, 'library.rt'), 'a module');

    const run = await runSpecBellInContext(project.context, [command, '--json']);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(run.stderr).toContain('The root in rattlebell.json is src/main.rt');
    expect(run.stderr).toContain('src/lib.rt');
    expect(run.stderr).toContain('src/main.rs');
    expect(run.stderr).not.toContain('src/library.rt');
    expect(run.stderr.match(/The root in rattlebell.json/gu)).toHaveLength(1);
  });

  it('leaves modules, nested files and folders called like roots alone', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({
        buildProject: (run) => buildSpecPrograms(run, { app: 'program' }),
      }),
    });
    const folder = join(project.projectFolderPath, 'src');

    await mkdir(join(folder, 'lib.rs'), { recursive: true });
    await writeFile(join(folder, 'main.rt'), 'fn main() {}');
    await writeFile(join(folder, 'library.rt'), 'a module');
    await writeFile(join(folder, 'lib.rs', 'lib.rt'), 'a nested file');

    const run = await runSpecBellInContext(project.context, ['build']);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(run.stderr).not.toContain('The root in rattlebell.json');
  });

  it('explains why bell run sees a library even with src/main.rt beside it', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createSpecProofSystem({}),
      projectManifest: { ...specAppManifest, root: 'src/lib.rt' },
    });

    await mkdir(join(project.projectFolderPath, 'src'));
    await writeFile(join(project.projectFolderPath, 'src', 'main.rt'), 'fn main() {}');

    const run = await runSpecBellInContext(project.context, ['run']);

    expect(run.exitStatus).toBe(1);
    expect(run.stderr).toContain('The root in rattlebell.json is src/lib.rt');
    expect(run.stderr).toContain('skip src/main.rt');
    expect(run.stderr).toContain('bins/serve/src/main.rt');
  });
});

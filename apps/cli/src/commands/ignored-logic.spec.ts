import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { SpecCompilerProject } from '../testing/proof-system.ts';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';

import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts } from '../testing/command-context.ts';
import {
  buildSpecCrateAnswer,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
} from '../testing/proof-system.ts';
import { checkCommand } from './check.ts';
import { proveCommand } from './prove.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const setUpProject = (): Promise<SpecCompilerProject> =>
{
  const crates = [
    buildSpecCrateAnswer('geometry', specAcceptedAnswer),
    buildSpecCrateAnswer('app', specAcceptedAnswer),
  ];

  return setUpSpecCompilerProject({
    proofSystem: createSpecProofSystem({
      proveProject: () => Promise.resolve({ success: true, value: { crates: crates } }),
      proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: crates } }),
    }),
  });
};

describe.each(['check', 'prove'])('the files that bell %s leaves out', (command) =>
{
  const run = async (project: SpecCompilerProject): Promise<string[]> =>
  {
    if (command === 'check')
    {
      getSpecValue(await checkCommand.run({ options: { timeout: null }, positionals: [] }, project.context));
    }
    else
    {
      getSpecValue(await proveCommand.run({ options: { 'default-tactic': false }, positionals: [] }, project.context));
    }

    return listSpecNoticeTexts(project.reportedEvents);
  };

  it('names likely proof files even when every contract holds, also those of a program and an internal crate', async () =>
  {
    const project = await setUpProject();

    await writeFolderFiles(project.projectFolderPath, {
      'proofs/More.ANTT': 'skipped',
      'proofs/Answers.antt.txt': 'skipped',
      'lemmas/nested/Test.AnTt': 'skipped',
      'specs/.Draft.antt': 'skipped',
      'bins/serve/src/main.rt': 'fn main() {}',
      'bins/serve/specs/Api.ANTT': 'skipped',
      'crates/codec/src/lib.rt': '',
      'crates/codec/proofs/Frame.ANTT': 'skipped',
      'proofs/Lib.antt': 'a proof',
      'proofs/notes.txt': 'notes',
      'specs/README.md': 'notes',
      'lemmas/.drafts/Old.ANTT': 'a draft',
      'src/NotLogic.ANTT': 'included with the code',
    });

    const notices = await run(project);

    expect(notices).toHaveLength(6);
    expect(notices.join('\n')).toContain('"proofs/More.ANTT"');
    expect(notices.join('\n')).toContain('"proofs/Answers.antt.txt"');
    expect(notices.join('\n')).toContain('"lemmas/nested/Test.AnTt"');
    expect(notices.join('\n')).toContain('"bins/serve/specs/Api.ANTT"');
    expect(notices.join('\n')).toContain('"crates/codec/proofs/Frame.ANTT"');
    expect(notices.join('\n')).toContain('"specs/.Draft.antt"');
    expect(notices.every((notice) => notice.includes('.antt'))).toBe(true);
  });

  it('names links once, without looking through a link to a folder', async () =>
  {
    const project = await setUpProject();

    await writeFolderFiles(project.projectFolderPath, {
      'proofs/Real.antt': 'a proof',
      'elsewhere/NotRead.ANTT': 'outside the proof',
    });
    await symlink('Real.antt', join(project.projectFolderPath, 'proofs', 'Lib.antt'));
    await symlink('Missing.antt', join(project.projectFolderPath, 'proofs', 'Linked.antt'));
    await symlink('elsewhere', join(project.projectFolderPath, 'specs'));

    const notices = await run(project);

    expect(notices).toHaveLength(3);
    expect(notices.filter((line) => line.includes('proofs/Lib.antt'))).toHaveLength(1);
    expect(notices.join('\n')).toContain('proofs/Linked.antt');
    expect(notices.join('\n')).toContain('specs');
    expect(notices.every((notice) => notice.includes('link'))).toBe(true);
    expect(notices.join('\n')).not.toContain('NotRead');
  });

  it('names the link of each crate once', async () =>
  {
    const project = await setUpProject();

    await writeFolderFiles(project.projectFolderPath, {
      'crates/codec/src/lib.rt': '',
      'elsewhere/Lib.antt': 'outside the proof',
    });
    await symlink('elsewhere', join(project.projectFolderPath, 'proofs'));
    await symlink('../../elsewhere', join(project.projectFolderPath, 'crates/codec/proofs'));

    const notices = await run(project);

    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatch(/^(?:Proofs skip "proofs"|proofs is a link)/u);
    expect(notices[1]).toContain('crates/codec/proofs');
  });
});

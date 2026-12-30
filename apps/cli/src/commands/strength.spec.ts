import type { FunctionStrength, StrengthResult } from '@rattlebell/contract/strength-command';
import type { StrengthOutcome } from '@rattlebell/proof-system/proof-system';

import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { packageNameSchema } from '@rattlebell/contract/names';
import { strengthCommandJsonDocumentSchema } from '@rattlebell/contract/strength-command';
import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';
import { describe, expect, it, vi } from 'vitest';

import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { buildSpecCrateManifest, specTestingAppLockfile, specTestingPin } from '../testing/project-crates.ts';
import {
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { strengthCommand } from './strength.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const fixed: FunctionStrength = {
  name: 'twice',
  place: { path: 'src/lib.rt', line: 1, column: 1 },
  total: true,
  markedLoose: null,
  verdict: 'fixed',
};
const loose: FunctionStrength = {
  ...fixed,
  name: 'Byte::positive',
  place: { path: 'crates/net/src/lib.rt', line: 8, column: 1 },
  total: false,
  verdict: 'loose',
  witness: { inputs: 'v = 0', first: 'result = 1', second: 'result = 0' },
};
const intentional: FunctionStrength = {
  ...loose,
  name: 'choice',
  markedLoose: 'either representation',
  witness: { inputs: '', first: 'result = false', second: 'result = true' },
};
const open: FunctionStrength = { ...fixed, name: 'nothing', verdict: 'open', reason: 'no result' };

const resultOf = (functions: FunctionStrength[]): StrengthResult =>
{
  return { projectName: packageNameSchema.parse('app'), projectFolder: '/project', functions: functions };
};

const setUp = async (outcome: StrengthOutcome) =>
{
  const proofSystem = createSpecProofSystem({
    measureStrength: () => Promise.resolve({ success: true, value: outcome }),
  });
  const project = await setUpSpecCompilerProject({
    proofSystem: proofSystem,
    projectManifest: buildSpecCrateManifest({
      name: 'app',
      root: 'src/lib.rt',
      dependencies: { geometry: '^1.0.0' },
      rattle: specTestingPin,
    }),
    lockfile: specTestingAppLockfile,
  });

  return { ...project, proofSystem: proofSystem };
};

describe('bell strength', () =>
{
  it('passes the names and timeout to the tool and returns all three answers in JSON', async () =>
  {
    const functions = [fixed, loose, open, intentional];
    const project = await setUp({ kind: 'measured', functions: functions });
    const run = await runSpecBellInContext(project.context, [
      'strength',
      'twice',
      'positive',
      'nothing',
      'choice',
      '--timeout',
      '34',
      '--fail-on-loose',
      '--json',
    ]);

    expect(run.exitStatus).toBe(2);
    expect(strengthCommandJsonDocumentSchema.parse(parseJsonText(run.stdout))).toEqual({
      ok: true,
      result: { ...resultOf(functions), projectFolder: project.projectFolderPath, failOnLoose: true },
    });
    const [measurement] = project.proofSystem.strengthRuns;

    expect(measurement?.workFolderPath).toMatch(buildStoreWorkFolderPattern('strength'));
    expect(measurement?.names).toEqual(['twice', 'positive', 'nothing', 'choice']);
    expect(measurement?.timeoutSeconds).toBe(34);
  });

  it.each([
    { title: 'every answer fixed', functions: [fixed], status: 0 },
    { title: 'marked loose', functions: [fixed, intentional], status: 0 },
    { title: 'a loose contract', functions: [open, loose], status: 2 },
    { title: 'an open question', functions: [open, intentional], status: 3 },
    { title: 'no public functions', functions: [], status: 3 },
  ])('reports $title and fails only on request', ({ functions, status }) =>
  {
    const result = resultOf(functions);

    expect(strengthCommand.exitStatus?.(result)).toBe(0);
    expect(strengthCommand.exitStatus?.({ ...result, failOnLoose: true })).toBe(status);
  });

  it('asks about every public function without a bound when given no arguments', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [] });
    const run = await runSpecBellInContext(project.context, ['strength', '--plain']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('No public function');
    expect(project.proofSystem.strengthRuns).toMatchObject([{ names: [], timeoutSeconds: null }]);
  });

  it('identifies the missing function even when another name did match', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [loose] });
    const run = await runSpecBellInContext(project.context, ['strength', 'Byte::positive', 'unknown', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'function-not-found' } });
    expect(run.stdout).toContain('unknown');
  });

  it('checks a contract without creating proofs by default', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [open] });
    const run = await runSpecBellInContext(project.context, ['strength', '--fail-on-loose', '--json']);

    expect(run.exitStatus).toBe(3);
    expect(await isPathPresent(join(project.projectFolderPath, 'proofs'))).toBe(false);
  });

  it('sets the default tactic before asking about one function, without a separate proof run', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [fixed] });
    const folder = project.projectFolderPath;
    await writeFolderFiles(folder, {
      'crates/codec/src/lib.rt': 'pub fn read() {}',
      'crates/wire/src/lib.rt': 'pub fn write() {}',
      'crates/wire/proofs/Lib.antt': 'the existing proofs',
      'bins/serve/src/main.rt': 'fn main() {}',
    });

    const run = await runSpecBellInContext(project.context, [
      'strength',
      'twice',
      '--default-tactic',
      '--fail-on-loose',
      '--json',
    ]);

    expect(run.exitStatus).toBe(0);
    expect(strengthCommandJsonDocumentSchema.parse(parseJsonText(run.stdout))).toMatchObject({
      ok: true,
      result: { functions: [fixed], failOnLoose: true },
    });
    expect(await readFile(join(folder, PROOFS_ROOT_PATH), 'utf8')).toBe(DEFAULT_TACTIC_PROOFS_TEXT);
    expect(await readFile(join(folder, 'crates/codec', PROOFS_ROOT_PATH), 'utf8')).toBe(DEFAULT_TACTIC_PROOFS_TEXT);
    expect(await readFile(join(folder, 'crates/wire', PROOFS_ROOT_PATH), 'utf8')).toBe('the existing proofs');
    expect(await isPathPresent(join(folder, 'bins/serve/proofs'))).toBe(false);
    expect(await isPathPresent(join(folder, '.rattlebell/crates/geometry/proofs'))).toBe(false);
    expect(run.stderr).toContain('Wrote proofs/Lib.antt');
    expect(run.stderr).toContain('crates/wire/proofs/Lib.antt exists');
    expect(project.proofSystem.strengthRuns).toMatchObject([{ names: ['twice'] }]);
    expect(project.proofSystem.proofRuns).toEqual([]);
  });

  it('leaves a linked proofs folder alone when setting a default tactic', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [open] });
    await writeFolderFiles(project.projectFolderPath, { 'elsewhere/README.md': '' });
    await symlink('elsewhere', join(project.projectFolderPath, 'proofs'));

    const run = await runSpecBellInContext(project.context, ['strength', '--default-tactic', '--json']);

    expect(run.exitStatus).toBe(0);
    expect(run.stderr).toContain('proofs is a link');
    expect(await isPathPresent(join(project.projectFolderPath, 'elsewhere/Lib.antt'))).toBe(false);
  });

  it('rejects invalid options before writing proofs', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [] });
    const run = await runSpecBellInContext(project.context, [
      'strength',
      '--default-tactic',
      '--timeout',
      '0',
      '--json',
    ]);

    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(run.stdout).toContain('--timeout');
    expect(await isPathPresent(join(project.projectFolderPath, 'proofs'))).toBe(false);
    expect(project.proofSystem.strengthRuns).toEqual([]);
  });

  it('refuses a bad time limit before a run', async () =>
  {
    const project = await setUp({ kind: 'measured', functions: [] });
    const run = await runSpecBellInContext(project.context, ['strength', '--timeout', '0', '--json']);

    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(project.proofSystem.strengthRuns).toEqual([]);
  });

  it('refuses an older project before loading its proof kit', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    const run = await runSpecBellInContext(project.context, ['strength', '--json']);

    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'toolchain-too-old' } });
    expect(proofSystem.starts).toEqual([]);
  });

  it('reports a timeout without any partial answer', async () =>
  {
    const project = await setUp({ kind: 'timed-out', timeoutSeconds: 9 });
    const run = await runSpecBellInContext(project.context, ['strength', '--timeout', '9', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonText(run.stdout)).toMatchObject({ ok: false, error: { code: 'build-failed' } });
    expect(run.stdout).toContain('9 seconds');
    expect(run.stdout).toContain('--timeout');
  });

  it('preserves the place where the compiler rejected a source', async () =>
  {
    const rejected = buildSpecSourcesRejected({ crateName: 'app', message: 'missing call' });
    const project = await setUp(rejected.value);
    const run = await runSpecBellInContext(project.context, ['strength', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(parseJsonText(run.stdout)).toMatchObject({
      ok: false,
      error: { code: 'build-failed', rejectedSources: { projectName: 'app', errors: [{ message: 'missing call' }] } },
    });
  });

  it('shows both permitted outcomes, the reason for a choice and the limits of an answer in either form', () =>
  {
    const text = drawSpecResult(strengthCommand, resultOf([fixed, loose, intentional, open]));

    for (const output of [text.person, text.plain])
    {
      for (
        const part of [
          'Fixed',
          'twice',
          'Loose',
          'Byte::positive',
          'crates/net/src/lib.rt:8',
          'v = 0',
          'result = 1',
          'result = 0',
          'either representation',
          'no inputs',
          'Open',
          'no result',
          'total',
          'bell check',
          '1 fixed, 2 loose (1 intentional), 1 open',
        ]
      )
      {
        expect(output).toContain(part);
      }
    }
  });

  it('links unmarked loose and open contracts in a job', () =>
  {
    const result = resultOf([fixed, loose, intentional, open]);
    const annotations = strengthCommand.annotations?.(result);

    expect(annotations).toMatchObject([
      { level: 'warning', place: { filePath: join('/project', loose.place.path), line: 8 } },
      { level: 'warning', message: 'no result' },
    ]);
    expect(strengthCommand.annotations?.({ ...result, failOnLoose: true })?.map((entry) => entry.level))
      .toEqual(['error', 'error']);
  });
});

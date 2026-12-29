import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { MutateResult } from '../resolve/mutation/mutant.ts';
import type { SpecCompilerProject } from '../testing/proof-system.ts';

import { projectRules } from '@rattlebell/proof-system/package-rules';
import { loadProofCrate } from '@rattlebell/proof-system/proof-crate';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecProofAnswer,
  createSpecMutationProver,
  loadSpecMutatedText,
  proveSpecMutatedProject,
  setUpSpecMutatedProject,
  SPEC_MUTATED_PATH,
  SPEC_MUTATED_SOURCE,
  specLibraryBuilt,
} from '../testing/mutated-project.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { specAppManifest } from '../testing/project-crates.ts';
import { buildSpecRejectedError, specAcceptedAnswer } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { mutateProject } from './mutation-run.ts';
import { openProofRun } from './project-run.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const machineError: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };

const scaleChangedSource = SPEC_MUTATED_SOURCE.replace('x * y', 'x / y');
const bothChangedSource = scaleChangedSource.replace('x + y', 'x - y');

const runMutation = async (
  project: SpecCompilerProject,
  changes: Partial<Parameters<typeof mutateProject>[0]> = {},
): Promise<BellResult<MutateResult>> =>
{
  const context = changes.context ?? project.context;
  const opened = getSpecValue(await openProofRun({ context: context, commandText: 'bell mutate' }));

  return mutateProject({
    context: context,
    opened: opened,
    workFolderPath: await createTemporaryFolder(),
    selection: [],
    mutantMaxCount: null,
    timeoutSeconds: 600,
    failsOnSurvivors: false,
    ...changes,
  });
};

const listStates = (result: MutateResult): [string, string | null][] =>
{
  return result.mutants.map((mutant) => [mutant.functionPath, mutant.outcome?.state ?? null]);
};

describe('mutateProject', () =>
{
  it('judges a batch by its findings, then proves the rest of it without the settled change', async () =>
  {
    const provedTexts: string[] = [];
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      proveProject: async (run) =>
      {
        provedTexts.push(await loadSpecMutatedText(run));

        return proveSpecMutatedProject(run);
      },
    }));

    const result = getSpecValue(await runMutation(project));

    expect(result).toMatchObject({ name: 'app', version: '1.0.0', stoppedBy: null, failsOnSurvivors: false });
    expect(listStates(result)).toEqual([['app::add', 'caught'], ['app::scale', 'survived']]);
    expect(result.unmutatedFunctions).toMatchObject([{ path: 'app::bare', reason: 'no-contract' }]);
    expect(provedTexts).toEqual([SPEC_MUTATED_SOURCE, bothChangedSource, scaleChangedSource]);
  });

  it('works on a copy with every file of the source folders, and leaves the project alone', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover, {
      'src/table.txt': 'included',
      'bins/serve/src/main.rt': 'fn main() {}',
      'README.md': 'text',
    });
    const workFolderPath = await createTemporaryFolder();
    const sourcesFolderPath = join(workFolderPath, 'sources');
    const staleFilePath = join(sourcesFolderPath, 'src/gone.rt');
    await mkdir(dirname(staleFilePath), { recursive: true });
    await writeFile(staleFilePath, 'fn gone() {}');

    getSpecValue(await runMutation(project, { workFolderPath: workFolderPath }));

    expect(await readFile(join(project.projectFolderPath, SPEC_MUTATED_PATH), 'utf8')).toBe(SPEC_MUTATED_SOURCE);
    expect(await readFile(join(sourcesFolderPath, SPEC_MUTATED_PATH), 'utf8')).toBe(SPEC_MUTATED_SOURCE);
    expect(await readFile(join(sourcesFolderPath, 'src/table.txt'), 'utf8')).toBe('included');
    expect(await isPathPresent(join(sourcesFolderPath, 'bins/serve/src/main.rt'))).toBe(true);
    expect(await isPathPresent(join(sourcesFolderPath, 'README.md'))).toBe(false);
    expect(await isPathPresent(staleFilePath)).toBe(false);

    const runs = [...prover.contractsRuns, ...prover.buildRuns, ...prover.proofRuns];
    const listWorkFolderPaths = (entries: { workFolderPath: string; }[]): string[] =>
    {
      return [...new Set(entries.map((run) => run.workFolderPath))];
    };

    expect([...new Set(runs.map((run) => getRootCrate(run.project).folderPath))]).toEqual([sourcesFolderPath]);
    expect(listWorkFolderPaths(prover.buildRuns)).toEqual([join(workFolderPath, 'build')]);
    expect(listWorkFolderPaths(prover.proofRuns)).toEqual([join(workFolderPath, 'prove')]);
  });

  it('proves a copy that holds each internal crate of the project', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover, {
      'src/net.rt': 'use app___codec::add;\n',
      'crates/codec/src/lib.rt': 'use app___text::trim;\n',
      'crates/codec/proofs/Codec.antt': 'open import Rattle.app___codec\n',
      'crates/text/src/lib.rt': 'pub fn trim() {}\n',
      'bins/serve/src/main.rt': 'use app___text::trim;\n',
    });

    getSpecValue(await runMutation(project));

    const [run] = prover.proofRuns;
    const copy = run === undefined ? null : getRootCrate(run.project);

    expect(copy?.internalCrates).toEqual({
      found: [
        { name: 'app___text', folderPath: 'crates/text', rootFilePath: 'src/lib.rt', usedCrateNames: [] },
        {
          name: 'app___codec',
          folderPath: 'crates/codec',
          rootFilePath: 'src/lib.rt',
          usedCrateNames: ['app___text'],
        },
      ],
      faults: [],
    });
    expect(run?.project.programs.found).toMatchObject([{ name: 'serve', usedCrateNames: ['app___text'] }]);
    // A load of the copy itself finds what the run says of it.
    expect(
      await loadProofCrate({ manifest: specAppManifest, folderPath: copy?.folderPath ?? '', rules: projectRules }),
    ).toEqual(copy);
    expect(await isPathPresent(join(copy?.folderPath ?? '', 'crates/codec/proofs/Codec.antt'))).toBe(true);
  });

  it('counts the settled changes, and reports what the compiler says of the unchanged project alone', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      proveProject: (run) =>
      {
        run.reportLine('a line of the prover', false);

        return Promise.resolve(buildSpecProofAnswer(specAcceptedAnswer));
      },
    }));

    getSpecValue(await runMutation(project));

    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading the contracts of the project', progress: null },
      { kind: 'activity', label: 'Proving the unchanged project', progress: null },
      { kind: 'compiler-output', stream: 'stderr', line: 'a line of the prover' },
      { kind: 'activity', label: 'Trying 2 changes', progress: { done: 0, total: 2 } },
      { kind: 'activity', label: 'Trying 2 changes', progress: { done: 1, total: 2 } },
      { kind: 'activity', label: 'Trying 2 changes', progress: { done: 2, total: 2 } },
    ]);
  });

  it('splits a batch the compiler rejects, and proves only what compiles', async () =>
  {
    const prover = createSpecMutationProver({
      buildProject: async (run) =>
      {
        const text = await loadSpecMutatedText(run);
        const error = buildSpecRejectedError({ crateName: 'app', message: 'no `/` for Point' });

        return text.includes('x / y')
          ? { success: true, value: { kind: 'sources-rejected', errors: [error] } }
          : specLibraryBuilt;
      },
    });
    const project = await setUpSpecMutatedProject(prover);

    const result = getSpecValue(await runMutation(project));

    expect(listStates(result)).toEqual([['app::add', 'caught'], ['app::scale', 'not-compiled']]);
    expect(prover.buildRuns).toHaveLength(3);
    expect(prover.proofRuns).toHaveLength(2);
  });

  it('tries as many changes as the bound lets in', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());

    const result = getSpecValue(await runMutation(project, { mutantMaxCount: 1 }));

    expect(listStates(result)).toEqual([['app::add', 'caught'], ['app::scale', null]]);
    expect(result.stoppedBy).toBe('max-mutants');
  });

  it.each([
    { selection: ['scale'], folderPath: '.', functionPaths: ['app::scale'] },
    { selection: ['app::add'], folderPath: '.', functionPaths: ['app::add'] },
    { selection: ['src/main.rt'], folderPath: '.', functionPaths: ['app::add', 'app::scale'] },
    { selection: ['main.rt'], folderPath: 'src', functionPaths: ['app::add', 'app::scale'] },
  ])('takes the functions $selection names in the folder $folderPath', async (testCase) =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver());
    const context = { ...project.context, cwd: join(project.projectFolderPath, testCase.folderPath) };

    const result = getSpecValue(await runMutation(project, { context: context, selection: testCase.selection }));

    expect(result.mutants.map((mutant) => mutant.functionPath)).toEqual(testCase.functionPaths);
  });

  it('proves nothing where the selection holds nothing to change', async () =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    expect(getSpecValue(await runMutation(project, { selection: ['bare'] }))).toMatchObject({
      mutants: [],
      unmutatedFunctions: [{ path: 'app::bare' }],
      stoppedBy: null,
    });
    expect(prover.proofRuns).toEqual([]);
  });

  it.each([
    { name: 'app::scal', closestName: 'app::scale' },
    { name: 'src/mian.rt', closestName: 'src/main.rt' },
  ])('ends with function-not-found for $name before the first proof', async (testCase) =>
  {
    const prover = createSpecMutationProver();
    const project = await setUpSpecMutatedProject(prover);

    const error = getSpecError(await runMutation(project, { selection: [testCase.name] }));

    expect(error.code).toBe('function-not-found');
    expect(error.message).toContain(`"${testCase.name}"`);
    expect(error.fix).toContain(`Name the closest one, "${testCase.closestName}"`);
    expect(prover.proofRuns).toEqual([]);
  });

  it('ends with the errors of the compiler where the sources do not compile', async () =>
  {
    const error = buildSpecRejectedError({
      crateName: 'app',
      message: 'expected `;`',
      unknownInternalCrateName: 'app___codec',
    });
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      loadFunctions: () =>
      {
        return Promise.resolve({ success: true, value: { kind: 'sources-rejected', errors: [error] } });
      },
    }));

    expect(getSpecError(await runMutation(project))).toMatchObject({
      code: 'build-failed',
      message: 'The compiler rejects the sources of the project:\n  app: expected `;`',
      fix: expect.stringMatching(/^app has no internal crate app___codec: .* then run `bell mutate` again/u) as unknown,
    });
  });

  it.each<{ title: string; answer: CheckAnswer; message: string; fix: string; }>([
    {
      title: 'has no verdict',
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'out of memory' } },
      message:
        'The unchanged project is not proved: app 1.0.0: undecided, since the proof system ended without a verdict: out of memory',
      fix: 'Run `bell prove` in ',
    },
    {
      title: 'takes the time of the run',
      answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 600 } },
      message: 'The proof of the unchanged project did not end within the 600 seconds of the run.',
      fix: 'with a `--timeout` above 600',
    },
  ])('ends with project-not-proved where the proof of the unchanged project $title', async (testCase) =>
  {
    const prover = createSpecMutationProver({
      proveProject: () => Promise.resolve(buildSpecProofAnswer(testCase.answer)),
    });
    const project = await setUpSpecMutatedProject(prover);

    expect(getSpecError(await runMutation(project))).toMatchObject({
      code: 'project-not-proved',
      message: testCase.message,
      fix: expect.stringContaining(testCase.fix) as unknown,
    });
    expect(prover.buildRuns).toEqual([]);
  });

  it('ends with an error of the machine', async () =>
  {
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      buildProject: () => Promise.resolve({ success: false, error: machineError }),
    }));

    expect(await runMutation(project)).toEqual({ success: false, error: machineError });
  });

  it('leaves a change undecided whose build alone meets a bug of the compiler, and settles the others', async () =>
  {
    const compilerError: BellError = { code: 'build-failed', message: 'internal error: no layout', fix: 'Report it.' };
    const builtTexts: string[] = [];
    const project = await setUpSpecMutatedProject(createSpecMutationProver({
      buildProject: async (run) =>
      {
        const text = await loadSpecMutatedText(run);

        builtTexts.push(text);

        return text.includes('x / y') ? { success: false, error: compilerError } : specLibraryBuilt;
      },
    }));

    const result = getSpecValue(await runMutation(project));

    expect(listStates(result)).toEqual([['app::add', 'caught'], ['app::scale', 'undecided']]);
    expect(result.mutants[1]?.outcome).toEqual({ state: 'undecided', message: 'internal error: no layout' });
    expect(builtTexts).toEqual([
      bothChangedSource,
      SPEC_MUTATED_SOURCE,
      SPEC_MUTATED_SOURCE.replace('x + y', 'x - y'),
      scaleChangedSource,
      SPEC_MUTATED_SOURCE,
    ]);
  });

  it.each(['interrupt', 'timeout'] as const)(
    'settles nothing by a failed build where an end by $0 comes during the build of the unchanged project',
    async (stoppedBy) =>
    {
      const prover = createSpecMutationProver({
        buildProject: async (run) =>
        {
          if (await loadSpecMutatedText(run) !== SPEC_MUTATED_SOURCE)
          {
            return { success: false, error: machineError };
          }

          if (stoppedBy === 'interrupt')
          {
            process.emit('SIGINT', 'SIGINT');
          }

          return { success: true, value: { kind: 'timed-out', timeoutSeconds: 30 } };
        },
      });
      const project = await setUpSpecMutatedProject(prover);

      const result = getSpecValue(await runMutation(project, { timeoutSeconds: 30 }));

      expect(listStates(result)).toEqual([['app::add', null], ['app::scale', null]]);
      expect(result.stoppedBy).toBe(stoppedBy);
      expect(prover.buildRuns).toHaveLength(2);
    },
  );

  it('tells the proof system of an interrupt while it runs', async () =>
  {
    const answers: unknown[] = [];
    const prover = createSpecMutationProver({
      proveProject: (run) =>
      {
        answers.push(run.isInterrupted?.());
        process.emit('SIGINT', 'SIGINT');
        answers.push(run.isInterrupted?.());

        return Promise.resolve(buildSpecProofAnswer(specAcceptedAnswer));
      },
    });

    getSpecValue(await runMutation(await setUpSpecMutatedProject(prover)));

    expect(answers).toEqual([false, true]);
  });

  it('drops the answer of the run an interrupt ended, and keeps what was settled before', async () =>
  {
    const prover = createSpecMutationProver({
      buildProject: () =>
      {
        if (prover.buildRuns.length < 2)
        {
          return Promise.resolve(specLibraryBuilt);
        }

        process.emit('SIGINT', 'SIGINT');

        return Promise.resolve({ success: false, error: machineError });
      },
    });
    const project = await setUpSpecMutatedProject(prover);

    const result = getSpecValue(await runMutation(project));

    expect(listStates(result)).toEqual([['app::add', 'caught'], ['app::scale', null]]);
    expect(result.stoppedBy).toBe('interrupt');
  });

  it('answers with every change untried after an interrupt of the first proof', async () =>
  {
    const prover = createSpecMutationProver({
      proveProject: () =>
      {
        process.emit('SIGINT', 'SIGINT');

        return Promise.resolve(
          buildSpecProofAnswer({ state: 'undecided', cause: { kind: 'no-verdict', message: 'stopped' } }),
        );
      },
    });
    const project = await setUpSpecMutatedProject(prover);

    const result = getSpecValue(await runMutation(project));

    expect(listStates(result)).toEqual([['app::add', null], ['app::scale', null]]);
    expect(result.stoppedBy).toBe('interrupt');
    expect(prover.buildRuns).toEqual([]);
  });

  it('counts the first proof into the time, and starts no run once none is left', async () =>
  {
    let nowMs = 0;
    const prover = createSpecMutationProver({
      buildProject: () =>
      {
        nowMs += 60_000;

        return Promise.resolve(specLibraryBuilt);
      },
      proveProject: (run) =>
      {
        nowMs += 40_000;

        return proveSpecMutatedProject(run);
      },
    });
    const project = await setUpSpecMutatedProject(prover);
    const context = { ...project.context, now: () => new Date(nowMs) };

    const result = getSpecValue(await runMutation(project, { context: context, timeoutSeconds: 100 }));

    expect(prover.proofRuns.map((run) => run.timeoutSeconds)).toEqual([100]);
    expect(prover.buildRuns.map((run) => run.timeoutSeconds)).toEqual([60]);
    expect(listStates(result)).toEqual([['app::add', null], ['app::scale', null]]);
    expect(result.stoppedBy).toBe('timeout');
  });
});

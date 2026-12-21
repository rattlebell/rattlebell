import { describe, expect, it } from 'vitest';

import type { BuildEventFailedAction, BuildEventSummary } from './build-events.ts';
import type { CrateRunOutcome, PackageCheckResult } from './check-outcome.ts';
import type { CheckCrate } from './check-plan.ts';

import { PLATFORM_CHECK_GOAL_MAX_LENGTH } from '@rattlebell/contract/limits';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { parseBuildEvents } from './build-events.ts';
import {
  DIAGNOSTIC_MAX_LENGTH,
  findRefusedGoal,
  getCheckExitStatus,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from './check-outcome.ts';

const SPEC_STDERR_URI = 'file:///cache/execroot/_main/bazel-out/_tmp/actions/stderr-1';

const buildSpecCheckCrate = (params: {
  name: string;
  version?: string;
  dependencyNames?: string[];
  verdictBazelPackage?: string | null;
  verdictLabel?: string | null;
}): CheckCrate =>
{
  return {
    name: packageNameSchema.parse(params.name),
    version: versionSchema.parse(params.version ?? '1.0.0'),
    kind: 'library',
    dependencyNames: (params.dependencyNames ?? []).map((name) => packageNameSchema.parse(name)),
    bazelPackage: params.name,
    label: `//${params.name}:${params.name}`,
    verdictBazelPackage: params.verdictBazelPackage ?? null,
    verdictLabel: params.verdictLabel ?? null,
  };
};

const buildSpecFailedAction = (params: {
  packageName: string;
  mnemonic?: string;
}): BuildEventFailedAction =>
{
  return {
    packageName: params.packageName,
    mnemonic: params.mnemonic ?? 'RattleTheorem',
    spawnCode: 'NON_ZERO_EXIT',
    exitCode: 1,
    stderr: { kind: 'file', uri: SPEC_STDERR_URI },
  };
};

const buildSpecStepFailedOutcome = (params: {
  name: string;
  mnemonic: string;
  spawnCode?: string | null;
  exitCode?: number;
  diagnostic: string | null;
}): CrateRunOutcome =>
{
  return {
    name: packageNameSchema.parse(params.name),
    kind: 'step-failed',
    mnemonic: params.mnemonic,
    spawnCode: params.spawnCode === undefined ? 'NON_ZERO_EXIT' : params.spawnCode,
    exitCode: params.exitCode ?? 1,
    diagnostic: params.diagnostic,
  };
};

// The form of Rattle 3237c14 for a goal that no proof answers, as the first platform checks printed it.
const formatSpecRefusalDiagnostic = (params: {
  goal: string;
  path: string;
}): string =>
{
  return `error: \`sum\` has goals that proofs/ doesn't answer
 --> ${params.path}:12:5
   |
12 | pub fn sum() -> u8 {
   | ^
      this-call : ThisCall
    goal ${params.goal}
    to have the default tactic try every goal, put this line in proofs/Lib.antt:
      pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic

found 1 error
`;
};

// The stderr of the theorem step of the package bell_example_shout 0.1.0 under Rattle 3237c14, whole.
const SPEC_RATTLE_UNANSWERED_GOAL_DIAGNOSTIC = `error: \`shout_volume\` has goals that proofs/ doesn't answer
 --> bell_example_shout/src/lib.rt:3:1
  |
3 | pub fn shout_volume() -> u8 {
  | ^
      this-call : ThisCall
      greeting_volume : { result : ℕ; range : greeting_volume.result < (2 ^ 8); }
    goal overflow_mul-result, line 4 : (greeting_volume.result * 10) < (2 ^ 8)
    to have the default tactic try every goal, put this line in proofs/Lib.antt:
      pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
    or answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.bell_example_shout.crate.needs use shout_volume-overflow_mul-result-goal
      pub shout_volume-overflow_mul-result {𝓁} : shout_volume-overflow_mul-result-goal {𝓁}
      -- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
      shout_volume-overflow_mul-result known = grind_qf

found 1 error
`;

describe('toCrateRunOutcomes', () =>
{
  const emptyEvents: BuildEventSummary = { builtLabels: [], failedActions: [] };

  it('answers built for a crate whose label Bazel built while no action of its own failed', () =>
  {
    const events: BuildEventSummary = {
      builtLabels: ['//lib:lib'],
      failedActions: [buildSpecFailedAction({ packageName: 'other' })],
    };

    expect(toCrateRunOutcomes({
      crates: [buildSpecCheckCrate({ name: 'lib' })],
      events: events,
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: {},
    })).toEqual([{ name: 'lib', kind: 'built' }]);
  });

  it('answers step-failed for a crate whose label Bazel built beside a failed action of its own', () =>
  {
    const events: BuildEventSummary = {
      builtLabels: ['//lib:lib'],
      failedActions: [buildSpecFailedAction({ packageName: 'lib' })],
    };

    expect(toCrateRunOutcomes({
      crates: [buildSpecCheckCrate({ name: 'lib' })],
      events: events,
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: {},
    })).toEqual([
      {
        name: 'lib',
        kind: 'step-failed',
        mnemonic: 'RattleTheorem',
        spawnCode: 'NON_ZERO_EXIT',
        exitCode: 1,
        diagnostic: null,
      },
    ]);
  });

  it('matches a failed action by the Bazel package of the crate, not by its name', () =>
  {
    const crate = { ...buildSpecCheckCrate({ name: 'lib' }), bazelPackage: 'lib_folder' };
    const failedActions = [
      buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleBodies' }),
      buildSpecFailedAction({ packageName: 'lib_folder', mnemonic: 'RattleTheorem' }),
    ];

    const [outcome] = toCrateRunOutcomes({
      crates: [crate],
      events: { builtLabels: [], failedActions: failedActions },
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: {},
    });

    expect(outcome).toMatchObject({ kind: 'step-failed', mnemonic: 'RattleTheorem' });
  });

  it('answers the first failed action of the crate with its diagnostic, before its dependencies', () =>
  {
    const events: BuildEventSummary = {
      builtLabels: [],
      failedActions: [
        buildSpecFailedAction({ packageName: 'other' }),
        buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleContracts' }),
        buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleBodies' }),
      ],
    };

    const crates = [
      buildSpecCheckCrate({ name: 'base' }),
      buildSpecCheckCrate({ name: 'lib', dependencyNames: ['base'] }),
    ];

    const outcomes = toCrateRunOutcomes({
      crates: crates,
      events: events,
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: 'error: contracts\n' },
    });

    expect(outcomes[1]).toEqual({
      name: 'lib',
      kind: 'step-failed',
      mnemonic: 'RattleContracts',
      spawnCode: 'NON_ZERO_EXIT',
      exitCode: 1,
      diagnostic: 'error: contracts\n',
    });
  });

  it.each<{ title: string; failedAction: BuildEventFailedAction; diagnostic: string | null; }>([
    {
      title: 'the inline contents of the action',
      failedAction: { ...buildSpecFailedAction({ packageName: 'lib' }), stderr: { kind: 'contents', text: 'inline' } },
      diagnostic: 'inline',
    },
    {
      title: 'null for a stderr file the shell could not read',
      failedAction: {
        ...buildSpecFailedAction({ packageName: 'lib' }),
        stderr: { kind: 'file', uri: 'file:///unread' },
      },
      diagnostic: null,
    },
    {
      title: 'null for an action that printed nothing',
      failedAction: { ...buildSpecFailedAction({ packageName: 'lib' }), stderr: null },
      diagnostic: null,
    },
    {
      title: 'at most DIAGNOSTIC_MAX_LENGTH characters of a long text',
      failedAction: {
        ...buildSpecFailedAction({ packageName: 'lib' }),
        stderr: { kind: 'contents', text: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH + 10) },
      },
      diagnostic: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH),
    },
  ])('takes as diagnostic $title', (testCase) =>
  {
    const [outcome] = toCrateRunOutcomes({
      crates: [buildSpecCheckCrate({ name: 'lib' })],
      events: { builtLabels: [], failedActions: [testCase.failedAction] },
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: 'from the file' },
    });

    expect(outcome).toMatchObject({ kind: 'step-failed', diagnostic: testCase.diagnostic });
  });

  it('names the direct dependencies not built, also one not built for a dependency of its own', () =>
  {
    const crates = [
      buildSpecCheckCrate({ name: 'base' }),
      buildSpecCheckCrate({ name: 'util' }),
      buildSpecCheckCrate({ name: 'lib', dependencyNames: ['base'] }),
      buildSpecCheckCrate({ name: 'app', dependencyNames: ['lib', 'util'] }),
    ];
    const events: BuildEventSummary = {
      builtLabels: ['//util:util'],
      failedActions: [buildSpecFailedAction({ packageName: 'base' })],
    };

    const outcomes = toCrateRunOutcomes({
      crates: crates,
      events: events,
      runEnd: { kind: 'timed-out', exitCode: null },
      diagnostics: {},
    });

    expect(outcomes).toEqual([
      expect.objectContaining({ name: 'base', kind: 'step-failed' }),
      { name: 'util', kind: 'built' },
      { name: 'lib', kind: 'not-built', cause: { kind: 'dependency', names: ['base'] } },
      { name: 'app', kind: 'not-built', cause: { kind: 'dependency', names: ['lib'] } },
    ]);
  });

  it.each<{ title: string; runEnd: Parameters<typeof toCrateRunOutcomes>[0]['runEnd']; outcome: CrateRunOutcome; }>([
    {
      title: 'timed-out for a run that outlasted its timeout',
      runEnd: { kind: 'timed-out', exitCode: 8 },
      outcome: { name: packageNameSchema.parse('lib'), kind: 'not-built', cause: { kind: 'timed-out' } },
    },
    {
      title: 'the exited end of Bazel',
      runEnd: { kind: 'exited', exitCode: 37 },
      outcome: {
        name: packageNameSchema.parse('lib'),
        kind: 'not-built',
        cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 37 } },
      },
    },
    {
      title: 'the killed end of Bazel',
      runEnd: { kind: 'killed', signal: 'SIGKILL' },
      outcome: {
        name: packageNameSchema.parse('lib'),
        kind: 'not-built',
        cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } },
      },
    },
  ])('answers a crate neither built nor failed nor below a crate not built with $title', (testCase) =>
  {
    expect(toCrateRunOutcomes({
      crates: [buildSpecCheckCrate({ name: 'lib' })],
      events: emptyEvents,
      runEnd: testCase.runEnd,
      diagnostics: {},
    })).toEqual([testCase.outcome]);
  });

  const verdictLib = buildSpecCheckCrate({
    name: 'lib',
    verdictBazelPackage: 'verdict/lib',
    verdictLabel: '//verdict/lib:verdict',
  });

  it('folds a failed action of the verdict binary into the library, whose own target built', () =>
  {
    const events: BuildEventSummary = {
      builtLabels: ['//lib:lib'],
      failedActions: [buildSpecFailedAction({ packageName: 'verdict/lib', mnemonic: 'RattleTheorem' })],
    };

    expect(toCrateRunOutcomes({
      crates: [verdictLib],
      events: events,
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: 'needs a foreign function\n' },
    })).toEqual([
      {
        name: 'lib',
        kind: 'step-failed',
        mnemonic: 'RattleTheorem',
        spawnCode: 'NON_ZERO_EXIT',
        exitCode: 1,
        diagnostic: 'needs a foreign function\n',
      },
    ]);
  });

  it('answers built for a library whose own target and verdict binary both built', () =>
  {
    const events: BuildEventSummary = { builtLabels: ['//lib:lib', '//verdict/lib:verdict'], failedActions: [] };

    expect(toCrateRunOutcomes({
      crates: [verdictLib],
      events: events,
      runEnd: { kind: 'exited', exitCode: 0 },
      diagnostics: {},
    })).toEqual([{ name: 'lib', kind: 'built' }]);
  });

  it('answers not built for a library whose own target built but whose verdict the run never reached', () =>
  {
    const events: BuildEventSummary = { builtLabels: ['//lib:lib'], failedActions: [] };

    expect(toCrateRunOutcomes({
      crates: [verdictLib],
      events: events,
      runEnd: { kind: 'timed-out', exitCode: null },
      diagnostics: {},
    })).toEqual([{ name: 'lib', kind: 'not-built', cause: { kind: 'timed-out' } }]);
  });
});

describe('findRefusedGoal', () =>
{
  const bazelPackage = 'app';

  it.each<{ title: string; path: string; }>([
    { title: 'a path of the execution root', path: 'app/src/lib.rt' },
    { title: 'a path of the output tree', path: 'bazel-out/k8-fastbuild/bin/app/src/lib.rt' },
    {
      title: 'an absolute path with a folder of the crate name before the workspace',
      path: '/home/app/ws/app/src/lib.rt',
    },
  ])('reads the goal and its place relative to the package from $title', (testCase) =>
  {
    expect(findRefusedGoal(formatSpecRefusalDiagnostic({ goal: 'sum_positive', path: testCase.path }), bazelPackage))
      .toEqual({ goal: 'sum_positive', place: { path: 'src/lib.rt', line: 12, column: 5 } });
  });

  it('reads a place in a folder named as the crate inside the package', () =>
  {
    const diagnostic = formatSpecRefusalDiagnostic({ goal: 'add', path: 'app/proofs/app/add.antt' });

    expect(findRefusedGoal(diagnostic, bazelPackage)?.place.path).toBe('proofs/app/add.antt');
  });

  it.each<{ title: string; diagnostic: string; }>([
    { title: 'a text of another form', diagnostic: 'Theorem failed after 3 attempts\n' },
    { title: 'a goal without a place', diagnostic: '    goal add, line 1 : true\n' },
    { title: 'a place below the goal', diagnostic: '    goal add, line 1 : true\n --> app/src/lib.rt:1:1\n' },
    { title: 'the word goal inside a line', diagnostic: ' --> app/src/lib.rt:1:1\nerror: goal `add` failed\n' },
    {
      title: 'a place outside the package',
      diagnostic: formatSpecRefusalDiagnostic({ goal: 'add', path: 'other/src/lib.rt' }),
    },
    {
      title: 'a place in a file the rules do not read',
      diagnostic: formatSpecRefusalDiagnostic({ goal: 'add', path: 'app/BUILD.bazel' }),
    },
    { title: 'a line 0', diagnostic: ' --> app/src/lib.rt:0:1\n    goal add, line 1 : true\n' },
  ])('answers null for $title', (testCase) =>
  {
    expect(findRefusedGoal(testCase.diagnostic, bazelPackage)).toBeNull();
  });

  it('reads the goal and the place of the function from the text Rattle printed in a platform check', () =>
  {
    expect(findRefusedGoal(SPEC_RATTLE_UNANSWERED_GOAL_DIAGNOSTIC, 'bell_example_shout')).toEqual({
      goal: 'overflow_mul-result, line 4 : (greeting_volume.result * 10) < (2 ^ 8)',
      place: { path: 'src/lib.rt', line: 3, column: 1 },
    });
  });

  it('reads the first goal of a text that names several, with the place above it', () =>
  {
    const diagnostic = `${formatSpecRefusalDiagnostic({ goal: 'first', path: 'app/src/lib.rt' })}${
      formatSpecRefusalDiagnostic({ goal: 'second', path: 'app/src/other.rt' })
    }`;

    expect(findRefusedGoal(diagnostic, bazelPackage))
      .toEqual({ goal: 'first', place: { path: 'src/lib.rt', line: 12, column: 5 } });
  });

  it('cuts a goal to the length the contract admits, and never inside a surrogate pair', () =>
  {
    const boundedText = 'g'.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH - 1);
    const goal = `${boundedText}${String.fromCodePoint(0x1d4c1)} : true`;
    const diagnostic = formatSpecRefusalDiagnostic({ goal: goal, path: 'app/src/lib.rt' });

    expect(findRefusedGoal(diagnostic, bazelPackage)?.goal).toBe(boundedText);
  });
});

describe('toPackageCheckResults', () =>
{
  const lib = buildSpecCheckCrate({ name: 'lib', version: '2.1.0' });
  const refusalDiagnostic = formatSpecRefusalDiagnostic({ goal: 'sum_positive', path: 'lib/src/lib.rt' });

  it('answers accepted for a built crate', () =>
  {
    expect(toPackageCheckResults({ crates: [lib], outcomes: [{ name: lib.name, kind: 'built' }] }))
      .toEqual([{ name: 'lib', version: '2.1.0', state: 'accepted' }]);
  });

  it.each<{ mnemonic: string; step: string; }>([
    { mnemonic: 'RattleContracts', step: 'contracts' },
    { mnemonic: 'RattleTheorem', step: 'theorem' },
    { mnemonic: 'RattleTyping', step: 'typing' },
    { mnemonic: 'RattleVerdict', step: 'verdict' },
  ])('answers goal-failed of the step $step for a refusal of $mnemonic', (testCase) =>
  {
    const outcome = buildSpecStepFailedOutcome({
      name: 'lib',
      mnemonic: testCase.mnemonic,
      exitCode: 127,
      diagnostic: refusalDiagnostic,
    });

    expect(toPackageCheckResults({ crates: [lib], outcomes: [outcome] })).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'refused',
        refusal: {
          kind: 'goal-failed',
          step: testCase.step,
          goal: 'sum_positive',
          place: { path: 'src/lib.rt', line: 12, column: 5 },
        },
      },
    ]);
  });

  it.each<{ title: string; diagnostic: string | null; }>([
    { title: 'a text it does not read', diagnostic: 'Theorem failed\n' },
    { title: 'no text', diagnostic: null },
  ])('answers refusal-unread for a proving step that said no in $title', (testCase) =>
  {
    const outcome = buildSpecStepFailedOutcome({
      name: 'lib',
      mnemonic: 'RattleTheorem',
      diagnostic: testCase.diagnostic,
    });

    expect(toPackageCheckResults({ crates: [lib], outcomes: [outcome] })).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'undecided',
        cause: { kind: 'refusal-unread', step: 'theorem', diagnostic: testCase.diagnostic },
      },
    ]);
  });

  it.each<{ title: string; mnemonic: string; spawnCode: string | null; exitCode: number; }>([
    { title: 'an exit code of 0', mnemonic: 'RattleTheorem', spawnCode: 'NON_ZERO_EXIT', exitCode: 0 },
    { title: 'an exit code of 128', mnemonic: 'RattleTyping', spawnCode: 'NON_ZERO_EXIT', exitCode: 128 },
    { title: 'an exit code of a kill', mnemonic: 'RattleVerdict', spawnCode: 'NON_ZERO_EXIT', exitCode: 137 },
    { title: 'another spawn code', mnemonic: 'RattleContracts', spawnCode: 'OUT_OF_MEMORY', exitCode: 1 },
    { title: 'no detail of a spawn', mnemonic: 'RattleTheorem', spawnCode: null, exitCode: 1 },
    { title: 'a compiling step', mnemonic: 'RattleBodies', spawnCode: 'NON_ZERO_EXIT', exitCode: 1 },
    { title: 'a step that takes recorded results', mnemonic: 'RattleTake', spawnCode: 'NON_ZERO_EXIT', exitCode: 1 },
  ])('answers step-failed for $title, even with a goal it reads', (testCase) =>
  {
    const outcome = buildSpecStepFailedOutcome({
      name: 'lib',
      mnemonic: testCase.mnemonic,
      spawnCode: testCase.spawnCode,
      exitCode: testCase.exitCode,
      diagnostic: refusalDiagnostic,
    });

    expect(toPackageCheckResults({ crates: [lib], outcomes: [outcome] })).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'undecided',
        cause: { kind: 'step-failed', mnemonic: testCase.mnemonic, diagnostic: refusalDiagnostic },
      },
    ]);
  });

  it('leaves a library undecided, not accepted, when its verdict binary refuses with a goal it cannot read', () =>
  {
    const crate = buildSpecCheckCrate({
      name: 'lib',
      version: '2.1.0',
      verdictBazelPackage: 'verdict/lib',
      verdictLabel: '//verdict/lib:verdict',
    });
    const outcomes = toCrateRunOutcomes({
      crates: [crate],
      events: {
        builtLabels: ['//lib:lib'],
        failedActions: [buildSpecFailedAction({ packageName: 'verdict/lib', mnemonic: 'RattleTheorem' })],
      },
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: 'error: the program needs a foreign function the library leaves open\n' },
    });

    expect(toPackageCheckResults({ crates: [crate], outcomes: outcomes })).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'undecided',
        cause: {
          kind: 'refusal-unread',
          step: 'theorem',
          diagnostic: 'error: the program needs a foreign function the library leaves open\n',
        },
      },
    ]);
  });

  it('refuses a library whose verdict binary prints a goal it reads, in the library source', () =>
  {
    const crate = buildSpecCheckCrate({
      name: 'lib',
      version: '2.1.0',
      verdictBazelPackage: 'verdict/lib',
      verdictLabel: '//verdict/lib:verdict',
    });
    const outcomes = toCrateRunOutcomes({
      crates: [crate],
      events: {
        builtLabels: ['//lib:lib'],
        failedActions: [buildSpecFailedAction({ packageName: 'verdict/lib', mnemonic: 'RattleVerdict' })],
      },
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: formatSpecRefusalDiagnostic({ goal: 'oracle_true', path: 'lib/src/lib.rt' }) },
    });

    expect(toPackageCheckResults({ crates: [crate], outcomes: outcomes })).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'refused',
        refusal: {
          kind: 'goal-failed',
          step: 'verdict',
          goal: 'oracle_true',
          place: { path: 'src/lib.rt', line: 12, column: 5 },
        },
      },
    ]);
  });

  it('names the first refused dependency in name order, also through a crate between not built for its own', () =>
  {
    const crates = [
      buildSpecCheckCrate({ name: 'zeta', version: '3.0.0' }),
      buildSpecCheckCrate({ name: 'beta', version: '1.2.0' }),
      buildSpecCheckCrate({ name: 'gamma' }),
      buildSpecCheckCrate({ name: 'delta', dependencyNames: ['beta'] }),
      buildSpecCheckCrate({ name: 'app', dependencyNames: ['zeta', 'gamma', 'delta'] }),
    ];
    const outcomes: CrateRunOutcome[] = [
      buildSpecStepFailedOutcome({ name: 'zeta', mnemonic: 'RattleTheorem', diagnostic: 'Theorem failed\n' }),
      buildSpecStepFailedOutcome({
        name: 'beta',
        mnemonic: 'RattleTheorem',
        diagnostic: formatSpecRefusalDiagnostic({ goal: 'len', path: 'beta/src/lib.rt' }),
      }),
      buildSpecStepFailedOutcome({
        name: 'gamma',
        mnemonic: 'RattleContracts',
        diagnostic: formatSpecRefusalDiagnostic({ goal: 'pre', path: 'gamma/specs/pre.antt' }),
      }),
      {
        name: packageNameSchema.parse('delta'),
        kind: 'not-built',
        cause: { kind: 'dependency', names: [packageNameSchema.parse('beta')] },
      },
      {
        name: packageNameSchema.parse('app'),
        kind: 'not-built',
        cause: {
          kind: 'dependency',
          names: ['zeta', 'gamma', 'delta'].map((name) => packageNameSchema.parse(name)),
        },
      },
    ];

    const results = toPackageCheckResults({ crates: crates, outcomes: outcomes });

    expect(results.map((result) => result.name)).toEqual(['zeta', 'beta', 'gamma', 'delta', 'app']);
    expect(results[3]).toEqual({
      name: 'delta',
      version: '1.0.0',
      state: 'refused',
      refusal: { kind: 'dependency-refused', name: 'beta', version: '1.2.0' },
    });
    expect(results[4]).toEqual({
      name: 'app',
      version: '1.0.0',
      state: 'refused',
      refusal: { kind: 'dependency-refused', name: 'delta', version: '1.0.0' },
    });
  });

  it('answers dependency-undecided for dependencies not built of which none is refused', () =>
  {
    const crates = [
      buildSpecCheckCrate({ name: 'base' }),
      buildSpecCheckCrate({ name: 'lib', dependencyNames: ['base'] }),
    ];
    const outcomes: CrateRunOutcome[] = [
      buildSpecStepFailedOutcome({ name: 'base', mnemonic: 'RattleBodies', diagnostic: null }),
      {
        name: packageNameSchema.parse('lib'),
        kind: 'not-built',
        cause: { kind: 'dependency', names: [packageNameSchema.parse('base')] },
      },
    ];

    expect(toPackageCheckResults({ crates: crates, outcomes: outcomes })[1]).toEqual({
      name: 'lib',
      version: '1.0.0',
      state: 'undecided',
      cause: { kind: 'dependency-undecided', names: ['base'] },
    });
  });

  it.each<{ title: string; outcome: CrateRunOutcome; result: PackageCheckResult; }>([
    {
      title: 'timed-out',
      outcome: { name: lib.name, kind: 'not-built', cause: { kind: 'timed-out' } },
      result: { name: lib.name, version: lib.version, state: 'undecided', cause: { kind: 'timed-out' } },
    },
    {
      title: 'bazel-ended with an exited end',
      outcome: {
        name: lib.name,
        kind: 'not-built',
        cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } },
      },
      result: {
        name: lib.name,
        version: lib.version,
        state: 'undecided',
        cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } },
      },
    },
    {
      title: 'bazel-ended with a killed end',
      outcome: {
        name: lib.name,
        kind: 'not-built',
        cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } },
      },
      result: {
        name: lib.name,
        version: lib.version,
        state: 'undecided',
        cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } },
      },
    },
  ])('answers undecided with $title', (testCase) =>
  {
    expect(toPackageCheckResults({ crates: [lib], outcomes: [testCase.outcome] })).toEqual([testCase.result]);
  });

  it('maps the events of a run of a project to one result per crate, the root last', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const eventLines = [
      { id: { targetCompleted: { label: '//base:base' } }, completed: { success: true } },
      {
        id: {
          actionCompleted: { primaryOutput: 'bazel-out/k8-fastbuild/bin/lib/lib.theorem', label: '//lib:lib.tests' },
        },
        action: {
          type: 'RattleTheorem',
          exitCode: 1,
          stderr: { name: 'stderr', uri: SPEC_STDERR_URI },
          failureDetail: { spawn: { code: 'NON_ZERO_EXIT', spawnExitCode: 1 } },
        },
      },
      { id: { targetCompleted: { label: '//lib:lib' } }, completed: {} },
      { id: { targetCompleted: { label: '//app:app' } }, aborted: { reason: 'SKIPPED' } },
    ];
    const crates = [
      buildSpecCheckCrate({ name: 'base' }),
      buildSpecCheckCrate({ name: 'lib', dependencyNames: ['base'] }),
      buildSpecCheckCrate({ name: 'app', dependencyNames: ['lib'] }),
    ];

    const outcomes = toCrateRunOutcomes({
      crates: crates,
      events: parseBuildEvents(eventLines.map((event) => JSON.stringify(event)).join('\n')),
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: { [SPEC_STDERR_URI]: formatSpecRefusalDiagnostic({ goal: 'sum_positive', path: 'lib/src/sum.rt' }) },
    });

    expect(toPackageCheckResults({ crates: crates, outcomes: outcomes })).toEqual([
      { name: 'base', version: '1.0.0', state: 'accepted' },
      {
        name: 'lib',
        version: '1.0.0',
        state: 'refused',
        refusal: {
          kind: 'goal-failed',
          step: 'theorem',
          goal: 'sum_positive',
          place: { path: 'src/sum.rt', line: 12, column: 5 },
        },
      },
      {
        name: 'app',
        version: '1.0.0',
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: 'lib', version: '1.0.0' },
      },
    ]);
  });

  it('refuses a crate whose label Bazel built above a dependency refused under a target of its own', () =>
  {
    const crates = [
      buildSpecCheckCrate({ name: 'base' }),
      buildSpecCheckCrate({ name: 'app', dependencyNames: ['base'] }),
    ];
    const outcomes = toCrateRunOutcomes({
      crates: crates,
      events: {
        builtLabels: ['//base:base', '//app:app'],
        failedActions: [buildSpecFailedAction({ packageName: 'base' })],
      },
      runEnd: { kind: 'exited', exitCode: 1 },
      diagnostics: {
        [SPEC_STDERR_URI]: formatSpecRefusalDiagnostic({ goal: 'sum_positive', path: 'base/src/sum.rt' }),
      },
    });

    expect(toPackageCheckResults({ crates: crates, outcomes: outcomes })[1]).toEqual({
      name: 'app',
      version: '1.0.0',
      state: 'refused',
      refusal: { kind: 'dependency-refused', name: 'base', version: '1.0.0' },
    });
  });
});

describe('getCheckExitStatus', () =>
{
  const accepted: PackageCheckResult = {
    name: packageNameSchema.parse('base'),
    version: versionSchema.parse('1.0.0'),
    state: 'accepted',
  };
  const undecided: PackageCheckResult = {
    name: packageNameSchema.parse('lib'),
    version: versionSchema.parse('1.0.0'),
    state: 'undecided',
    cause: { kind: 'timed-out' },
  };
  const refused: PackageCheckResult = {
    name: packageNameSchema.parse('app'),
    version: versionSchema.parse('1.0.0'),
    state: 'refused',
    refusal: {
      kind: 'dependency-refused',
      name: packageNameSchema.parse('lib'),
      version: versionSchema.parse('1.0.0'),
    },
  };

  it.each<{ title: string; results: PackageCheckResult[]; status: number; }>([
    { title: '0 when every package is accepted', results: [accepted], status: 0 },
    {
      title: '2 when any package is refused, also beside an undecided one',
      results: [accepted, undecided, refused],
      status: 2,
    },
    { title: '3 when none is refused and any is undecided', results: [accepted, undecided], status: 3 },
  ])('answers $title', (testCase) =>
  {
    expect(getCheckExitStatus(testCase.results)).toBe(testCase.status);
  });
});

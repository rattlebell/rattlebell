import { describe, expect, it } from 'vitest';

import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';
import type { OpenAssumption, SourcePlace } from '@rattlebell/contract/platform-checks';
import type { BuildEventFailedAction, BuildEventSummary } from './build-events.ts';
import type { CrateRunOutcome, PackageCheckResult, TargetRunOutcome } from './check-outcome.ts';
import type { WorkspaceCrate, WorkspaceCrateKind } from './workspace-plan.ts';

import { checkCommandRefusalSchema } from '@rattlebell/contract/command-json';
import {
  CHECK_GOAL_MAX_COUNT,
  CHECK_SOURCE_MESSAGE_MAX_LENGTH,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from '@rattlebell/contract/limits';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { parseBuildEvents } from './build-events.ts';
import {
  countDecidedCrates,
  DIAGNOSTIC_MAX_LENGTH,
  getCheckExitStatus,
  hasCrateLeftOpen,
  toCrateRunOutcomes,
  toPackageCheckResults,
} from './check-outcome.ts';
import {
  SPEC_ERRORS_BAZEL_PACKAGE,
  specFalseContractsText,
  specHolesText,
  specTypeErrorText,
  specUnansweredGoalsText,
  specUnknownNameText,
  specUnknownPrefixText,
} from './rattle-errors.fixtures.ts';
import { buildSpecWorkspaceCrate } from './workspace-plan.fixtures.ts';

const SPEC_STDERR_URI = 'file:///cache/execroot/_main/bazel-out/_tmp/actions/stderr-1';

const SPEC_GOAL = 'sum_positive, line 12 : 0 < result';

const specBuilt: TargetRunOutcome = { kind: 'built' };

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

const buildSpecEvents = (events: Partial<BuildEventSummary>): BuildEventSummary =>
{
  return { builtLabels: [], failedActions: [], bodiesFileUris: {}, ...events };
};

// What the bodies files of a run declare: global as Rattle writes it, and nothing in every library but those named.
const buildSpecDeclarations = (
  crates: WorkspaceCrate[],
  declarationsByCrateName: Record<string, OpenAssumption[]> = {},
): Record<string, OpenAssumption[]> =>
{
  const crateEntries = crates.map((crate): [string, OpenAssumption[]] =>
  {
    return [`${crate.name}/${crate.name}.rtb`, declarationsByCrateName[crate.name] ?? []];
  });

  return {
    'external/rattle+/library/global/global.rtb': [{ kind: 'extern-item', name: 'global::allocate' }],
    ...Object.fromEntries(crateEntries),
  };
};

const runSpecOutcomes = (params: {
  crates: WorkspaceCrate[];
  events: Partial<BuildEventSummary>;
  runEnd?: ChildProcessEnd;
  // The text of the stderr file every failed action of buildSpecFailedAction names.
  diagnostic?: string;
  declarations?: Record<string, OpenAssumption[] | null>;
}): CrateRunOutcome[] =>
{
  return toCrateRunOutcomes({
    crates: params.crates,
    events: buildSpecEvents(params.events),
    runEnd: params.runEnd ?? { kind: 'exited', exitCode: 1 },
    diagnostics: params.diagnostic === undefined ? {} : { [SPEC_STDERR_URI]: params.diagnostic },
    declarations: params.declarations ?? buildSpecDeclarations(params.crates),
  });
};

const runSpecResults = (params: Parameters<typeof runSpecOutcomes>[0]): PackageCheckResult[] =>
{
  return toPackageCheckResults(runSpecOutcomes(params));
};

const buildSpecRunOutcome = (params: {
  crate: WorkspaceCrate;
  ownOutcome: TargetRunOutcome;
  verdictOutcome?: TargetRunOutcome;
  declarations?: OpenAssumption[] | null;
}): CrateRunOutcome =>
{
  return {
    crate: params.crate,
    ownOutcome: params.ownOutcome,
    verdictOutcome: params.verdictOutcome ?? params.ownOutcome,
    declarations: params.declarations === undefined ? [] : params.declarations,
  };
};

const buildSpecStepFailedOutcome = (params: {
  mnemonic: string;
  spawnCode?: string | null;
  exitCode?: number;
  text: string | null;
}): TargetRunOutcome =>
{
  return {
    kind: 'step-failed',
    mnemonic: params.mnemonic,
    spawnCode: params.spawnCode === undefined ? 'NON_ZERO_EXIT' : params.spawnCode,
    exitCode: params.exitCode ?? 1,
    text: params.text,
  };
};

const buildSpecBelowNotBuiltOutcome = (dependencyNames: string[]): TargetRunOutcome =>
{
  return {
    kind: 'not-built',
    cause: { kind: 'dependency', names: dependencyNames.map((name) => packageNameSchema.parse(name)) },
  };
};

// The form of Rattle 3237c14 for a goal that no proof answers, as the first platform checks printed it.
const formatSpecRefusalDiagnostic = (params: {
  // All that stands after the word goal.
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

// The form of Rattle 3237c14 for the verdict of a program that uses items no crate defines.
const formatSpecExternItemDiagnostic = (paths: string[]): string =>
{
  return paths.map((path) =>
  {
    return `error: the program uses \`${path}\`, which is declared in an \`extern "Rattle"\` block and which no crate defines\n`;
  }).join('');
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
  const lib = buildSpecWorkspaceCrate({ name: 'lib' });

  it('answers built for each target whose label Bazel built while no action of its own failed', () =>
  {
    const outcomes = runSpecOutcomes({
      crates: [lib],
      events: {
        builtLabels: ['//lib:lib', '//verdict/lib:verdict'],
        failedActions: [buildSpecFailedAction({ packageName: 'other' })],
      },
    });

    expect(outcomes).toEqual([
      { crate: lib, ownOutcome: specBuilt, verdictOutcome: specBuilt, declarations: [] },
    ]);
  });

  it('answers step-failed for a target whose label Bazel built beside a failed action of its own', () =>
  {
    const [outcome] = runSpecOutcomes({
      crates: [lib],
      events: { builtLabels: ['//lib:lib'], failedActions: [buildSpecFailedAction({ packageName: 'lib' })] },
    });

    expect(outcome?.ownOutcome).toEqual({
      kind: 'step-failed',
      mnemonic: 'RattleTheorem',
      spawnCode: 'NON_ZERO_EXIT',
      exitCode: 1,
      text: null,
    });
  });

  it('matches a failed action by the Bazel package of the target, not by the name of the crate', () =>
  {
    const crate: WorkspaceCrate = { ...lib, ownTarget: { bazelPackage: 'lib_folder', label: '//lib_folder:lib' } };

    const [outcome] = runSpecOutcomes({
      crates: [crate],
      events: {
        failedActions: [
          buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleBodies' }),
          buildSpecFailedAction({ packageName: 'lib_folder', mnemonic: 'RattleTheorem' }),
        ],
      },
    });

    expect(outcome?.ownOutcome).toMatchObject({ kind: 'step-failed', mnemonic: 'RattleTheorem' });
  });

  it('answers the first failed action of the target with its text, before its dependencies', () =>
  {
    const outcomes = runSpecOutcomes({
      crates: [
        buildSpecWorkspaceCrate({ name: 'base' }),
        buildSpecWorkspaceCrate({ name: 'lib', dependencyNames: ['base'] }),
      ],
      events: {
        failedActions: [
          buildSpecFailedAction({ packageName: 'other' }),
          buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleContracts' }),
          buildSpecFailedAction({ packageName: 'lib', mnemonic: 'RattleBodies' }),
        ],
      },
      diagnostic: 'error: contracts\n',
    });

    expect(outcomes[1]?.ownOutcome).toEqual({
      kind: 'step-failed',
      mnemonic: 'RattleContracts',
      spawnCode: 'NON_ZERO_EXIT',
      exitCode: 1,
      text: 'error: contracts\n',
    });
  });

  it.each<{ title: string; failedAction: BuildEventFailedAction; text: string | null; }>([
    {
      title: 'the inline contents of the action',
      failedAction: { ...buildSpecFailedAction({ packageName: 'lib' }), stderr: { kind: 'contents', text: 'inline' } },
      text: 'inline',
    },
    {
      title: 'null for a stderr file the shell could not read',
      failedAction: {
        ...buildSpecFailedAction({ packageName: 'lib' }),
        stderr: { kind: 'file', uri: 'file:///unread' },
      },
      text: null,
    },
    {
      title: 'null for an action that printed nothing',
      failedAction: { ...buildSpecFailedAction({ packageName: 'lib' }), stderr: null },
      text: null,
    },
    {
      title: 'a text longer than a diagnostic whole',
      failedAction: {
        ...buildSpecFailedAction({ packageName: 'lib' }),
        stderr: { kind: 'contents', text: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH + 10) },
      },
      text: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH + 10),
    },
  ])('takes as text $title', (testCase) =>
  {
    const [outcome] = runSpecOutcomes({
      crates: [lib],
      events: { failedActions: [testCase.failedAction] },
      diagnostic: 'from the file',
    });

    expect(outcome?.ownOutcome).toMatchObject({ kind: 'step-failed', text: testCase.text });
  });

  it('names the direct dependencies not built, also one not built for a dependency of its own', () =>
  {
    const outcomes = runSpecOutcomes({
      crates: [
        buildSpecWorkspaceCrate({ name: 'base' }),
        buildSpecWorkspaceCrate({ name: 'util' }),
        buildSpecWorkspaceCrate({ name: 'lib', dependencyNames: ['base'] }),
        buildSpecWorkspaceCrate({ name: 'app', kind: 'program', dependencyNames: ['lib', 'util'] }),
      ],
      events: {
        builtLabels: ['//util:util'],
        failedActions: [buildSpecFailedAction({ packageName: 'base' })],
      },
      runEnd: { kind: 'timed-out', exitCode: null },
    });

    expect(outcomes.map((outcome) => outcome.ownOutcome)).toEqual([
      expect.objectContaining({ kind: 'step-failed' }),
      specBuilt,
      buildSpecBelowNotBuiltOutcome(['base']),
      buildSpecBelowNotBuiltOutcome(['lib']),
    ]);
  });

  it('waits for the own target of a crate below, never for its verdict', () =>
  {
    const app = buildSpecWorkspaceCrate({ name: 'app', kind: 'program', dependencyNames: ['base'] });

    const outcomes = runSpecOutcomes({
      crates: [buildSpecWorkspaceCrate({ name: 'base' }), app],
      events: {
        builtLabels: ['//base:base', '//app:app'],
        failedActions: [buildSpecFailedAction({ packageName: 'verdict/base', mnemonic: 'RattleVerdict' })],
      },
    });

    expect(outcomes[0]).toMatchObject({ ownOutcome: specBuilt, verdictOutcome: { kind: 'step-failed' } });
    expect(outcomes[1]).toEqual({ crate: app, ownOutcome: specBuilt, verdictOutcome: specBuilt, declarations: [] });
  });

  it.each<{ title: string; runEnd: ChildProcessEnd; outcome: TargetRunOutcome; }>([
    {
      title: 'timed-out for a run that outlasted its timeout',
      runEnd: { kind: 'timed-out', exitCode: 8 },
      outcome: { kind: 'not-built', cause: { kind: 'timed-out' } },
    },
    {
      title: 'the exited end of Bazel',
      runEnd: { kind: 'exited', exitCode: 37 },
      outcome: { kind: 'not-built', cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 37 } } },
    },
    {
      title: 'the killed end of Bazel',
      runEnd: { kind: 'killed', signal: 'SIGKILL' },
      outcome: { kind: 'not-built', cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } } },
    },
  ])('answers a target neither built nor failed nor below a crate not built with $title', (testCase) =>
  {
    const [outcome] = runSpecOutcomes({ crates: [lib], events: {}, runEnd: testCase.runEnd });

    expect(outcome).toMatchObject({ ownOutcome: testCase.outcome, verdictOutcome: testCase.outcome });
  });

  it('carries what the bodies file of the library declares', () =>
  {
    const declared: OpenAssumption[] = [{ kind: 'extern-item', name: 'lib::area' }];

    const [outcome] = runSpecOutcomes({
      crates: [lib],
      events: {},
      declarations: buildSpecDeclarations([lib], { lib: declared }),
    });

    expect(outcome?.declarations).toEqual(declared);
  });

  it('carries null for a library whose bodies file was not read', () =>
  {
    const [outcome] = runSpecOutcomes({ crates: [lib], events: {}, declarations: {} });

    expect(outcome?.declarations).toBeNull();
  });
});

describe('toPackageCheckResults for the text of a failed step', () =>
{
  const spikes = buildSpecWorkspaceCrate({ name: SPEC_ERRORS_BAZEL_PACKAGE });

  const decideSpecStep = (params: {
    text: string;
    mnemonic?: string;
    crate?: WorkspaceCrate;
  }): PackageCheckResult | undefined =>
  {
    const outcome = buildSpecRunOutcome({
      crate: params.crate ?? spikes,
      ownOutcome: buildSpecStepFailedOutcome({ mnemonic: params.mnemonic ?? 'RattleTheorem', text: params.text }),
    });

    return toPackageCheckResults([outcome])[0];
  };

  it('names the goal and the place of the function from the text Rattle printed in a platform check', () =>
  {
    const goal = {
      goal: 'overflow_mul-result, line 4 : (greeting_volume.result * 10) < (2 ^ 8)',
      place: { path: 'src/lib.rt', line: 3, column: 1 },
    };

    expect(decideSpecStep({
      text: SPEC_RATTLE_UNANSWERED_GOAL_DIAGNOSTIC,
      crate: buildSpecWorkspaceCrate({ name: 'bell_example_shout' }),
    })).toMatchObject({
      state: 'refused',
      refusal: { kind: 'goal-failed', step: 'theorem', ...goal },
      goals: [goal],
    });
  });

  it('names every goal of every function, the first one as the goal of the refusal', () =>
  {
    const text = specFalseContractsText.replace('found 2 errors\n', specUnansweredGoalsText);
    const result = decideSpecStep({ text: text });
    const goals = result?.state === 'refused' ? result.goals ?? [] : [];

    expect(goals.map((goal) => [goal.goal.split(' : ')[0], goal.place.line])).toEqual([
      ['returns, line 5', 2],
      ['overflow_add-result, line 9', 8],
      ['loop-x-finite, line 17', 13],
      ['overflow_add-count, line 19', 13],
      ['returns, line 22', 13],
    ]);
    expect(result).toMatchObject({ refusal: { kind: 'goal-failed', ...goals[0] } });
  });

  it('names at most as many goals as the contract takes', () =>
  {
    const goalLines = Array.from({ length: CHECK_GOAL_MAX_COUNT + 1 }, (_, index) => `    goal g${index} : true\n`);
    const result = decideSpecStep({
      text: `error: \`f\` has goals that proofs/ doesn't answer\n --> spikes/src/lib.rt:3:1\n${goalLines.join('')}`,
    });

    expect(result?.state === 'refused' ? result.goals : null).toHaveLength(CHECK_GOAL_MAX_COUNT);
  });

  it('cuts a goal to the length the contract admits, and never inside a surrogate pair', () =>
  {
    const boundedText = `g : ${'t'.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH - 5)}`;
    const goal = `${boundedText}${String.fromCodePoint(0x1d4c1)}`;

    expect(decideSpecStep({ text: formatSpecRefusalDiagnostic({ goal: goal, path: 'spikes/src/lib.rt' }) }))
      .toMatchObject({ refusal: { goal: boundedText }, goals: [{ goal: boundedText }] });
  });

  it('stays undecided for a goal without a place in the package, also beside a mistake that has one', () =>
  {
    const text = formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'other/src/lib.rt' }).replace(
      'found 1 error\n',
      specUnknownNameText,
    );

    expect(decideSpecStep({ text: text })).toMatchObject({
      state: 'undecided',
      cause: { kind: 'refusal-unread', step: 'theorem', diagnostic: text },
    });
  });

  it('names the goals with a place in the package past one without', () =>
  {
    const text = formatSpecRefusalDiagnostic({ goal: 'far : true', path: 'other/src/lib.rt' }).replace(
      'found 1 error\n',
      formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'spikes/src/lib.rt' }),
    );
    const goal = { goal: SPEC_GOAL, place: { path: 'src/lib.rt', line: 12, column: 5 } };

    expect(decideSpecStep({ text: text })).toMatchObject({
      state: 'refused',
      refusal: { kind: 'goal-failed', ...goal },
      goals: [goal],
    });
  });

  it.each<{ title: string; mnemonic: string; text: string; message: string; place: SourcePlace; }>([
    {
      title: 'a misspelled name in specs/',
      mnemonic: 'RattleContracts',
      text: specUnknownNameText,
      message: '`lbt` is not in scope',
      place: { path: 'specs/Lib.antt', line: 7, column: 20 },
    },
    {
      title: 'a type error in a compiling step',
      mnemonic: 'RattleBodies',
      text: specTypeErrorText,
      message: 'expected `u8`, found `bool`',
      place: { path: 'src/lib.rt', line: 9, column: 13 },
    },
    {
      title: 'the first of two holes',
      mnemonic: 'RattleTheorem',
      text: specHolesText,
      message: 'this hole needs `known.if-x-y.value ≡ larger known.args.x known.args.y`',
      place: { path: 'proofs/Lib.antt', line: 8, column: 21 },
    },
    {
      title: 'a mistake behind a fault of the compiler and an error without a place',
      mnemonic: 'RattleTheorem',
      text: `error: compiler bug: no\n --> spikes/src/lib.rt:2:1\n\nerror: no place\n\n${specUnknownNameText}`,
      message: '`lbt` is not in scope',
      place: { path: 'specs/Lib.antt', line: 7, column: 20 },
    },
  ])('refuses as source-rejected for $title', (testCase) =>
  {
    expect(decideSpecStep({ text: testCase.text, mnemonic: testCase.mnemonic })).toEqual({
      name: 'spikes',
      version: '1.0.0',
      state: 'refused',
      refusal: { kind: 'source-rejected', message: testCase.message, place: testCase.place },
    });
  });

  it('cuts the message of a rejected source to the length the contract admits', () =>
  {
    const text = `error: ${'m'.repeat(CHECK_SOURCE_MESSAGE_MAX_LENGTH + 1)}\n --> spikes/src/lib.rt:2:1\n`;

    expect(decideSpecStep({ text: text }))
      .toMatchObject({ refusal: { message: 'm'.repeat(CHECK_SOURCE_MESSAGE_MAX_LENGTH) } });
  });

  it.each<{ title: string; mnemonic: string; text: string; cause: object; }>([
    {
      title: 'a fault of the compiler in a proving step',
      mnemonic: 'RattleTheorem',
      text: 'error: internal error: no such local\n --> spikes/src/lib.rt:2:1\n',
      cause: { kind: 'refusal-unread', step: 'theorem' },
    },
    {
      title: 'a fault of the compiler in a compiling step',
      mnemonic: 'RattleBodies',
      text: 'error: compiler bug: no\n --> spikes/src/lib.rt:2:1\n',
      cause: { kind: 'step-failed', mnemonic: 'RattleBodies' },
    },
    {
      title: 'an error without a place',
      mnemonic: 'RattleTheorem',
      text: specUnknownPrefixText,
      cause: { kind: 'refusal-unread', step: 'theorem' },
    },
    {
      title: 'an error in another package',
      mnemonic: 'RattleBodies',
      text: 'error: no\n --> geometry/src/lib.rt:2:1\n',
      cause: { kind: 'step-failed', mnemonic: 'RattleBodies' },
    },
    {
      title: 'a step that is none of Rattle',
      mnemonic: 'CppLink',
      text: specTypeErrorText,
      cause: { kind: 'step-failed', mnemonic: 'CppLink' },
    },
  ])('stays undecided for $title', (testCase) =>
  {
    expect(decideSpecStep({ text: testCase.text, mnemonic: testCase.mnemonic })).toMatchObject({
      state: 'undecided',
      cause: { ...testCase.cause, diagnostic: testCase.text },
    });
  });

  it.each(['RattleTheorem', 'RattleObject'])(
    'keeps DIAGNOSTIC_MAX_LENGTH characters of a long text of %s',
    (mnemonic) =>
    {
      expect(decideSpecStep({ text: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH + 10), mnemonic: mnemonic }))
        .toMatchObject({ state: 'undecided', cause: { diagnostic: 'x'.repeat(DIAGNOSTIC_MAX_LENGTH) } });
    },
  );

  it('reads a goal that stands past the bound of a diagnostic', () =>
  {
    const text = `${'x'.repeat(DIAGNOSTIC_MAX_LENGTH)}\n${specFalseContractsText}`;

    expect(decideSpecStep({ text: text })).toMatchObject({ state: 'refused', refusal: { kind: 'goal-failed' } });
  });

  it('leaves each package of a chain above a rejected source undecided', () =>
  {
    const results = toPackageCheckResults([
      buildSpecRunOutcome({
        crate: spikes,
        ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleContracts', text: specUnknownNameText }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'middle', dependencyNames: ['spikes'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['spikes']),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'top', dependencyNames: ['middle'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['middle']),
      }),
    ]);

    expect(results).toMatchObject([
      { state: 'refused', refusal: { kind: 'source-rejected' } },
      { state: 'undecided', cause: { kind: 'dependency-undecided', names: ['spikes'] } },
      { state: 'undecided', cause: { kind: 'dependency-undecided', names: ['middle'] } },
    ]);
  });

  it('names the dependency with a failed goal above one of each kind', () =>
  {
    const results = toPackageCheckResults([
      buildSpecRunOutcome({
        crate: spikes,
        ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleContracts', text: specUnknownNameText }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'zeta' }),
        ownOutcome: buildSpecStepFailedOutcome({
          mnemonic: 'RattleTheorem',
          text: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'zeta/src/lib.rt' }),
        }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'top', dependencyNames: ['spikes', 'zeta'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['spikes', 'zeta']),
      }),
    ]);

    expect(results[2]).toMatchObject({ state: 'refused', refusal: { kind: 'dependency-refused', name: 'zeta' } });
  });
});

describe('toPackageCheckResults', () =>
{
  const lib = buildSpecWorkspaceCrate({ name: 'lib', version: '2.1.0' });
  const refusalDiagnostic = formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'lib/src/lib.rt' });

  it('answers accepted for a crate whose verdict passed and that declares nothing', () =>
  {
    const outcome = buildSpecRunOutcome({ crate: lib, ownOutcome: specBuilt });

    expect(toPackageCheckResults([outcome])).toEqual([{ name: 'lib', version: '2.1.0', state: 'accepted' }]);
  });

  it.each<{ mnemonic: string; step: string; }>([
    { mnemonic: 'RattleContracts', step: 'contracts' },
    { mnemonic: 'RattleTheorem', step: 'theorem' },
    { mnemonic: 'RattleTyping', step: 'typing' },
    { mnemonic: 'RattleVerdict', step: 'verdict' },
  ])('answers goal-failed of the step $step for a refusal of $mnemonic', (testCase) =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: buildSpecStepFailedOutcome({
        mnemonic: testCase.mnemonic,
        exitCode: 127,
        text: refusalDiagnostic,
      }),
    });
    const goal = { goal: SPEC_GOAL, place: { path: 'src/lib.rt', line: 12, column: 5 } };

    expect(toPackageCheckResults([outcome])).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'refused',
        refusal: { kind: 'goal-failed', step: testCase.step, ...goal },
        goals: [goal],
      },
    ]);
  });

  it.each<{ title: string; diagnostic: string | null; }>([
    { title: 'a text it does not read', diagnostic: 'Theorem failed\n' },
    { title: 'no text', diagnostic: null },
  ])('answers refusal-unread for a proving step that said no in $title', (testCase) =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleTheorem', text: testCase.diagnostic }),
    });

    expect(toPackageCheckResults([outcome])).toEqual([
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
  ])('answers step-failed for $title, even with a goal and an open item it reads', (testCase) =>
  {
    const diagnostic = `${formatSpecExternItemDiagnostic(['lib::extern-area'])}${refusalDiagnostic}`;
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: buildSpecStepFailedOutcome({
        mnemonic: testCase.mnemonic,
        spawnCode: testCase.spawnCode,
        exitCode: testCase.exitCode,
        text: diagnostic,
      }),
    });

    expect(toPackageCheckResults([outcome])).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'undecided',
        cause: { kind: 'step-failed', mnemonic: testCase.mnemonic, diagnostic: diagnostic },
      },
    ]);
  });

  it('names the first refused dependency in name order, also through a crate between not built for its own', () =>
  {
    const outcomes = [
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'zeta', version: '3.0.0' }),
        ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleTheorem', text: 'Theorem failed\n' }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'beta', version: '1.2.0' }),
        ownOutcome: buildSpecStepFailedOutcome({
          mnemonic: 'RattleTheorem',
          text: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'beta/src/lib.rt' }),
        }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'gamma' }),
        ownOutcome: buildSpecStepFailedOutcome({
          mnemonic: 'RattleContracts',
          text: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'gamma/specs/pre.antt' }),
        }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'delta', dependencyNames: ['beta'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['beta']),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'app', dependencyNames: ['zeta', 'gamma', 'delta'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['zeta', 'gamma', 'delta']),
      }),
    ];

    const results = toPackageCheckResults(outcomes);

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
    const outcomes = [
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'base' }),
        ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleBodies', text: null }),
      }),
      buildSpecRunOutcome({
        crate: buildSpecWorkspaceCrate({ name: 'lib', dependencyNames: ['base'] }),
        ownOutcome: buildSpecBelowNotBuiltOutcome(['base']),
      }),
    ];

    expect(toPackageCheckResults(outcomes)[1]).toEqual({
      name: 'lib',
      version: '1.0.0',
      state: 'undecided',
      cause: { kind: 'dependency-undecided', names: ['base'] },
    });
  });

  it.each<{ title: string; ownOutcome: TargetRunOutcome; verdictOutcome: TargetRunOutcome; cause: unknown; }>([
    {
      title: 'timed-out',
      ownOutcome: { kind: 'not-built', cause: { kind: 'timed-out' } },
      verdictOutcome: { kind: 'not-built', cause: { kind: 'timed-out' } },
      cause: { kind: 'timed-out' },
    },
    {
      title: 'timed-out for a library whose own target built and whose verdict the run never reached',
      ownOutcome: specBuilt,
      verdictOutcome: { kind: 'not-built', cause: { kind: 'timed-out' } },
      cause: { kind: 'timed-out' },
    },
    {
      title: 'bazel-ended with an exited end',
      ownOutcome: specBuilt,
      verdictOutcome: { kind: 'not-built', cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } } },
      cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } },
    },
    {
      title: 'bazel-ended with a killed end',
      ownOutcome: { kind: 'not-built', cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } } },
      verdictOutcome: { kind: 'not-built', cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } } },
      cause: { kind: 'bazel-ended', end: { kind: 'killed', signal: 'SIGKILL' } },
    },
  ])('answers undecided with $title', (testCase) =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: testCase.ownOutcome,
      verdictOutcome: testCase.verdictOutcome,
    });

    expect(toPackageCheckResults([outcome]))
      .toEqual([{ name: 'lib', version: '2.1.0', state: 'undecided', cause: testCase.cause }]);
  });

  it('refuses a library for the items its verdict names, then those its bodies file declares, each name once', () =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: specBuilt,
      verdictOutcome: buildSpecStepFailedOutcome({
        mnemonic: 'RattleVerdict',
        text: formatSpecExternItemDiagnostic(['other::extern-size', 'lib::extern-area']),
      }),
      declarations: [{ kind: 'foreign', name: 'lib::getpid' }, { kind: 'extern-item', name: 'lib::area' }],
    });

    expect(toPackageCheckResults([outcome])).toEqual([
      {
        name: 'lib',
        version: '2.1.0',
        state: 'refused',
        refusal: {
          kind: 'assumption-open',
          assumptions: [
            { kind: 'extern-item', name: 'other::size' },
            { kind: 'extern-item', name: 'lib::area' },
            { kind: 'foreign', name: 'lib::getpid' },
          ],
        },
      },
    ]);
  });

  it.each<{ title: string; verdictOutcome: TargetRunOutcome; }>([
    { title: 'its verdict passed', verdictOutcome: specBuilt },
    { title: 'its verdict never ran', verdictOutcome: { kind: 'not-built', cause: { kind: 'timed-out' } } },
    {
      title: 'its verdict failed with a goal',
      verdictOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleVerdict', text: refusalDiagnostic }),
    },
  ])('refuses a library that declares an item where $title', (testCase) =>
  {
    const items: OpenAssumption[] = [{ kind: 'extern-item', name: 'lib::unused' }];
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: specBuilt,
      verdictOutcome: testCase.verdictOutcome,
      declarations: items,
    });

    expect(toPackageCheckResults([outcome])[0]).toMatchObject({
      state: 'refused',
      refusal: { kind: 'assumption-open', assumptions: items },
    });
  });

  it('decides a library whose own target failed by that failure, whatever it declares', () =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleTheorem', text: refusalDiagnostic }),
      declarations: [{ kind: 'extern-item', name: 'lib::area' }],
    });

    expect(toPackageCheckResults([outcome])[0]).toMatchObject({
      state: 'refused',
      refusal: { kind: 'goal-failed', step: 'theorem' },
    });
  });

  it.each<{ title: string; verdictOutcome: TargetRunOutcome; result: object; }>([
    {
      title: 'a verdict that names an item refuses with it',
      verdictOutcome: buildSpecStepFailedOutcome({
        mnemonic: 'RattleVerdict',
        text: formatSpecExternItemDiagnostic(['lib::extern-area']),
      }),
      result: {
        state: 'refused',
        refusal: { kind: 'assumption-open', assumptions: [{ kind: 'extern-item', name: 'lib::area' }] },
      },
    },
    {
      title: 'a verdict with a goal refuses with the goal',
      verdictOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleVerdict', text: refusalDiagnostic }),
      result: { state: 'refused', refusal: { kind: 'goal-failed', step: 'verdict', goal: SPEC_GOAL } },
    },
    {
      title: 'a verdict with an unread text stays undecided for that text',
      verdictOutcome: buildSpecStepFailedOutcome({ mnemonic: 'RattleVerdict', text: 'error: no\n' }),
      result: { state: 'undecided', cause: { kind: 'refusal-unread', step: 'verdict' } },
    },
    {
      title: 'a verdict that passed accepts nothing',
      verdictOutcome: specBuilt,
      result: { state: 'undecided', cause: { kind: 'declarations-unread' } },
    },
  ])('beside an unreadable bodies file, $title', (testCase) =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: specBuilt,
      verdictOutcome: testCase.verdictOutcome,
      declarations: null,
    });

    expect(toPackageCheckResults([outcome])[0]).toMatchObject(testCase.result);
  });

  it('leaves a library undecided for a mistake in the program of its verdict, and rejects no source', () =>
  {
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: specBuilt,
      verdictOutcome: buildSpecStepFailedOutcome({
        mnemonic: 'RattleTheorem',
        text: 'error: no\n --> verdict/lib/src/main.rt:1:1\n',
      }),
    });

    expect(toPackageCheckResults([outcome])[0]).toMatchObject({
      state: 'undecided',
      cause: { kind: 'refusal-unread', step: 'theorem' },
    });
  });

  it('cuts the open items to the count and the names to the form and the length the contract takes', () =>
  {
    const pair = String.fromCodePoint(0x1d4c1);
    const longName = `lib::${'n'.repeat(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH - 6)}`;
    const items: OpenAssumption[] = [
      { kind: 'extern-item', name: `${longName}${pair}` },
      { kind: 'extern-item', name: `lib::a${String.fromCodePoint(0x1b)}b${String.fromCharCode(0xd800)}` },
      { kind: 'extern-item', name: String.fromCodePoint(0) },
      ...Array.from({ length: PLATFORM_CHECK_ASSUMPTION_MAX_COUNT }, (_, index): OpenAssumption =>
      {
        return { kind: 'extern-item', name: `lib::item_${index}` };
      }),
    ];
    const outcome = buildSpecRunOutcome({
      crate: lib,
      ownOutcome: specBuilt,
      declarations: items,
    });

    const [result] = toPackageCheckResults([outcome]);
    const refusal = checkCommandRefusalSchema.parse(result?.state === 'refused' ? result.refusal : null);
    const names = refusal.kind === 'assumption-open' ? refusal.assumptions.map((assumption) => assumption.name) : [];

    expect(names).toHaveLength(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT);
    expect(names.slice(0, 4)).toEqual([longName, 'lib::ab', 'an item whose name bell cannot print', 'lib::item_0']);
  });

  it('maps the events of a run of a project to one result per crate, the root last', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const eventLines = [
      { id: { targetCompleted: { label: '//base:base' } }, completed: { success: true } },
      { id: { targetCompleted: { label: '//verdict/base:verdict' } }, completed: { success: true } },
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
      buildSpecWorkspaceCrate({ name: 'base' }),
      buildSpecWorkspaceCrate({ name: 'lib', dependencyNames: ['base'] }),
      buildSpecWorkspaceCrate({ name: 'app', kind: 'program', dependencyNames: ['lib'] }),
    ];

    const results = runSpecResults({
      crates: crates,
      events: parseBuildEvents(eventLines.map((event) => JSON.stringify(event)).join('\n')),
      diagnostic: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'lib/src/sum.rt' }),
    });

    expect(results).toEqual([
      { name: 'base', version: '1.0.0', state: 'accepted' },
      {
        name: 'lib',
        version: '1.0.0',
        state: 'refused',
        refusal: {
          kind: 'goal-failed',
          step: 'theorem',
          goal: SPEC_GOAL,
          place: { path: 'src/sum.rt', line: 12, column: 5 },
        },
        goals: [{ goal: SPEC_GOAL, place: { path: 'src/sum.rt', line: 12, column: 5 } }],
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
    const results = runSpecResults({
      crates: [
        buildSpecWorkspaceCrate({ name: 'base' }),
        buildSpecWorkspaceCrate({ name: 'app', dependencyNames: ['base'] }),
      ],
      events: {
        builtLabels: ['//base:base', '//app:app'],
        failedActions: [buildSpecFailedAction({ packageName: 'base' })],
      },
      diagnostic: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'base/src/sum.rt' }),
    });

    expect(results[1]).toEqual({
      name: 'app',
      version: '1.0.0',
      state: 'refused',
      refusal: { kind: 'dependency-refused', name: 'base', version: '1.0.0' },
    });
  });

  describe('above a library that declares an item no crate of its own defines', () =>
  {
    const hole = buildSpecWorkspaceCrate({ name: 'hole' });
    const holeRefusal = {
      kind: 'assumption-open',
      assumptions: [{ kind: 'extern-item', name: 'hole::claimed' }],
    };
    const holeDeclarations: Record<string, OpenAssumption[]> = {
      hole: [{ kind: 'extern-item', name: 'hole::claimed' }],
    };

    it.each<{ title: string; kind: WorkspaceCrateKind; builtLabels: string[]; }>([
      { title: 'a program', kind: 'program', builtLabels: ['//hole:hole', '//top:top'] },
      { title: 'a library', kind: 'library', builtLabels: ['//hole:hole', '//top:top', '//verdict/top:verdict'] },
    ])('accepts $title that defines it, while the library alone is refused', (testCase) =>
    {
      const crates = [hole, buildSpecWorkspaceCrate({ name: 'top', kind: testCase.kind, dependencyNames: ['hole'] })];

      const results = runSpecResults({
        crates: crates,
        events: {
          builtLabels: testCase.builtLabels,
          failedActions: [buildSpecFailedAction({ packageName: 'verdict/hole', mnemonic: 'RattleVerdict' })],
        },
        diagnostic: formatSpecExternItemDiagnostic(['hole::extern-claimed']),
        declarations: buildSpecDeclarations(crates, holeDeclarations),
      });

      expect(results).toEqual([
        { name: 'hole', version: '1.0.0', state: 'refused', refusal: holeRefusal },
        { name: 'top', version: '1.0.0', state: 'accepted' },
      ]);
    });

    it.each<{ title: string; kind: WorkspaceCrateKind; verdictPackage: string; }>([
      { title: 'a program', kind: 'program', verdictPackage: 'top' },
      { title: 'a library', kind: 'library', verdictPackage: 'verdict/top' },
    ])('refuses $title that does not define it, by its own verdict', (testCase) =>
    {
      const crates = [hole, buildSpecWorkspaceCrate({ name: 'top', kind: testCase.kind, dependencyNames: ['hole'] })];

      const results = runSpecResults({
        crates: crates,
        events: {
          builtLabels: ['//hole:hole', '//top:top'],
          failedActions: [
            buildSpecFailedAction({ packageName: 'verdict/hole', mnemonic: 'RattleVerdict' }),
            buildSpecFailedAction({ packageName: testCase.verdictPackage, mnemonic: 'RattleVerdict' }),
          ],
        },
        diagnostic: formatSpecExternItemDiagnostic(['hole::extern-claimed']),
        declarations: buildSpecDeclarations(crates, holeDeclarations),
      });

      expect(results).toEqual([
        { name: 'hole', version: '1.0.0', state: 'refused', refusal: holeRefusal },
        { name: 'top', version: '1.0.0', state: 'refused', refusal: holeRefusal },
      ]);
    });

    it('accepts a crate above a library whose declaration nothing uses', () =>
    {
      const crates = [hole, buildSpecWorkspaceCrate({ name: 'top', kind: 'program', dependencyNames: ['hole'] })];

      const results = runSpecResults({
        crates: crates,
        events: { builtLabels: ['//hole:hole', '//verdict/hole:verdict', '//top:top'] },
        runEnd: { kind: 'exited', exitCode: 0 },
        declarations: buildSpecDeclarations(crates, holeDeclarations),
      });

      expect(results).toEqual([
        { name: 'hole', version: '1.0.0', state: 'refused', refusal: holeRefusal },
        { name: 'top', version: '1.0.0', state: 'accepted' },
      ]);
    });
  });
});

describe('hasCrateLeftOpen', () =>
{
  const lib = buildSpecWorkspaceCrate({ name: 'lib' });

  const leftOpen: TargetRunOutcome = {
    kind: 'not-built',
    cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } },
  };
  const timedOut: TargetRunOutcome = { kind: 'not-built', cause: { kind: 'timed-out' } };
  const refused = buildSpecStepFailedOutcome({ mnemonic: 'RattleTheorem', text: null });

  it.each<{ title: string; ownOutcome: TargetRunOutcome; verdictOutcome: TargetRunOutcome; leftOpen: boolean; }>([
    { title: 'an own target Bazel did not reach', ownOutcome: leftOpen, verdictOutcome: leftOpen, leftOpen: true },
    { title: 'a verdict Bazel did not reach', ownOutcome: specBuilt, verdictOutcome: leftOpen, leftOpen: true },
    { title: 'a crate that is built', ownOutcome: specBuilt, verdictOutcome: specBuilt, leftOpen: false },
    { title: 'a failed crate without a verdict', ownOutcome: refused, verdictOutcome: leftOpen, leftOpen: false },
    { title: 'a timeout', ownOutcome: timedOut, verdictOutcome: timedOut, leftOpen: true },
    {
      title: 'a crate above one not built',
      ownOutcome: buildSpecBelowNotBuiltOutcome(['base']),
      verdictOutcome: buildSpecBelowNotBuiltOutcome(['base']),
      leftOpen: false,
    },
  ])('answers $leftOpen for $title', (testCase) =>
  {
    const outcomes = [
      buildSpecRunOutcome({ crate: buildSpecWorkspaceCrate({ name: 'base' }), ownOutcome: specBuilt }),
      buildSpecRunOutcome({
        crate: lib,
        ownOutcome: testCase.ownOutcome,
        verdictOutcome: testCase.verdictOutcome,
      }),
    ];

    expect(hasCrateLeftOpen(outcomes)).toBe(testCase.leftOpen);
  });
});

describe('countDecidedCrates', () =>
{
  it('counts the accepted and the refused crates, and no undecided one', () =>
  {
    const outcomes = runSpecOutcomes({
      crates: [
        buildSpecWorkspaceCrate({ name: 'base' }),
        buildSpecWorkspaceCrate({ name: 'lib' }),
        buildSpecWorkspaceCrate({ name: 'above_lib', dependencyNames: ['lib'] }),
        buildSpecWorkspaceCrate({ name: 'open' }),
        buildSpecWorkspaceCrate({ name: 'above_open', dependencyNames: ['open'] }),
      ],
      events: {
        builtLabels: ['//base:base', '//verdict/base:verdict'],
        failedActions: [buildSpecFailedAction({ packageName: 'lib' })],
      },
      diagnostic: formatSpecRefusalDiagnostic({ goal: SPEC_GOAL, path: 'lib/src/sum.rt' }),
    });

    expect(countDecidedCrates(outcomes)).toBe(3);
  });

  it('answers 0 for a build that decided nothing', () =>
  {
    const outcomes = runSpecOutcomes({ crates: [buildSpecWorkspaceCrate({ name: 'lib' })], events: {} });

    expect(countDecidedCrates(outcomes)).toBe(0);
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

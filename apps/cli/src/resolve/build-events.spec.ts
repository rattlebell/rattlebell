import { describe, expect, it } from 'vitest';

import { parseBuildEvents } from './build-events.ts';

const SPEC_CONFIGURATION = { id: 'a1b2c3' };

const formatBuildEventLines = (events: unknown[]): string =>
{
  return events.map((event) => `${JSON.stringify(event)}\n`).join('');
};

// Written from bes.proto in its proto3 JSON form, not recorded from a run.
const builtTargetEvent = {
  id: { targetCompleted: { label: '//app:app', configuration: SPEC_CONFIGURATION } },
  completed: { success: true, outputGroup: [{ name: 'default', fileSets: [{ id: '0' }] }] },
};

// Written from bes.proto in its proto3 JSON form, not recorded from a run: success false is left out.
const failedTargetEvent = {
  id: { targetCompleted: { label: '//lib:lib', configuration: SPEC_CONFIGURATION } },
  completed: { failureDetail: { message: 'Build did NOT complete successfully', execution: {} } },
};

// Written from bes.proto in its proto3 JSON form, not recorded from a run: a target below failed.
const abortedTargetEvent = {
  id: { targetCompleted: { label: '//cli:cli', configuration: SPEC_CONFIGURATION } },
  aborted: { reason: 'SKIPPED', description: 'Dependency //lib:lib failed to build' },
};

// Written from bes.proto in its proto3 JSON form, not recorded from a run: success false is left out.
const failedTheoremActionEvent = {
  id: {
    actionCompleted: {
      primaryOutput: 'bazel-out/k8-fastbuild/bin/lib/lib.theorem',
      label: '//lib:lib.tests',
      configuration: SPEC_CONFIGURATION,
    },
  },
  action: {
    type: 'RattleTheorem',
    exitCode: 1,
    stderr: { name: 'stderr', uri: 'file:///cache/execroot/_main/bazel-out/_tmp/actions/stderr-7' },
    failureDetail: { message: 'Theorem failed', spawn: { code: 'NON_ZERO_EXIT', spawnExitCode: 1 } },
  },
};

const buildSpecFailedActionEvent = (params: {
  label: string;
  action: Record<string, unknown>;
}): Record<string, unknown> =>
{
  return {
    id: { actionCompleted: { primaryOutput: 'bazel-out/k8-fastbuild/bin/out', label: params.label } },
    action: params.action,
  };
};

describe('parseBuildEvents', () =>
{
  it('lists the label of a target built with success', () =>
  {
    expect(parseBuildEvents(formatBuildEventLines([builtTargetEvent])))
      .toEqual({ builtLabels: ['//app:app'], failedActions: [], bodiesFileUris: {} });
  });

  it('lists the bodies file of each built library by its name, and no other file', () =>
  {
    const outputFolderUri = 'file:///cache/execroot/_main/bazel-out/k8-fastbuild/bin';
    // The form of a recorded run; the path of its cache is shortened, and the last two files are written by hand.
    const events = [
      {
        id: { namedSet: { id: '71' } },
        namedSetOfFiles: {
          files: [
            {
              name: 'hole_lib/hole_lib.rtb',
              uri: `${outputFolderUri}/hole_lib/hole_lib.rtb`,
              pathPrefix: ['bazel-out', 'k8-fastbuild', 'bin'],
              digest: 'e2e77b35bb82958f0a26ae6264a15ba1a4b5702edf11124a0c5da11663118445',
              length: '406',
            },
          ],
          fileSets: [{ id: '72' }],
        },
      },
      {
        id: { namedSet: { id: '72' } },
        namedSetOfFiles: {
          files: [
            {
              name: 'external/rattle+/library/global/global.rtb',
              uri: `${outputFolderUri}/external/rattle+/library/global/global.rtb`,
            },
            { name: 'hole_lib/hole_lib.rtc', uri: `${outputFolderUri}/hole_lib/hole_lib.rtc` },
            { name: 'idle_lib/idle_lib.rtb' },
          ],
        },
      },
      { id: { namedSet: { id: '73' } }, namedSetOfFiles: { fileSets: [{ id: '72' }] } },
    ];

    expect(parseBuildEvents(formatBuildEventLines(events))).toEqual({
      builtLabels: [],
      failedActions: [],
      bodiesFileUris: {
        'hole_lib/hole_lib.rtb': `${outputFolderUri}/hole_lib/hole_lib.rtb`,
        'external/rattle+/library/global/global.rtb': `${outputFolderUri}/external/rattle+/library/global/global.rtb`,
      },
    });
  });

  it('lists no label of a target that failed or that Bazel aborted', () =>
  {
    expect(parseBuildEvents(formatBuildEventLines([failedTargetEvent, abortedTargetEvent])))
      .toEqual({ builtLabels: [], failedActions: [], bodiesFileUris: {} });
  });

  it('reads a failed action with its stderr file and the detail of its spawn', () =>
  {
    expect(parseBuildEvents(formatBuildEventLines([failedTheoremActionEvent])).failedActions).toEqual([
      {
        packageName: 'lib',
        mnemonic: 'RattleTheorem',
        spawnCode: 'NON_ZERO_EXIT',
        exitCode: 1,
        stderr: { kind: 'file', uri: 'file:///cache/execroot/_main/bazel-out/_tmp/actions/stderr-7' },
      },
    ]);
  });

  it('decodes the stderr contents an action carries inline as UTF-8 text', () =>
  {
    const text = `error: goal \`sum\` failed ${String.fromCodePoint(0x2014)} see below\n`;
    // Written from bes.proto in its proto3 JSON form, not recorded from a run: bytes are base64.
    const event = buildSpecFailedActionEvent({
      label: '//lib:lib',
      action: {
        type: 'RattleTyping',
        exitCode: 2,
        stderr: { name: 'stderr', contents: Buffer.from(text).toString('base64') },
      },
    });

    expect(parseBuildEvents(formatBuildEventLines([event])).failedActions[0]?.stderr)
      .toEqual({ kind: 'contents', text: text });
  });

  it('reads the defaults of the fields the JSON form leaves out', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run: exitCode 0 and the code SPAWN_UNKNOWN
    // are left out.
    const events = [
      buildSpecFailedActionEvent({ label: '//lib:lib', action: { type: 'RattleBodies' } }),
      buildSpecFailedActionEvent({ label: '//lib:lib', action: { type: 'RattleMir', failureDetail: { spawn: {} } } }),
      buildSpecFailedActionEvent({
        label: '//lib:lib',
        action: { type: 'RattleVerdict', failureDetail: { spawn: { code: 'NON_ZERO_EXIT', spawnExitCode: 3 } } },
      }),
    ];

    expect(parseBuildEvents(formatBuildEventLines(events)).failedActions).toEqual([
      { packageName: 'lib', mnemonic: 'RattleBodies', spawnCode: null, exitCode: 0, stderr: null },
      { packageName: 'lib', mnemonic: 'RattleMir', spawnCode: 'SPAWN_UNKNOWN', exitCode: 0, stderr: null },
      { packageName: 'lib', mnemonic: 'RattleVerdict', spawnCode: 'NON_ZERO_EXIT', exitCode: 3, stderr: null },
    ]);
  });

  it('skips an action that succeeded', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const event = buildSpecFailedActionEvent({ label: '//lib:lib', action: { success: true, type: 'RattleTheorem' } });

    expect(parseBuildEvents(formatBuildEventLines([event])))
      .toEqual({ builtLabels: [], failedActions: [], bodiesFileUris: {} });
  });

  it('reads a label of the main repository in its canonical form and skips a built target of another', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const events = [
      { id: { targetCompleted: { label: '@@//app:app' } }, completed: { success: true } },
      { id: { targetCompleted: { label: '@@rattle+//library/std:std' } }, completed: { success: true } },
      buildSpecFailedActionEvent({ label: '@@//lib:lib.tests', action: { type: 'RattleContracts', exitCode: 1 } }),
      buildSpecFailedActionEvent({ label: '@rattle//library/core:core', action: { type: 'RattleTake', exitCode: 1 } }),
    ];

    expect(parseBuildEvents(formatBuildEventLines(events))).toEqual({
      builtLabels: ['//app:app'],
      failedActions: [
        { packageName: 'lib', mnemonic: 'RattleContracts', spawnCode: null, exitCode: 1, stderr: null },
        { packageName: null, mnemonic: 'RattleTake', spawnCode: null, exitCode: 1, stderr: null },
      ],
      bodiesFileUris: {},
    });
  });

  it('reads a failed action of another repository without a package, the exit code of its spawn before its own', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const events = [
      buildSpecFailedActionEvent({
        label: '@@rattle+//library/core:core',
        action: { type: 'RattleTake', exitCode: 1, failureDetail: { spawn: { spawnExitCode: 132 } } },
      }),
      buildSpecFailedActionEvent({
        label: '@@rattle+//library/std:std',
        action: { type: 'RattleTake', exitCode: 137 },
      }),
      buildSpecFailedActionEvent({
        label: '@@rattle+//library/std:std',
        action: { success: true, type: 'RattleTake', exitCode: 9 },
      }),
    ];

    expect(parseBuildEvents(formatBuildEventLines(events)).failedActions).toEqual([
      { packageName: null, mnemonic: 'RattleTake', spawnCode: 'SPAWN_UNKNOWN', exitCode: 132, stderr: null },
      { packageName: null, mnemonic: 'RattleTake', spawnCode: null, exitCode: 137, stderr: null },
    ]);
  });

  it('skips lines that are no event it reads, and a last line cut off by an end', () =>
  {
    // Written from bes.proto in its proto3 JSON form, not recorded from a run.
    const progressEvent = { id: { progress: { opaqueCount: 3 } }, progress: { stderr: 'INFO: Analyzed 2 targets\n' } };
    const refusedTargetEvent = { id: { targetCompleted: { label: 7 } }, completed: { success: true } };
    const fullLines = formatBuildEventLines([progressEvent, refusedTargetEvent, builtTargetEvent]);
    const cutOffLine = JSON.stringify(failedTheoremActionEvent).slice(0, 80);

    expect(parseBuildEvents(`not json\n\n${fullLines}${cutOffLine}`))
      .toEqual({ builtLabels: ['//app:app'], failedActions: [], bodiesFileUris: {} });
  });

  it('answers an empty summary for an empty file', () =>
  {
    expect(parseBuildEvents('')).toEqual({ builtLabels: [], failedActions: [], bodiesFileUris: {} });
  });
});

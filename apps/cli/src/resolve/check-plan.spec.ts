import { describe, expect, it } from 'vitest';

import { planCheckBuild } from './check-plan.ts';
import { buildSpecWorkspacePlan } from './workspace-plan.fixtures.ts';

describe('planCheckBuild', () =>
{
  it('builds the own target of every crate and the verdict program of each library, with the build events', () =>
  {
    const commandStart = [
      'bazel',
      'build',
      '--keep_going',
      '--build_event_json_file=/work/app/.rattlebell/check/build-events.json',
      '--profile=/work/app/.rattlebell/check/bazel-profile.json',
      '--color=no',
    ];
    const commandEnd = ['--', '//geometry:geometry', '//app:app', '//verdict/geometry:verdict'];

    expect(planCheckBuild(buildSpecWorkspacePlan('check'))).toEqual({
      buildEventsPath: '/work/app/.rattlebell/check/build-events.json',
      profilePath: '/work/app/.rattlebell/check/bazel-profile.json',
      bazelCommands: {
        sparing: [...commandStart, '--spare', ...commandEnd],
        plain: [...commandStart, '--plain', ...commandEnd],
      },
    });
  });
});

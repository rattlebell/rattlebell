import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';

import { buildTimedOutAnswer, notReachedAnswer } from '@rattlebell/contract/reported-text';

import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specDetailedGoal,
  specOpenGoal,
  specRefusedAnswer,
  specRejectedAnswer,
} from '../testing/proof-system.ts';
import { listProofAnnotations } from './proof-annotations.ts';

const projectFolder = '/a project';
const annotate = (geometry: CheckAnswer, app: CheckAnswer) =>
{
  return listProofAnnotations({
    projectFolder: projectFolder,
    packages: [buildSpecCrateAnswer('geometry', geometry), buildSpecCrateAnswer('app', app)],
  });
};

describe('listProofAnnotations', () =>
{
  it('puts the listed project goals first, once each, including an internal crate', () =>
  {
    const internal = { ...specDetailedGoal, place: { ...specDetailedGoal.place, path: 'crates/codec/src/lib.rt' } };
    const goals = buildSpecGoalsAnswer([specOpenGoal, internal], 12);

    expect(annotate(specRejectedAnswer, goals)).toEqual([
      {
        level: 'error',
        title: 'Open goal in scale',
        message: specOpenGoal.message,
        place: { filePath: join(projectFolder, 'src/lib.rt'), line: 3, column: 7 },
      },
      {
        level: 'error',
        title: 'Open goal in midpoint',
        message: specDetailedGoal.message,
        place: { filePath: join(projectFolder, 'crates/codec/src/lib.rt'), line: 8, column: 6 },
      },
      {
        level: 'error',
        title: 'Rejected source in geometry 1.0.0',
        message: 'src/lib.rt:3:7: expected `;`',
      },
    ]);
  });

  it('names the dependency on the step even when its source has the same path as one in the project', () =>
  {
    expect(annotate(specRefusedAnswer, specDependencyRefusedAnswer)).toEqual([{
      level: 'error',
      title: 'Open goal in scale (geometry 1.0.0)',
      message: `src/lib.rt:3:7: ${specOpenGoal.message}`,
    }]);
  });

  it('links a rejected project source only when the compiler gives a place', () =>
  {
    expect(annotate(notReachedAnswer, specRejectedAnswer)).toEqual([{
      level: 'error',
      title: 'Rejected source in app 1.0.0',
      message: 'expected `;`',
      place: { filePath: join(projectFolder, 'src/lib.rt'), line: 3, column: 7 },
    }]);
    expect(annotate(specAcceptedAnswer, {
      state: 'refused',
      cause: { kind: 'source-rejected', message: 'no main', place: null },
    })).toEqual([{ level: 'error', title: 'Rejected source in app 1.0.0', message: 'no main' }]);
  });

  it('marks no source for a proof that finished, stopped or could not start', () =>
  {
    expect(annotate(specAcceptedAnswer, specAcceptedAnswer)).toEqual([]);
    expect(annotate(notReachedAnswer, buildTimedOutAnswer(3))).toEqual([]);
    expect(annotate(specAcceptedAnswer, {
      state: 'uncheckable',
      cause: { kind: 'setting-unsupported', settings: ['choice'] },
    })).toEqual([]);
    expect(listProofAnnotations({ projectFolder: projectFolder, packages: [] })).toEqual([]);
  });
});

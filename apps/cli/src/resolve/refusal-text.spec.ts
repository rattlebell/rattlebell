import { describe, expect, it } from 'vitest';

import type { CheckCommandRefusal } from '@rattlebell/contract/command-json';

import { checkCommandRefusalSchema } from '@rattlebell/contract/command-json';

import { formatCheckRefusal } from './refusal-text.ts';

describe('formatCheckRefusal', () =>
{
  it.each<{ title: string; refusal: CheckCommandRefusal; text: string; }>([
    {
      title: 'the step, the goal, and the place of a goal that failed',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'goal-failed',
        step: 'theorem',
        goal: 'sum_positive',
        place: { path: 'src/lib.rt', line: 12, column: 5 },
      }),
      text: 'refused in the theorem step, goal sum_positive at src/lib.rt:12:5',
    },
    {
      title: 'each line of a goal of two lines, the second one indented',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'goal-failed',
        step: 'theorem',
        goal: 'returns, line 8 : ⟦result ≡ x -- the first\n + 1⟧ where x = args.x',
        place: { path: 'src/lib.rt', line: 2, column: 1 },
      }),
      text: `refused in the theorem step, goal returns, line 8 : ⟦result ≡ x -- the first
     + 1⟧ where x = args.x at src/lib.rt:2:1`,
    },
    {
      title: 'the refused dependency by its display name',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'dependency-refused',
        name: 'acme__geometry',
        version: '1.2.0',
      }),
      text: 'refused, since its dependency @acme/geometry 1.2.0 is refused',
    },
    {
      title: 'each open item with the kind of thing it is',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'assumption-open',
        assumptions: [
          { kind: 'extern-item', name: 'geometry::claimed_area' },
          { kind: 'foreign', name: 'clock::now' },
          { kind: 'unproved-module', name: 'std::process::exit' },
        ],
      }),
      text:
        'refused, since nothing proves geometry::claimed_area (an extern "Rattle" declaration), clock::now (a foreign function), std::process::exit (left out of the theorem of its crate)',
    },
    {
      title: 'the message of Rattle and the place of a rejected source',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'source-rejected',
        message: '`lbt` is not in scope',
        place: { path: 'specs/Lib.antt', line: 7, column: 20 },
      }),
      text: 'refused, since Rattle rejects its source: `lbt` is not in scope at specs/Lib.antt:7:20',
    },
  ])('names $title', (testCase) =>
  {
    expect(formatCheckRefusal(testCase.refusal)).toBe(testCase.text);
  });
});

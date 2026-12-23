import { describe, expect, it } from 'vitest';

import type { PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';

import { platformCheckRefusalSchema } from '@rattlebell/contract/platform-checks';

import { formatPlatformCheckRefusal } from './refusal-text.ts';

describe('formatPlatformCheckRefusal', () =>
{
  it.each<{ title: string; refusal: PlatformCheckRefusal; text: string; }>([
    {
      title: 'the step, the goal, and the place of a goal that failed',
      refusal: platformCheckRefusalSchema.parse({
        kind: 'goal-failed',
        step: 'theorem',
        goal: 'sum_positive',
        place: { path: 'src/lib.rt', line: 12, column: 5 },
      }),
      text: 'refused in the theorem step, goal sum_positive at src/lib.rt:12:5',
    },
    {
      title: 'the refused dependency by its display name',
      refusal: platformCheckRefusalSchema.parse({
        kind: 'dependency-refused',
        name: 'acme__geometry',
        version: '1.2.0',
      }),
      text: 'refused, since its dependency @acme/geometry 1.2.0 is refused',
    },
    {
      title: 'each open item with the kind of thing it is',
      refusal: platformCheckRefusalSchema.parse({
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
  ])('names $title', (testCase) =>
  {
    expect(formatPlatformCheckRefusal(testCase.refusal)).toBe(testCase.text);
  });
});

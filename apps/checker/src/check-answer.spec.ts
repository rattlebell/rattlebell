import type { CheckCommandJsonDocument } from '@rattlebell/contract/command-json';

import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { platformCheckSchema } from '@rattlebell/contract/platform-checks';
import { describe, expect, it } from 'vitest';

import { parseCheckCommandOutput, toPlatformCheckResultDocument } from './check-answer.ts';
import { CHECK_PROJECT_ROOT_NAME } from './check-project.ts';

const RATTLE = 'b'.repeat(40);

const check = platformCheckSchema.parse({
  name: 'acme__parser',
  version: '1.4.0',
  rattle: RATTLE,
  dependencies: { core_text: '2.0.1' },
  queuedAt: '2026-12-20T10:00:00.000Z',
  state: 'pending',
});

const goalFailedRefusal = {
  kind: 'goal-failed',
  step: 'theorem',
  goal: 'parse_total',
  place: { path: 'src/lib.rt', line: 12, column: 3 },
};

const buildCheckOutput = (packages: unknown[]): CheckCommandJsonDocument =>
{
  return checkCommandJsonDocumentSchema.parse({ ok: true, result: { packages: packages } });
};

const dependencyEntry = { name: 'core_text', version: '2.0.1', state: 'accepted' };
const goalFailedVersionEntry = { name: 'acme__parser', version: '1.4.0', state: 'refused', refusal: goalFailedRefusal };
const rootEntry = { name: CHECK_PROJECT_ROOT_NAME, version: '0.0.0', state: 'undecided', cause: { kind: 'timed-out' } };

const identity = { formatVersion: 1, name: 'acme__parser', version: '1.4.0', rattle: RATTLE };
const undecidedDocument = { ...identity, state: 'undecided' };

describe('parseCheckCommandOutput', () =>
{
  it('parses the one line of bell check --json', () =>
  {
    const document = buildCheckOutput([dependencyEntry]);

    expect(parseCheckCommandOutput([JSON.stringify(document)])).toEqual({ kind: 'parsed', document: document });
  });

  it.each<{ title: string; stdoutLines: string[] | null; reason: string; }>([
    {
      title: 'a stdout past the bound',
      stdoutLines: null,
      reason: 'bell check wrote more to stdout than the runner reads',
    },
    { title: 'no line', stdoutLines: [], reason: 'bell check wrote 0 lines to stdout, not one' },
    {
      title: 'two lines',
      stdoutLines: ['{"ok":true}', '{"ok":true}'],
      reason: 'bell check wrote 2 lines to stdout, not one',
    },
    { title: 'a line that is not JSON', stdoutLines: ['{"ok":'], reason: 'the stdout line of bell check is not JSON' },
    {
      title: 'JSON of another shape',
      stdoutLines: ['{"ok":true,"result":{}}'],
      reason: 'the stdout line of bell check is not the JSON of bell check',
    },
  ])('answers unreadable for $title', (testCase) =>
  {
    expect(parseCheckCommandOutput(testCase.stdoutLines)).toEqual({ kind: 'unreadable', reason: testCase.reason });
  });
});

describe('toPlatformCheckResultDocument', () =>
{
  it.each<{ title: string; packages: unknown[]; document: unknown; }>([
    {
      title: 'accepted for an accepted version',
      packages: [dependencyEntry, { name: 'acme__parser', version: '1.4.0', state: 'accepted' }, rootEntry],
      document: { ...identity, state: 'accepted' },
    },
    {
      title: 'refused with the failed goal',
      packages: [dependencyEntry, goalFailedVersionEntry],
      document: { ...identity, state: 'refused', refusal: goalFailedRefusal },
    },
    {
      title: 'refused for a refused dependency version of the check',
      packages: [
        { name: 'core_text', version: '2.0.1', state: 'refused', refusal: goalFailedRefusal },
        {
          name: 'acme__parser',
          version: '1.4.0',
          state: 'refused',
          refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.1' },
        },
      ],
      document: {
        ...identity,
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.1' },
      },
    },
  ])('answers $title', (testCase) =>
  {
    const answer = toPlatformCheckResultDocument({
      check: check,
      output: { kind: 'parsed', document: buildCheckOutput(testCase.packages) },
    });

    expect(answer).toEqual({ document: testCase.document, reason: null });
  });

  it.each<{ title: string; packages: unknown[]; reason: string; }>([
    {
      title: 'an undecided version',
      packages: [dependencyEntry, { name: 'acme__parser', version: '1.4.0', state: 'undecided', cause: {} }],
      reason: 'bell check answered undecided for the version under check',
    },
    {
      title: 'a refusal for a dependency outside the check',
      packages: [
        dependencyEntry,
        {
          name: 'acme__parser',
          version: '1.4.0',
          state: 'refused',
          refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.0' },
        },
      ],
      reason:
        'bell check refused the version under check for the dependency core_text 2.0.0, which is not a dependency version of the check',
    },
    {
      title: 'no entry for the version under check',
      packages: [dependencyEntry, { name: 'acme__parser', version: '1.4.1', state: 'accepted' }],
      reason: 'the output of bell check holds no entry for the version under check',
    },
    {
      title: 'a package beside the packages of the check',
      packages: [
        dependencyEntry,
        { name: 'core_lexer', version: '1.0.0', state: 'accepted' },
        { name: 'acme__parser', version: '1.4.0', state: 'accepted' },
      ],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'a missing dependency version',
      packages: [{ name: 'acme__parser', version: '1.4.0', state: 'accepted' }],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'another version of a dependency',
      packages: [
        { name: 'core_text', version: '2.0.2', state: 'accepted' },
        { name: 'acme__parser', version: '1.4.0', state: 'accepted' },
      ],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'a package twice',
      packages: [
        dependencyEntry,
        { name: 'acme__parser', version: '1.4.0', state: 'accepted' },
        { name: 'acme__parser', version: '1.4.0', state: 'accepted' },
      ],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
  ])('answers undecided for $title', (testCase) =>
  {
    const answer = toPlatformCheckResultDocument({
      check: check,
      output: { kind: 'parsed', document: buildCheckOutput(testCase.packages) },
    });

    expect(answer).toEqual({ document: undecidedDocument, reason: testCase.reason });
  });

  it('answers undecided for an output that ended with an error', () =>
  {
    const document = checkCommandJsonDocumentSchema.parse({
      ok: false,
      error: { code: 'proof-kit-not-installed', message: 'No proof kit.', fix: 'Install it.' },
    });

    const answer = toPlatformCheckResultDocument({ check: check, output: { kind: 'parsed', document: document } });

    expect(answer).toEqual({
      document: undecidedDocument,
      reason: 'bell check ended with the error proof-kit-not-installed',
    });
  });

  it('answers undecided with the reason of an unreadable output', () =>
  {
    const answer = toPlatformCheckResultDocument({
      check: check,
      output: { kind: 'unreadable', reason: 'the stdout line of bell check is not JSON' },
    });

    expect(answer).toEqual({ document: undecidedDocument, reason: 'the stdout line of bell check is not JSON' });
  });
});

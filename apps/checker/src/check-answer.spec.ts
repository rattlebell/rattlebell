import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { platformCheckResultDocumentSchema, platformCheckSchema } from '@rattlebell/contract/platform-checks';
import { describe, expect, it } from 'vitest';

import {
  acceptedVersionEntry,
  buildCheckOutput,
  CHECK_RATTLE,
  checkProvenance,
  dependencyEntry,
  goalFailedRefusal,
  goalFailedVersionEntry,
  pendingCheck,
  resultIdentity,
  undecidedDocument,
} from './check-answer.fixtures.ts';
import { parseCheckCommandOutput, toPlatformCheckAnswer } from './check-answer.ts';
import { findCheckProjectRootName } from './check-project.ts';

const rootName = findCheckProjectRootName(pendingCheck);
const rootEntry = { name: rootName, version: '0.0.0', state: 'undecided', cause: { kind: 'timed-out' } };

const assumptionOpenRefusal = {
  kind: 'assumption-open',
  assumptions: [
    { kind: 'extern-item', name: 'acme__parser::claimed_total' },
    { kind: 'foreign', name: 'acme__parser::now' },
  ],
};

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

describe('toPlatformCheckAnswer', () =>
{
  it.each<{ title: string; packages: unknown[]; document: unknown; }>([
    {
      title: 'accepted for an accepted version',
      packages: [dependencyEntry, acceptedVersionEntry, rootEntry],
      document: { ...resultIdentity, provenance: checkProvenance, state: 'accepted' },
    },
    {
      title: 'refused with the failed goal',
      packages: [dependencyEntry, goalFailedVersionEntry],
      document: { ...resultIdentity, provenance: checkProvenance, state: 'refused', refusal: goalFailedRefusal },
    },
    {
      title: 'refused with each open assumption',
      packages: [
        dependencyEntry,
        { name: 'acme__parser', version: '1.4.0', state: 'refused', refusal: assumptionOpenRefusal },
      ],
      document: { ...resultIdentity, provenance: checkProvenance, state: 'refused', refusal: assumptionOpenRefusal },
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
        ...resultIdentity,
        provenance: checkProvenance,
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.1' },
      },
    },
  ])('answers $title', (testCase) =>
  {
    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'parsed', document: buildCheckOutput(testCase.packages) },
    });

    expect(answer).toEqual({ kind: 'decided', document: testCase.document });
    // The registry reads the document as strictly as this.
    expect(platformCheckResultDocumentSchema.parse(answer.document)).toEqual(answer.document);
  });

  it.each<{ title: string; target: string | undefined; reason: string; }>([
    {
      title: 'another target than the check',
      target: 'aarch64-linux',
      reason: 'bell check ran for another target than the check',
    },
    { title: 'no target', target: undefined, reason: 'the output of bell check names no target' },
  ])('answers undecided for an accepted version of an output with $title', (testCase) =>
  {
    const document = checkCommandJsonDocumentSchema.parse({
      ok: true,
      result: {
        target: testCase.target,
        provenance: checkProvenance,
        packages: [dependencyEntry, acceptedVersionEntry],
      },
    });

    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'parsed', document: document },
    });

    expect(answer).toEqual({
      kind: 'undecided',
      document: { ...undecidedDocument, provenance: checkProvenance },
      reason: testCase.reason,
    });
  });

  it('answers without a provenance for an output that names none', () =>
  {
    const document = checkCommandJsonDocumentSchema.parse({
      ok: true,
      result: { target: resultIdentity.target, packages: [dependencyEntry, acceptedVersionEntry] },
    });

    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'parsed', document: document },
    });

    expect(answer).toStrictEqual({ kind: 'decided', document: { ...resultIdentity, state: 'accepted' } });
  });

  it('answers accepted for a check of the name platform_check_root beside its root project', () =>
  {
    const rootNamedCheck = platformCheckSchema.parse({
      name: 'platform_check_root',
      version: '1.0.0',
      rattle: CHECK_RATTLE,
      dependencies: {},
      queuedAt: '2026-12-20T10:00:00.000Z',
      state: 'pending',
    });
    const rootNamedCheckRootName = findCheckProjectRootName(rootNamedCheck);

    const answer = toPlatformCheckAnswer({
      check: rootNamedCheck,
      rootName: rootNamedCheckRootName,
      output: {
        kind: 'parsed',
        document: buildCheckOutput([
          { name: 'platform_check_root', version: '1.0.0', state: 'accepted' },
          { name: rootNamedCheckRootName, version: '0.0.0', state: 'accepted' },
        ]),
      },
    });

    expect(answer).toEqual({
      kind: 'decided',
      document: {
        formatVersion: 1,
        name: 'platform_check_root',
        version: '1.0.0',
        rattle: CHECK_RATTLE,
        target: 'x86_64-linux',
        provenance: checkProvenance,
        state: 'accepted',
      },
    });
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
        acceptedVersionEntry,
      ],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'a missing dependency version',
      packages: [acceptedVersionEntry],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'another version of a dependency',
      packages: [
        { name: 'core_text', version: '2.0.2', state: 'accepted' },
        acceptedVersionEntry,
      ],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'a package twice',
      packages: [dependencyEntry, acceptedVersionEntry, acceptedVersionEntry],
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
  ])('answers undecided for $title', (testCase) =>
  {
    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'parsed', document: buildCheckOutput(testCase.packages) },
    });

    expect(answer).toEqual({
      kind: 'undecided',
      document: { ...undecidedDocument, provenance: checkProvenance },
      reason: testCase.reason,
    });
  });

  it('answers undecided for an output that ended with an error', () =>
  {
    const document = checkCommandJsonDocumentSchema.parse({
      ok: false,
      error: { code: 'proof-kit-not-installed', message: 'No proof kit.', fix: 'Install it.' },
    });

    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'parsed', document: document },
    });

    expect(answer).toEqual({
      kind: 'undecided',
      document: undecidedDocument,
      reason: 'bell check ended with the error proof-kit-not-installed',
    });
  });

  it('answers undecided with the reason of an unreadable output', () =>
  {
    const answer = toPlatformCheckAnswer({
      check: pendingCheck,
      rootName: rootName,
      output: { kind: 'unreadable', reason: 'the stdout line of bell check is not JSON' },
    });

    expect(answer).toEqual({
      kind: 'undecided',
      document: undecidedDocument,
      reason: 'the stdout line of bell check is not JSON',
    });
  });
});

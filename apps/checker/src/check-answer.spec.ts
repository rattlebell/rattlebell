import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { platformCheckResultDocumentSchema, platformCheckSchema } from '@rattlebell/contract/platform-checks';
import { describe, expect, it } from 'vitest';

import type { PlatformCheckAnswer } from './check-answer.ts';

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
import { toPlatformCheckAnswer } from './check-answer.ts';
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

const sourceRejectedRefusal = {
  kind: 'source-rejected',
  message: '`lbt` is not in scope',
  place: { path: 'specs/Lib.antt', line: 7, column: 20 },
};

type SpecPackageVersion = {
  name: string;
  version: string;
};

const versionUnderCheck: SpecPackageVersion = { name: pendingCheck.name, version: pendingCheck.version };
const coreText: SpecPackageVersion = { name: 'core_text', version: '2.0.1' };
const coreLexer: SpecPackageVersion = { name: 'core_lexer', version: '1.0.0' };

const buildDependencyRefusedEntry = (packageVersion: SpecPackageVersion, dependency: SpecPackageVersion): unknown =>
{
  return { ...packageVersion, state: 'refused', refusal: { kind: 'dependency-refused', ...dependency } };
};

const UNEXPLAINED_REFUSAL_REASON =
  'the output of bell check does not say why a dependency of the version under check is refused';
const SOURCE_REJECTED_BELOW_REASON =
  'bell check refused the version under check for a dependency whose source Rattle rejects';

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

  it.each<{ title: string; madeWith: { target?: string; provenance: unknown; }; reason: string; }>([
    {
      title: 'another target than the check',
      madeWith: { target: 'aarch64-linux', provenance: checkProvenance },
      reason: 'bell check ran for another target than the check',
    },
    {
      title: 'no target',
      madeWith: { provenance: checkProvenance },
      reason: 'the output of bell check names no target',
    },
  ])('answers undecided for an accepted version of an output with $title', (testCase) =>
  {
    const document = buildCheckOutput([dependencyEntry, acceptedVersionEntry], testCase.madeWith);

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
    const document = buildCheckOutput([dependencyEntry, acceptedVersionEntry], { target: resultIdentity.target });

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
        ...resultIdentity,
        name: 'platform_check_root',
        version: '1.0.0',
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
      title: 'a version whose source Rattle rejects',
      packages: [
        dependencyEntry,
        { ...versionUnderCheck, state: 'refused', refusal: sourceRejectedRefusal },
      ],
      reason: 'Rattle rejects the source of the version under check',
    },
    {
      title: 'a refusal for a dependency outside the check',
      packages: [
        { ...coreText, state: 'refused', refusal: goalFailedRefusal },
        buildDependencyRefusedEntry(versionUnderCheck, { ...coreText, version: '2.0.0' }),
      ],
      reason: UNEXPLAINED_REFUSAL_REASON,
    },
    {
      title: 'a refusal for a dependency the output accepts',
      packages: [dependencyEntry, buildDependencyRefusedEntry(versionUnderCheck, coreText)],
      reason: UNEXPLAINED_REFUSAL_REASON,
    },
    {
      title: 'a refusal for the version itself',
      packages: [dependencyEntry, buildDependencyRefusedEntry(versionUnderCheck, versionUnderCheck)],
      reason: UNEXPLAINED_REFUSAL_REASON,
    },
    {
      title: 'a refusal for a dependency whose source Rattle rejects',
      packages: [
        { ...coreText, state: 'refused', refusal: sourceRejectedRefusal },
        buildDependencyRefusedEntry(versionUnderCheck, coreText),
      ],
      reason: SOURCE_REJECTED_BELOW_REASON,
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

  describe('for a version refused through a chain of two dependencies', () =>
  {
    const chainCheck = platformCheckSchema.parse({
      ...pendingCheck,
      dependencies: { core_lexer: '1.0.0', core_text: '2.0.1' },
    });

    const answerChain = (coreLexerEntry: unknown): PlatformCheckAnswer =>
    {
      return toPlatformCheckAnswer({
        check: chainCheck,
        rootName: rootName,
        output: {
          kind: 'parsed',
          document: buildCheckOutput([
            coreLexerEntry,
            buildDependencyRefusedEntry(coreText, coreLexer),
            buildDependencyRefusedEntry(versionUnderCheck, coreText),
          ]),
        },
      });
    };

    it.each([
      { title: 'a failed goal', refusal: goalFailedRefusal },
      { title: 'an open assumption', refusal: assumptionOpenRefusal },
    ])('answers refused where it ends at $title', (testCase) =>
    {
      expect(answerChain({ ...coreLexer, state: 'refused', refusal: testCase.refusal })).toEqual({
        kind: 'decided',
        document: {
          ...resultIdentity,
          provenance: checkProvenance,
          state: 'refused',
          refusal: { kind: 'dependency-refused', ...coreText },
        },
      });
    });

    it.each<{ title: string; coreLexerEntry: unknown; reason: string; }>([
      {
        title: 'ends at a rejected source',
        coreLexerEntry: { ...coreLexer, state: 'refused', refusal: sourceRejectedRefusal },
        reason: SOURCE_REJECTED_BELOW_REASON,
      },
      {
        title: 'leads in a circle',
        coreLexerEntry: buildDependencyRefusedEntry(coreLexer, coreText),
        reason: UNEXPLAINED_REFUSAL_REASON,
      },
      {
        title: 'leads to no entry',
        coreLexerEntry: buildDependencyRefusedEntry(coreLexer, { name: 'core_bytes', version: '1.0.0' }),
        reason: UNEXPLAINED_REFUSAL_REASON,
      },
    ])('answers undecided where it $title', (testCase) =>
    {
      expect(answerChain(testCase.coreLexerEntry)).toEqual({
        kind: 'undecided',
        document: { ...undecidedDocument, provenance: checkProvenance },
        reason: testCase.reason,
      });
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

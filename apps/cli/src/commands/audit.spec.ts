import { beforeEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { SpecProjectManifestFields } from '@rattlebell/contract/manifest.fixtures';
import type { VersionYank } from '@rattlebell/contract/package-document';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { buildSpecAcceptedCheck, buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import type { SpecAgedVersion } from '../testing/package-documents.ts';
import type { AuditResult } from './audit.ts';

import { emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecPerson, listSpecNoticeTexts } from '../testing/command-context.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockedHttpWithJson,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecOfflineCommandContext,
  publishSpecAgedPackage,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { auditCommand } from './audit.ts';
import { whyCommand } from './why.ts';

const yank: VersionYank = { message: 'Breaks the parser; use 1.2.1.', yankedAt: '2025-06-01T00:00:00.000Z' };

const noOptions = { fix: false, severity: null };

const advisory = buildSpecVersionAdvisory();
const mediumAdvisory = buildSpecVersionAdvisory({
  id: 'RATTLEBELL-2026-0002',
  severity: 'medium',
  fixed: null,
  message: 'Reads a number twice.',
});

const runAudit = (env: Record<string, string> = {}): Promise<BellResult<AuditResult>> =>
{
  return auditCommand.run({ options: noOptions, positionals: [] }, buildSpecCommandContext(env));
};

const runAuditFrom = (severity: string): Promise<BellResult<AuditResult>> =>
{
  return auditCommand.run({ options: { fix: false, severity: severity }, positionals: [] }, buildSpecCommandContext());
};

const runAuditFix = (): Promise<BellResult<AuditResult>> =>
{
  return auditCommand.run({ options: { fix: true, severity: null }, positionals: [] }, buildSpecCommandContext());
};

const getExitStatus = (result: AuditResult): number | undefined =>
{
  return auditCommand.exitStatus?.(result);
};

const lockDirectJson = (): void =>
{
  specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
  specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.0.0') });
};

// Two yanked packages, one of them below http and tls, and one package of each other kind; csv has no document.
const setUpMixedProject = (): void =>
{
  publishSpecPackage('http', ['1.0.0']);
  publishSpecPackage('tls', ['1.0.0']);
  publishSpecPackage('json', ['1.2.0'], { yanks: { '1.2.0': yank } });
  publishSpecPackage('acme__ini', ['5.0.0'], { yanks: { '5.0.0': yank } });
  publishSpecPackage('zip', ['1.0.0'], { states: { '1.0.0': 'unpublished' } });
  publishSpecPackage('xml', ['4.1.0']);
  publishSpecPackage('yaml', ['0.3.0'], { platforms: { '0.3.0': 'refused' } });
  publishSpecPackage('toml', ['2.0.0'], { platforms: { '2.0.0': 'undecided' } });
  specWorld.manifest = buildSpecManifest(
    { tls: '^1.0.0', http: '^1.0.0', acme__ini: '^5.0.0', zip: '^1.0.0', yaml: '^0.3.0', csv: '^3.0.0' },
    { unsafeDependencies: { toml: '^2.0.0' } },
  );
  specWorld.lockfile = buildSpecLockfile({
    acme__ini: buildLockedRegistryPackage('acme__ini', '5.0.0'),
    csv: buildLockedRegistryPackage('csv', '3.0.0'),
    http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
    json: buildLockedRegistryPackage('json', '1.2.0'),
    tls: buildLockedRegistryPackage('tls', '1.0.0', ['json']),
    toml: buildLockedRegistryPackage('toml', '2.0.0'),
    xml: buildLockedRegistryPackage('xml', '4.0.0'),
    yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    zip: buildLockedRegistryPackage('zip', '1.0.0'),
  });
};

type AgedProject = {
  project: SpecProjectManifestFields;
  // The versions of each package of the registry, by name.
  packages: Record<string, SpecAgedVersion[]>;
  locked: Record<string, LockedPackage>;
};

const setUpAgedProject = (params: AgedProject): void =>
{
  for (const [name, versions] of Object.entries(params.packages))
  {
    publishSpecAgedPackage(name, versions);
  }

  specWorld.manifest = buildSpecProjectManifest('app', params.project);
  specWorld.lockfile = buildSpecLockfile(params.locked);
};

const affectedJson: SpecAgedVersion = { version: '1.2.0', advisories: [advisory] };
const youngJson: SpecAgedVersion = { version: '1.4.2', hoursAgo: 30 };
// No advisory reaches it and it fits no graph, since no bytes satisfies its range. So youngJson above it is not the
// nearest fix and waits for its age.
const unfittingJson: SpecAgedVersion = { version: '1.3.0', dependencies: { bytes: '^9.0.0' } };
const bytesVersions: SpecAgedVersion[] = [{ version: '1.0.0' }];
// Until youngJson is older than the 72 hours of the minimum release age.
const youngJsonWait = { comesOfAgeAt: '2026-01-02T18:00:00.000Z', remainingMs: 42 * 60 * 60 * 1000 };

const YOUNG_JSON_PLAIN_BLOCK = `warning  Skipped the minimum release age to close an advisory: 1 package
  json 1.4.2, published 30 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.
`;

const lockedJson = { json: buildLockedRegistryPackage('json', '1.2.0') };
const lockedHttpAndJson = { http: buildLockedRegistryPackage('http', '1.0.0', ['json']), ...lockedJson };

// http 1.0.0, which the platform accepted with each of the combinations.
const buildHttpAcceptedWith = (combinations: Record<string, string>[]): SpecAgedVersion[] =>
{
  return [{ version: '1.0.0', dependencies: { json: '^1.0.0' }, platform: [buildSpecAcceptedCheck(combinations)] }];
};

const setUpYoungFixBelowHttp = (): void =>
{
  setUpAgedProject({
    project: { dependencies: { http: '^1.0.0' } },
    packages: {
      http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
      json: [{ version: '1.1.0' }, affectedJson, youngJson],
    },
    locked: lockedHttpAndJson,
  });
};

const setUpWaitingFixBelowHttp = (dependencies: Record<string, string>): void =>
{
  setUpAgedProject({
    project: { dependencies: dependencies },
    packages: {
      http: [{ version: '1.0.0', dependencies: { json: '^1.0.0' } }],
      json: [affectedJson, unfittingJson, youngJson],
      bytes: bytesVersions,
    },
    locked: lockedHttpAndJson,
  });
};

describe('auditCommand of an advisory', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('finds each advisory on a direct and on an indirect package with the path, and counts a package once', async () =>
  {
    publishSpecPackage('http', ['1.0.0'], { advisories: { '1.0.0': [advisory] } });
    publishSpecPackage('json', ['1.2.0'], { advisories: { '1.2.0': [advisory, mediumAdvisory] } });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json']),
      json: buildLockedRegistryPackage('json', '1.2.0'),
    });

    const audited = getSpecValue(await runAudit());

    expect(audited.findings).toMatchObject([
      { kind: 'advisory', name: 'http', advisory: advisory, fixedReleaseAge: null, chain: [{ name: 'http' }] },
      { kind: 'advisory', name: 'json', advisory: advisory, chain: [{ name: 'http' }, { name: 'json' }] },
      { kind: 'advisory', name: 'json', advisory: mediumAdvisory, chain: [{ name: 'http' }, { name: 'json' }] },
    ]);
    expect(getExitStatus(audited)).toBe(2);
    expect(drawSpecResult(auditCommand, audited).plain).toBe(`Reached by a security advisory: 2 packages
  http 1.0.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
  Path: app → http 1.0.0
  Fix: \`bell audit --fix --registry https://r.test\`
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
  Path: app → http 1.0.0 → json 1.2.0
  Fix: \`bell audit --fix --registry https://r.test\`
  json 1.2.0: RATTLEBELL-2026-0002 (medium), no version fixes it yet: Reads a number twice.
  Path: app → http 1.0.0 → json 1.2.0
  Fix: \`bell audit --fix --registry https://r.test\`
`);
  });

  it('lists an advisory below --severity without a status of its own', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], { advisories: { '1.0.0': [mediumAdvisory] } });
    lockDirectJson();

    const audited = getSpecValue(await runAuditFrom('high'));

    expect(audited).toMatchObject({ failingSeverity: 'high', findings: [{ advisory: mediumAdvisory }] });
    expect(getExitStatus(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited).person).toContain(
      '\n  ▲ Reached by a security advisory below --severity high: 1 package\n    json 1.0.0: RATTLEBELL-2026-0002',
    );
    expect(getExitStatus(getSpecValue(await runAuditFrom('medium')))).toBe(2);
  });

  it('still ends with 3 for a waived package beside an advisory below --severity', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], {
      platforms: { '1.0.0': 'pending' },
      advisories: { '1.0.0': [mediumAdvisory] },
    });
    lockDirectJson();
    specWorld.manifest = buildSpecManifest({}, { unsafeDependencies: { json: '^1.0.0' } });

    expect(getExitStatus(getSpecValue(await runAuditFrom('high')))).toBe(3);
  });

  it('answers invalid-request for a severity outside the list, before it reads a document', async () =>
  {
    lockDirectJson();

    const error = getSpecError(await runAuditFrom('High'));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain('low, medium, high, or critical');
    expect(specWorld.documentReads).toEqual([]);
  });

  it.each([
    {
      title: 'the call that takes it now for a package the project lists',
      dependencies: { http: '^1.0.0', json: '^1.2.0' },
      expected: 'Run `bell add --allow-young --registry https://r.test json@^1.2.0`.',
    },
    {
      title: 'the entry of minimumReleaseAgeExclude for a package below another one',
      dependencies: { http: '^1.0.0' },
      expected: 'Add "json" to minimumReleaseAgeExclude in rattlebell.json.',
    },
  ])('says until when a fixed version is too young, and names $title', async ({ dependencies, expected }) =>
  {
    setUpWaitingFixBelowHttp(dependencies);

    expect(drawSpecResult(auditCommand, getSpecValue(await runAudit())).plain).toContain(
      `\n  Waits: the minimum release age keeps out 1.4.2, which no advisory reaches. An install takes it from 2026-01-02T18:00:00.000Z, in 42 hours. To take it now: ${expected} Run \`bell audit --fix --registry https://r.test\`.\n  Fix: \`bell audit --fix --registry https://r.test\`\n`,
    );
  });

  it('says of a fixed version that is too young and older than the locked one that it is an older one', async () =>
  {
    setUpAgedProject({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [{ version: '1.1.5', hoursAgo: 30 }, affectedJson] },
      locked: lockedJson,
    });

    expect(drawSpecResult(auditCommand, getSpecValue(await runAudit())).plain).toContain(
      '\n  Waits: the minimum release age keeps out 1.1.5, an older version no advisory reaches. An install takes it from 2026-01-02T18:00:00.000Z, in 42 hours. To take it now: Add "json" to minimumReleaseAgeExclude in rattlebell.json. Run `bell audit --fix --registry https://r.test`.\n',
    );
  });

  it('names the young version of another package a fix waits for, and until when', async () =>
  {
    setUpAgedProject({
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [affectedJson, { ...youngJson, dependencies: { bytes: '^1.0.0' } }],
        bytes: [{ version: '1.0.0', hoursAgo: 24 }],
      },
      locked: lockedJson,
    });

    const audited = getSpecValue(await runAudit());

    expect(audited).toMatchObject({
      findings: [{
        fixedReleaseAge: {
          version: '1.4.2',
          wait: { comesOfAgeAt: '2026-01-03T00:00:00.000Z' },
          entries: ['bytes'],
          youngVersions: [{ name: 'bytes', version: '1.0.0' }],
        },
      }],
      youngFixes: [],
    });
    expect(drawSpecResult(auditCommand, audited).plain).toContain(
      '\n  Waits: the minimum release age keeps out 1.4.2, which no advisory reaches. An install takes it together with bytes 1.0.0, which is too young, from 2026-01-03T00:00:00.000Z, in 2 days. To take it now: ',
    );
  });

  it('names no wait for a young version that skips the minimum release age, and points to the fix', async () =>
  {
    setUpYoungFixBelowHttp();

    const audited = getSpecValue(await runAudit());
    const { plain } = drawSpecResult(auditCommand, audited);

    expect(audited).toMatchObject({ findings: [{ name: 'json', fixedReleaseAge: null }], youngFixes: [] });
    expect(plain).toContain('\n  Fix: `bell audit --fix --registry https://r.test`\n');
    expect(plain).not.toContain('Waits:');
    expect(plain).not.toContain('--allow-young');
  });

  it('lists a locked version that skips the minimum release age, without a status of its own', async () =>
  {
    setUpAgedProject({
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [affectedJson, youngJson] },
      locked: { json: buildLockedRegistryPackage('json', '1.4.2') },
    });

    const audited = getSpecValue(await runAudit());

    expect(audited).toMatchObject({
      findings: [],
      youngFixes: [{ name: 'json', version: '1.4.2', closedAdvisories: [advisory] }],
    });
    expect(getExitStatus(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited).plain).toBe(`Nothing in the locked graph is known to be bad
${YOUNG_JSON_PLAIN_BLOCK}`);
  });

  it.each<AgedProject & { title: string; }>([
    {
      title: 'the range of the project on a package the fixed version needs keeps it out',
      project: { dependencies: { json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        json: [
          { ...affectedJson, dependencies: { text: '^1.0.0' } },
          unfittingJson,
          { ...youngJson, dependencies: { text: '^2.0.0' } },
        ],
        text: [{ version: '1.0.0' }, { version: '2.0.0' }],
        bytes: bytesVersions,
      },
      locked: {
        json: buildLockedRegistryPackage('json', '1.2.0', ['text']),
        text: buildLockedRegistryPackage('text', '1.0.0'),
      },
    },
    {
      title: 'the platform accepted the fixed version only with one the project keeps out',
      project: { dependencies: { json: '^1.0.0', text: '~1.0.0' } },
      packages: {
        json: [
          { ...affectedJson, dependencies: { text: '^1.0.0' } },
          unfittingJson,
          {
            ...youngJson,
            dependencies: { text: '^1.0.0' },
            platform: [buildSpecAcceptedCheck([{ text: '1.1.0' }])],
          },
        ],
        text: [{ version: '1.0.0' }, { version: '1.1.0' }],
        bytes: bytesVersions,
      },
      locked: {
        json: buildLockedRegistryPackage('json', '1.2.0', ['text']),
        text: buildLockedRegistryPackage('text', '1.0.0'),
      },
    },
    {
      title: 'another advisory reaches the fixed version, and none is newer',
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [affectedJson, { ...youngJson, advisories: [mediumAdvisory] }] },
      locked: lockedJson,
    },
    {
      title: 'an override of the project keeps the fixed version out',
      project: { dependencies: { json: '^1.0.0' }, overrides: { json: '1.2.0' } },
      packages: { json: [affectedJson, unfittingJson, youngJson], bytes: bytesVersions },
      locked: lockedJson,
    },
    {
      title: 'the range of a locked package keeps the fixed version out',
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { json: '~1.2.0' } }],
        json: [affectedJson, unfittingJson, youngJson],
        bytes: bytesVersions,
      },
      locked: lockedHttpAndJson,
    },
    {
      title: 'the platform accepted a locked package with the locked version alone',
      project: { dependencies: { http: '^1.0.0' } },
      packages: {
        http: buildHttpAcceptedWith([{ json: '1.2.0' }]),
        json: [affectedJson, unfittingJson, youngJson],
        bytes: bytesVersions,
      },
      locked: lockedHttpAndJson,
    },
  ])('names no wait where $title', async (example) =>
  {
    setUpAgedProject(example);

    expect(getSpecValue(await runAudit()).findings).toMatchObject([
      { kind: 'advisory', name: 'json', fixedReleaseAge: null },
    ]);
  });

  it.each<AgedProject & { title: string; wait: { comesOfAgeAt: string; remainingMs: number; }; }>([
    {
      title: 'the fixed version brings in a package the platform accepted the one above with',
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0' } },
      packages: {
        http: buildHttpAcceptedWith([{ json: '1.2.0' }, { json: '1.4.2', text: '1.0.0' }]),
        json: [affectedJson, unfittingJson, { ...youngJson, dependencies: { text: '^1.0.0' } }],
        text: [{ version: '1.0.0' }],
        bytes: bytesVersions,
      },
      locked: lockedHttpAndJson,
      wait: youngJsonWait,
    },
    {
      title: 'the fixed version moves a locked package to the one the platform accepted',
      project: { dependencies: { http: '^1.0.0', json: '^1.0.0', text: '^1.0.0' } },
      packages: {
        http: buildHttpAcceptedWith([{ json: '1.2.0' }, { json: '1.4.2', text: '1.1.0' }]),
        json: [affectedJson, unfittingJson, { ...youngJson, dependencies: { text: '^1.0.0' } }],
        text: [{ version: '1.0.0' }, { version: '1.1.0' }],
        bytes: bytesVersions,
      },
      locked: { ...lockedHttpAndJson, text: buildLockedRegistryPackage('text', '1.0.0') },
      wait: youngJsonWait,
    },
    {
      title: 'another advisory reaches the fixed version, and a newer one is free of any',
      project: { dependencies: { json: '^1.0.0' } },
      packages: {
        json: [
          affectedJson,
          unfittingJson,
          { ...youngJson, advisories: [mediumAdvisory] },
          { version: '1.5.0', hoursAgo: 24 },
        ],
        bytes: bytesVersions,
      },
      locked: lockedJson,
      wait: { comesOfAgeAt: '2026-01-03T00:00:00.000Z', remainingMs: 48 * 60 * 60 * 1000 },
    },
    {
      title: 'an override of the project holds in place of a range that keeps the fixed version out',
      project: { dependencies: { http: '^1.0.0' }, overrides: { json: '^1.0.0' } },
      packages: {
        http: [{ version: '1.0.0', dependencies: { json: '~1.2.0' } }],
        json: [affectedJson, unfittingJson, youngJson],
        bytes: bytesVersions,
      },
      locked: lockedHttpAndJson,
      wait: youngJsonWait,
    },
    {
      title: 'unsafeDependencies waives what the platform accepted the package above with',
      project: { unsafeDependencies: { http: '^1.0.0' } },
      packages: {
        http: buildHttpAcceptedWith([{ json: '1.2.0' }]),
        json: [affectedJson, unfittingJson, youngJson],
        bytes: bytesVersions,
      },
      locked: lockedHttpAndJson,
      wait: youngJsonWait,
    },
    {
      title: 'a fix takes an older version meanwhile',
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [{ version: '1.1.0' }, affectedJson, unfittingJson, youngJson], bytes: bytesVersions },
      locked: lockedJson,
      wait: youngJsonWait,
    },
  ])('names the wait where $title', async ({ wait, ...project }) =>
  {
    setUpAgedProject(project);

    const { findings } = getSpecValue(await runAudit());

    // A waived package above gives a finding of its own.
    expect(findings.filter((finding) => finding.kind === 'advisory')).toMatchObject([
      { name: 'json', fixedReleaseAge: { wait: wait } },
    ]);
  });

  it.each<AgedProject & { title: string; localsFailure: BellError | null; }>([
    {
      title: 'a document only the search asks for',
      project: { dependencies: { json: '^1.0.0' } },
      packages: { json: [affectedJson, { ...youngJson, dependencies: { bytes: '^1.0.0' } }] },
      locked: lockedJson,
      localsFailure: null,
    },
    {
      title: 'the manifest of a path dependency',
      project: { dependencies: { json: '^1.0.0', tools: { path: '../tools' } } },
      packages: { json: [affectedJson, youngJson] },
      locked: { ...lockedJson, tools: { source: 'path', path: '../tools', dependencies: [] } },
      localsFailure: { code: 'manifest-not-found', message: 'No rattlebell.json in /work/tools.', fix: 'Restore it.' },
    },
  ])('answers without the wait where $title is missing', async ({ localsFailure, ...project }) =>
  {
    setUpAgedProject(project);
    specWorld.localsFailure = localsFailure;

    const audited = getSpecValue(await runAudit());
    const noticeTexts = listSpecNoticeTexts(specWorld.events);
    const fixError = getSpecError(await runAuditFix());

    expect(audited).toMatchObject({
      findings: [{ kind: 'advisory', name: 'json', fixedReleaseAge: null }],
      unchecked: [],
      fix: null,
    });
    expect(getExitStatus(audited)).toBe(2);
    expect(fixError.code).toBe(localsFailure?.code ?? 'not-found');
    expect(noticeTexts).toEqual([
      `The audit could not plan a fix, so it does not say whether one waits for the minimum release age. ${fixError.message}`,
    ]);
  });

  it('reports no notice and writes nothing where a fix stands', async () =>
  {
    publishSpecPackage('json', ['1.2.0', '1.4.2'], { advisories: { '1.2.0': [advisory] } });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile(lockedJson);

    const audited = getSpecValue(await runAudit());

    expect(audited).toMatchObject({ findings: [{ kind: 'advisory', name: 'json', fixedReleaseAge: null }], fix: null });
    expect(listSpecNoticeTexts(specWorld.events)).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });

  it('tells a registry that sends no advisories from one that knows none, without a status', async () =>
  {
    const names = ['csv', 'http', 'json', 'toml', 'xml', 'yaml'];

    for (const name of names)
    {
      publishSpecPackage(name, ['1.0.0'], { advisories: { '1.0.0': null } });
    }

    publishSpecPackage('zip', ['1.0.0']);
    specWorld.lockfile = buildSpecLockfile(
      Object.fromEntries([...names, 'zip'].map((name) => [name, buildLockedRegistryPackage(name, '1.0.0')])),
    );

    const audited = getSpecValue(await runAudit());

    expect(audited).toMatchObject({ findings: [], unservedAdvisories: names });
    expect(getExitStatus(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited).plain).toBe(`Nothing in the locked graph is known to be bad
warning  No word on security advisories for 6 packages
  csv, http, json, toml, xml, and 1 more: the registry sends no advisories for them, so one that reaches them would not show here
`);
  });

  it('takes the control characters and line breaks out of a summary', async () =>
  {
    const forged = buildSpecVersionAdvisory({ message: 'Slow.\nerror  \u001b[31m\u202eforged\r\u0007' });

    publishSpecPackage('json', ['1.0.0'], { advisories: { '1.0.0': [forged] } });
    lockDirectJson();

    const drawn = drawSpecResult(auditCommand, getSpecValue(await runAudit()));

    expect(drawn.person).toContain('fixed in 1.4.2: Slow. error [31mforged\n');
    expect(drawn.plain).toContain('fixed in 1.4.2: Slow. error [31mforged\n');
  });

  it('counts an advisory on a version that is unpublished', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], {
      states: { '1.0.0': 'unpublished' },
      advisories: { '1.0.0': [advisory] },
    });
    lockDirectJson();

    expect(getSpecValue(await runAudit()).findings.map((finding) => finding.kind)).toEqual([
      'advisory',
      'unpublished',
    ]);
  });
});

// With the real plan and the real resolver; audit-fix.spec.ts holds what the command does with a plan.
describe('auditCommand with --fix from the plan to the lockfile', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('moves the affected package alone to the nearest version, and finds nothing in a second run', async () =>
  {
    publishSpecPackage('http', ['1.0.0', '1.1.0'], {
      dependencies: { '1.0.0': { json: '^1.0.0' }, '1.1.0': { json: '^1.0.0' } },
    });
    publishSpecPackage('json', ['1.0.0', '1.1.0', '1.2.0', '1.3.0'], {
      advisories: { '1.0.0': [advisory], '1.1.0': [mediumAdvisory] },
    });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.0.0');

    const fixed = getSpecValue(await runAuditFix());

    expect(fixed).toMatchObject({
      findings: [],
      fix: {
        changes: [{ kind: 'moved', name: 'json', leftVersion: '1.0.0', tookVersion: '1.2.0' }],
        resolved: [{ name: 'json', version: '1.0.0', advisory: advisory }],
        held: [],
      },
    });
    expect(specWorld.savedLockfiles).toEqual([buildSpecLockedHttpWithJson('1.2.0')]);
    expect(specWorld.savedManifests).toEqual([]);
    expect(getSpecValue(await runAuditFix()).fix).toEqual({
      changes: [],
      resolved: [],
      held: [],
      capabilities: emptyCapabilityReview,
    });
    expect(specWorld.savedLockfiles).toHaveLength(1);
  });

  it('says of an older version that it is one, and why no newer one came', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0', '1.2.0'], {
      advisories: { '1.1.0': [advisory], '1.2.0': [advisory] },
    });
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.1.0') });

    const { plain } = drawSpecResult(auditCommand, getSpecValue(await runAuditFix()));

    expect(plain).toBe(`Packages  1 changed
Lockfile  written
json  1.1.0 → 1.0.0, an older version
Resolved: 1 security advisory
  json 1.1.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
warning  Moved to an older version: 1 package
  json 1.1.0: Moved to 1.0.0, an older version, because an advisory reaches every newer published version.
Nothing in the locked graph is known to be bad
`);
  });

  it('changes nothing where the range of the project admits no fixed version, and names the calls that do', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '2.0.0'], { advisories: { '1.0.0': [advisory] } });
    lockDirectJson();

    const held = getSpecValue(await runAuditFix());

    expect(specWorld.writes).toEqual([]);
    expect(getExitStatus(held)).toBe(2);
    expect(drawSpecResult(auditCommand, held).plain).toContain(`warning  Not fixed: 1 package
  json 1.0.0: Stays locked, because the ranges of the dependencies keep out 2.0.0, which no advisory reaches.
  Run \`bell add --registry https://r.test json@^2.0.0\`.
  Run \`bell audit --fix --registry https://r.test\`.
`);
  });

  it('takes the young version that closes the advisory, and names it in the question, the result, and both forms', async () =>
  {
    setUpYoungFixBelowHttp();

    const person = buildSpecPerson('y');
    const fixed = getSpecValue(
      await auditCommand.run({ options: { fix: true, severity: null }, positionals: [] }, {
        ...buildSpecCommandContext(),
        askPerson: person.askPerson,
      }),
    );

    expect(person.questions).toEqual([`
  ▲ b audit --fix moves 1 package

    json   1.2.0 → 1.4.2

    Resolves RATTLEBELL-2026-0001 of json 1.2.0

  ▲ Skipped the minimum release age to close an advisory: 1 package
    json 1.4.2, published 30 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes
    the folder it is joined to.
Install it? [y/N]`]);
    expect(specWorld.savedLockfiles).toEqual([buildSpecLockedHttpWithJson('1.4.2')]);
    expect(specWorld.savedManifests).toEqual([]);
    expect(fixed).toMatchObject({
      findings: [],
      youngFixes: [{
        name: 'json',
        version: '1.4.2',
        publishedAt: '2025-12-30T18:00:00.000Z',
        ageMs: 30 * 60 * 60 * 1000,
        closedAdvisories: [advisory],
      }],
      fix: { held: [] },
    });
    expect(getExitStatus(fixed)).toBe(0);
    expect(drawSpecResult(auditCommand, fixed)).toEqual({
      person: `
  ✓ Packages   1 changed
  ✓ Lockfile   written

  json   1.2.0 → 1.4.2

  ✓ Resolved: 1 security advisory
    json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it
    is joined to.

  ✓ Nothing in the locked graph is known to be bad

  ▲ Skipped the minimum release age to close an advisory: 1 package
    json 1.4.2, published 30 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes
    the folder it is joined to.
`,
      plain: `Packages  1 changed
Lockfile  written
json  1.2.0 → 1.4.2
Resolved: 1 security advisory
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
Nothing in the locked graph is known to be bad
${YOUNG_JSON_PLAIN_BLOCK}`,
    });
  });

  it('names the young version in the notice of a run without a terminal', async () =>
  {
    setUpYoungFixBelowHttp();

    const fixed = getSpecValue(await runAuditFix());
    const [noticeText] = listSpecNoticeTexts(specWorld.events);

    expect(`${noticeText}\n`).toContain(YOUNG_JSON_PLAIN_BLOCK);
    expect(fixed.youngFixes).toHaveLength(1);
    expect(specWorld.savedLockfiles).toEqual([buildSpecLockedHttpWithJson('1.4.2')]);
  });

  it('holds a young version that is not the nearest fix, and says from when an install takes it', async () =>
  {
    setUpWaitingFixBelowHttp({ http: '^1.0.0', json: '^1.2.0' });

    const held = getSpecValue(await runAuditFix());

    expect(held.findings).toMatchObject([{ name: 'json', fixedReleaseAge: { wait: youngJsonWait } }]);
    expect(specWorld.writes).toEqual([]);
    expect(getExitStatus(held)).toBe(2);
    expect(drawSpecResult(auditCommand, held).plain).toBe(`Packages  none moved
Lockfile  unchanged
warning  Not fixed: 1 package
  json 1.2.0: Stays locked, because the minimum release age keeps out 1.4.2, which no advisory reaches. An install takes it from 2026-01-02T18:00:00.000Z, in 42 hours.
  Run \`bell add --allow-young --registry https://r.test json@^1.2.0\`.
  Run \`bell audit --fix --registry https://r.test\`.
Reached by a security advisory: 1 package
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
  Path: app → json 1.2.0
`);
  });

  it('keeps the command of a finding that is no advisory', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], { yanks: { '1.0.0': yank }, advisories: { '1.0.0': [advisory] } });
    lockDirectJson();

    const { plain } = drawSpecResult(auditCommand, getSpecValue(await runAuditFix()));

    expect(plain).toContain('\n  Path: app → json 1.0.0\n  Fix: `bell update --registry https://r.test json`\n');
    expect(plain).not.toContain('Fix: `bell audit --fix');
  });
});

describe('auditCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
  });

  it('answers each kind of finding with its chain and its command, and each package it could not check', async () =>
  {
    setUpMixedProject();

    const audited = getSpecValue(await runAudit());

    expect(audited).toMatchObject({
      projectName: 'app',
      findings: [
        {
          kind: 'yanked',
          name: 'acme__ini',
          chain: [{ name: 'acme__ini' }],
          fixCommands: ['bell update --registry https://r.test @acme/ini'],
        },
        {
          kind: 'yanked',
          name: 'json',
          version: '1.2.0',
          yank: yank,
          chain: [
            { name: 'http', locked: buildLockedRegistryPackage('http', '1.0.0', ['json']) },
            { name: 'json', locked: buildLockedRegistryPackage('json', '1.2.0') },
          ],
          fixCommands: ['bell update --registry https://r.test json'],
        },
        {
          kind: 'waived',
          name: 'toml',
          list: 'unsafeDependencies',
          state: 'undecided',
          chain: [{ name: 'toml' }],
          fixCommands: ['bell add --registry https://r.test toml@^2.0.0'],
        },
        {
          kind: 'not-listed',
          name: 'xml',
          chain: [],
          fixCommands: ['bell update --registry https://r.test xml'],
        },
        {
          kind: 'not-accepted',
          name: 'yaml',
          reason: { kind: 'not-accepted', state: 'refused' },
          chain: [{ name: 'yaml' }],
          fixCommands: ['bell update --registry https://r.test yaml'],
        },
        {
          kind: 'unpublished',
          name: 'zip',
          chain: [{ name: 'zip' }],
          fixCommands: ['bell update --registry https://r.test zip'],
        },
      ],
      unchecked: [{ name: 'csv', error: { code: 'not-found' } }],
    });
    expect(getExitStatus(audited)).toBe(2);
  });

  it('draws a group for each kind, with the note on a yanked version once', async () =>
  {
    setUpMixedProject();

    expect(drawSpecResult(auditCommand, getSpecValue(await runAudit()))).toEqual({
      person: `
  ✗ Yanked: 2 packages
    @acme/ini 5.0.0: Breaks the parser; use 1.2.1.
    Path: app → @acme/ini 5.0.0
    Fix: b update --registry https://r.test @acme/ini
    json 1.2.0: Breaks the parser; use 1.2.1.
    Path: app → http 1.0.0 → json 1.2.0
    Fix: b update --registry https://r.test json
    An update keeps a yanked version when no other one fits what holds it. Then change that: its
    entry in overrides of rattlebell.json, the range in the manifest of a path dependency, or, with
    b add, the range of the first package of its path

  ✗ Unpublished: 1 package
    zip 1.0.0
    Path: app → zip 1.0.0
    Fix: b update --registry https://r.test zip

  ✗ Not listed by the registry: 1 package
    xml 4.0.0
    Path: none, no dependency of app leads to it any more
    Fix: b update --registry https://r.test xml

  ✗ Not accepted by the platform: 1 package
    yaml 0.3.0: the platform refused its proof
    Path: app → yaml 0.3.0
    Fix: b update --registry https://r.test yaml

  ▲ Waived by the project: 1 package
    toml 2.0.0 (in unsafeDependencies): undecided at the platform
    Path: app → toml 2.0.0
    Fix: b add --registry https://r.test toml@^2.0.0

  ▲ Could not check 1 package for a yank, an advisory, or the platform checks
    csv: its document did not load. Nothing at https://r.test/api/v1/packages/csv/document.
`,
      plain: `Yanked: 2 packages
  @acme/ini 5.0.0: Breaks the parser; use 1.2.1.
  Path: app → @acme/ini 5.0.0
  Fix: \`bell update --registry https://r.test @acme/ini\`
  json 1.2.0: Breaks the parser; use 1.2.1.
  Path: app → http 1.0.0 → json 1.2.0
  Fix: \`bell update --registry https://r.test json\`
  An update keeps a yanked version when no other one fits what holds it. Then change that: its entry in overrides of rattlebell.json, the range in the manifest of a path dependency, or, with \`bell add\`, the range of the first package of its path
Unpublished: 1 package
  zip 1.0.0
  Path: app → zip 1.0.0
  Fix: \`bell update --registry https://r.test zip\`
Not listed by the registry: 1 package
  xml 4.0.0
  Path: none, no dependency of app leads to it any more
  Fix: \`bell update --registry https://r.test xml\`
Not accepted by the platform: 1 package
  yaml 0.3.0: the platform refused its proof
  Path: app → yaml 0.3.0
  Fix: \`bell update --registry https://r.test yaml\`
warning  Waived by the project: 1 package
  toml 2.0.0 (in unsafeDependencies): undecided at the platform
  Path: app → toml 2.0.0
  Fix: \`bell add --registry https://r.test toml@^2.0.0\`
warning  Could not check 1 package for a yank, an advisory, or the platform checks
  csv: its document did not load. Nothing at https://r.test/api/v1/packages/csv/document.
`,
    });
  });

  it('draws the two commands that move a package of failedProofDependencies off a yank in their order', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], { yanks: { '1.0.0': yank } });
    lockDirectJson();
    specWorld.manifest = buildSpecManifest({}, { failedProofDependencies: { json: '1.0.0' } });

    const drawn = drawSpecResult(auditCommand, getSpecValue(await runAudit()));

    expect(drawn.person).toContain(
      '\n    Fix: b add --registry https://r.test json, then b update --registry https://r.test json\n',
    );
    expect(drawn.plain).toContain(
      '\n  Fix: `bell add --registry https://r.test json`, then `bell update --registry https://r.test json`\n',
    );
  });

  it('writes nothing, also with CI set, and reads each document once', async () =>
  {
    setUpMixedProject();

    getSpecValue(await runAudit({ CI: 'true' }));

    expect(specWorld.writes).toEqual([]);
    expect(specWorld.documentReads.toSorted()).toEqual([
      'acme__ini',
      'http',
      'json',
      'tls',
      'toml',
      'xml',
      'yaml',
      'zip',
    ]);
  });

  it('names the first chain bell why lists', async () =>
  {
    setUpMixedProject();

    const audited = getSpecValue(await runAudit());
    const why = getSpecValue(
      await whyCommand.run(
        { options: { shortest: false, limit: null }, positionals: ['json'] },
        buildSpecCommandContext(),
      ),
    );

    expect(why.chains).toHaveLength(2);
    expect(audited.findings.find((finding) => finding.name === 'json')?.chain).toEqual(why.chains[0]);
  });

  it('ends with 0 and one calm line when every package is checked and nothing is found', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0']);
    lockDirectJson();

    const audited = getSpecValue(await runAudit());

    expect(audited).toEqual({
      projectName: 'app',
      findings: [],
      unchecked: [],
      unservedAdvisories: [],
      youngFixes: [],
      failingSeverity: 'low',
      fix: null,
    });
    expect(getExitStatus(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited)).toEqual({
      person: '\n  ✓ Nothing in the locked graph is known to be bad\n',
      plain: 'Nothing in the locked graph is known to be bad\n',
    });
  });

  it('ends with 0 for a project that locks no package of the registry', async () =>
  {
    specWorld.lockfile = buildSpecLockfile({});

    expect(getExitStatus(getSpecValue(await runAudit()))).toBe(0);
  });

  it('ends with 3 when the project only waives a package', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], { platforms: { '1.0.0': 'pending' } });
    lockDirectJson();
    specWorld.manifest = buildSpecManifest({}, { unsafeDependencies: { json: '^1.0.0' } });

    expect(getExitStatus(getSpecValue(await runAudit()))).toBe(3);
  });

  it('ends with 1 when a package could not be checked beside a waived one', async () =>
  {
    publishSpecPackage('json', ['1.0.0'], { platforms: { '1.0.0': 'pending' } });
    specWorld.manifest = buildSpecManifest({ csv: '^3.0.0' }, { unsafeDependencies: { json: '^1.0.0' } });
    specWorld.lockfile = buildSpecLockfile({
      csv: buildLockedRegistryPackage('csv', '3.0.0'),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const audited = getSpecValue(await runAudit());

    expect(audited.unchecked.map((unchecked) => unchecked.name)).toEqual(['csv']);
    expect(getExitStatus(audited)).toBe(1);
  });

  it('fails with the first error when no document loads', async () =>
  {
    lockDirectJson();

    expect(getSpecError(await runAudit()).code).toBe('not-found');
  });

  it('names every document in one error where a run offline holds none', async () =>
  {
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0', acme__ini: '^5.0.0' });
    specWorld.lockfile = buildSpecLockfile({
      acme__ini: buildLockedRegistryPackage('acme__ini', '5.0.0'),
      json: buildLockedRegistryPackage('json', '1.0.0'),
    });

    const error = getSpecError(
      await auditCommand.run({ options: noOptions, positionals: [] }, buildSpecOfflineCommandContext()),
    );

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain('does not hold the document of @acme/ini and the document of json.');
  });

  it('answers not-installed for a project without a lockfile, naming the same command to run again', async () =>
  {
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });

    const error = getSpecError(await runAudit());

    expect(error.code).toBe('not-installed');
    expect(error.fix).toContain('bell audit');
  });
});

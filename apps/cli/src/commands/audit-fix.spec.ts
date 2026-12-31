import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import type { CommandContext } from '../command.ts';
import type * as AdvisoryFixModule from '../resolve/advisory-fix.ts';
import type { AdvisoryFix } from '../resolve/advisory-fix.ts';
import type { HeldFix } from '../resolve/held-fix.ts';
import type { AffectedVersion } from '../resolve/locked-versions.ts';
import type { AuditResult } from './audit.ts';

import { emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specUnreadError } from '../testing/capability-readings.ts';
import { buildSpecPerson, listSpecNoticeTexts } from '../testing/command-context.ts';
import { specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildSpecCommandContext,
  buildSpecLockedHttpWithJson,
  buildSpecManifest,
  buildSpecPinnedManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
  toSpecVersion,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { auditCommand } from './audit.ts';

const { planAdvisoryFix } = vi.hoisted(() =>
{
  return { planAdvisoryFix: vi.fn<typeof AdvisoryFixModule.planAdvisoryFix>() };
});

// The rules of the plan have their home in resolve/advisory-fix.ts; the resolver behind the install is the real one.
vi.mock('../resolve/advisory-fix.ts', () => ({ planAdvisoryFix: planAdvisoryFix }));

const advisory = buildSpecVersionAdvisory();

const affectedJson: AffectedVersion = {
  name: toSpecName('json'),
  version: toSpecVersion('1.2.0'),
  advisory: advisory,
};

const heldHttp: HeldFix = {
  name: toSpecName('http'),
  lockedVersion: toSpecVersion('1.0.0'),
  tookVersion: null,
  reason: { kind: 'none-published' },
  steps: [{ kind: 'command', command: 'bell add http@^2.0.0' }, { kind: 'command', command: 'bell audit --fix' }],
};

const youngWait = { comesOfAgeAt: '2026-01-02T18:00:00.000Z', remainingMs: 42 * 60 * 60 * 1000 };

const youngHttp: HeldFix = {
  ...heldHttp,
  reason: {
    kind: 'too-young',
    version: toSpecVersion('1.4.2'),
    releaseAge: {
      wait: youngWait,
      entries: ['http'],
      youngVersions: [{
        name: toSpecName('http'),
        version: toSpecVersion('1.4.2'),
        publishedAt: '2025-12-30T18:00:00.000Z',
        reason: { kind: 'too-young', ...youngWait, acceptanceRefusal: null },
      }],
    },
  },
};

const planSpecFix = (fix: Partial<AdvisoryFix>): void =>
{
  planAdvisoryFix.mockImplementation((params) =>
  {
    return Promise.resolve({
      success: true,
      value: { lockfile: params.lockfile, resolved: [], held: [], youngFixes: [], ...fix },
    });
  });
};

const runFix = (params: {
  context?: Partial<CommandContext>;
  env?: Record<string, string>;
  severity?: string;
} = {}): Promise<BellResult<AuditResult>> =>
{
  return auditCommand.run(
    { options: { fix: true, severity: params.severity ?? null }, positionals: [] },
    { ...buildSpecCommandContext(params.env), ...params.context },
  );
};

const NOTICE = `warning  \`bell audit --fix\` moves 1 package
  json  1.2.0 → 1.4.2
  Resolves RATTLEBELL-2026-0001 of json 1.2.0`;

describe('auditCommand with --fix', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    planAdvisoryFix.mockReset();
    publishSpecPackage('http', ['1.0.0'], { dependencies: { '1.0.0': { json: '^1.0.0' } } });
    // The plan takes 1.4.2, so a resolution of its own would show by the newer 1.5.0.
    publishSpecPackage('json', ['1.2.0', '1.4.2', '1.5.0'], { advisories: { '1.2.0': [advisory] } });
    specWorld.manifest = buildSpecManifest({ http: '^1.0.0' });
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.2.0');
    planSpecFix({ lockfile: buildSpecLockedHttpWithJson('1.4.2'), resolved: [affectedJson] });
  });

  it('installs exactly the lockfile of the plan, and audits what it wrote', async () =>
  {
    const audited = getSpecValue(await runFix());

    expect(specWorld.savedLockfiles).toEqual([buildSpecLockedHttpWithJson('1.4.2')]);
    expect(specWorld.savedManifests).toEqual([]);
    expect(audited).toMatchObject({
      findings: [],
      unchecked: [],
      fix: {
        changes: [{ kind: 'moved', name: 'json', leftVersion: '1.2.0', tookVersion: '1.4.2' }],
        resolved: [affectedJson],
        held: [],
      },
    });
    expect(auditCommand.exitStatus?.(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited)).toEqual({
      person: `
  ✓ Packages   1 changed
  ✓ Lockfile   written

  json   1.2.0 → 1.4.2

  ✓ Resolved: 1 security advisory
    json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it
    is joined to.

  ✓ Nothing in the locked graph is known to be bad
`,
      plain: `Packages  1 changed
Lockfile  written
json  1.2.0 → 1.4.2
Resolved: 1 security advisory
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
Nothing in the locked graph is known to be bad
`,
    });
  });

  it('reads each document once and no list of toolchains', async () =>
  {
    getSpecValue(await runFix());

    expect(specWorld.documentReads.toSorted()).toEqual(['http', 'json']);
    expect(specWorld.toolchainListReadCount).toBe(0);
  });

  it('says the plan as a notice and goes on without a person, also with CI set', async () =>
  {
    getSpecValue(await runFix({ env: { CI: 'true' } }));

    expect(listSpecNoticeTexts(specWorld.events)).toEqual([NOTICE]);
    expect(specWorld.savedLockfiles).toHaveLength(1);
  });

  it('shows the plan to a person before the first write, and installs it for a yes', async () =>
  {
    const writesAtQuestion: string[][] = [];
    const person = buildSpecPerson('y', () =>
    {
      writesAtQuestion.push([...specWorld.writes]);
    });

    getSpecValue(await runFix({ context: { askPerson: person.askPerson } }));

    expect(person.questions).toEqual([`
  ▲ b audit --fix moves 1 package

    json   1.2.0 → 1.4.2

    Resolves RATTLEBELL-2026-0001 of json 1.2.0
Install it? [y/N]`]);
    expect(writesAtQuestion).toEqual([[]]);
    expect(listSpecNoticeTexts(specWorld.events)).toEqual([]);
    expect(specWorld.savedLockfiles).toHaveLength(1);
  });

  it('writes nothing where the person answers n', async () =>
  {
    const error = getSpecError(await runFix({ context: { askPerson: buildSpecPerson('n').askPerson } }));

    expect(error.code).toBe('confirmation-required');
    expect(error.fix).toContain('`bell audit --fix --registry https://r.test`');
    expect(specWorld.writes).toEqual([]);
  });

  it.each([
    {
      title: 'the manifest',
      edit: () =>
      {
        specWorld.manifest = { ...specWorld.manifest, description: 'Edited while the person read the plan.' };
      },
      change: 'rattlebell.json holds something else',
    },
    {
      title: 'a path dependency',
      edit: () =>
      {
        specWorld.locals = {
          [toSpecName('shapes')]: { path: '../shapes', manifest: buildSpecManifest({ json: '^1.0.0' }) },
        };
      },
      change: 'the rattlebell.json of a path dependency holds something else',
    },
    {
      title: 'the lockfile',
      edit: () =>
      {
        specWorld.lockfile = buildSpecLockedHttpWithJson('1.5.0');
      },
      change: 'rattlebell.lock locks something else',
    },
  ])('writes neither file after an edit of $title since the plan', async ({ change, edit }) =>
  {
    const person = buildSpecPerson('y', edit);
    const error = getSpecError(await runFix({ context: { askPerson: person.askPerson } }));

    expect(error.code).toBe('confirmation-required');
    expect(error.message).toContain(`The project changed while the command ran: ${change}.`);
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('keeps the toolchain and the one for a Mac, and plans with the compiler of the project', async () =>
  {
    const toolchains = { formatVersion: 3, toolchain: specLockedRelease, macToolchain: specLockedMacBuild } as const;
    const planned: LockfileFormat2 = { ...buildSpecLockedHttpWithJson('1.4.2'), ...toolchains };

    specWorld.manifest = buildSpecPinnedManifest({ http: '^1.0.0' });
    specWorld.lockfile = { ...buildSpecLockedHttpWithJson('1.2.0'), ...toolchains };
    planSpecFix({ lockfile: planned, resolved: [affectedJson] });

    getSpecValue(await runFix());

    expect(specWorld.savedLockfiles).toEqual([planned]);
    expect(specWorld.toolchainListReadCount).toBe(0);
    expect(planAdvisoryFix.mock.calls[0]?.[0].compiler).toEqual(specLockedRelease.compiler);
  });

  it('plans nothing and prints the audit alone where no advisory reaches a version', async () =>
  {
    specWorld.lockfile = buildSpecLockedHttpWithJson('1.4.2');

    const audited = getSpecValue(await runFix());

    expect(planAdvisoryFix).not.toHaveBeenCalled();
    expect(specWorld.writes).toEqual([]);
    expect(audited.fix).toEqual({ changes: [], resolved: [], held: [], capabilities: emptyCapabilityReview });
    expect(drawSpecResult(auditCommand, audited).plain).toBe('Nothing in the locked graph is known to be bad\n');
  });

  it('asks nothing and writes nothing where no package can move, and names the steps of each', async () =>
  {
    const person = buildSpecPerson('y');

    planSpecFix({ held: [heldHttp] });

    const audited = getSpecValue(await runFix({ context: { askPerson: person.askPerson } }));
    const { plain } = drawSpecResult(auditCommand, audited);

    expect(person.questions).toEqual([]);
    expect(specWorld.writes).toEqual([]);
    expect(audited.fix).toEqual({ changes: [], resolved: [], held: [heldHttp], capabilities: emptyCapabilityReview });
    expect(auditCommand.exitStatus?.(audited)).toBe(2);
    expect(plain).toContain(`Packages  none moved
Lockfile  unchanged
warning  Not fixed: 1 package
  http 1.0.0: `);
    expect(plain).toContain('`bell add http@^2.0.0`');
    expect(plain).toContain('\nReached by a security advisory: 1 package\n  json 1.2.0: ');
  });

  it('reviews the capabilities of the plan before it writes the lockfile, and draws the answer', async () =>
  {
    const previousLockfile = specWorld.lockfile;
    specWorld.capabilityReview = { gained: [], unread: [{ name: toSpecName('json'), error: specUnreadError }] };

    const audited = getSpecValue(await runFix());

    expect(specWorld.reviews).toMatchObject([{
      commandText: 'bell audit --fix',
      change: { previous: { lockfile: previousLockfile }, plan: { lockfile: specWorld.savedLockfiles[0] } },
      writesBefore: ['record', 'package', 'package'],
    }]);
    expect(audited.fix?.capabilities).toEqual(specWorld.capabilityReview);
    expect(auditCommand.exitStatus?.(audited)).toBe(0);
    expect(drawSpecResult(auditCommand, audited).plain).toContain(`
warning  Could not read what 1 package may do
  json: The compiler ended early.
  Fix: Run \`bell capabilities\` again.
Nothing in the locked graph is known to be bad
`);
  });

  it('fails and writes no file of the project where the review fails', async () =>
  {
    specWorld.capabilityReviewFailure = specUnreadError;

    expect(getSpecError(await runFix())).toEqual(specUnreadError);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('names what stays held in the plan, and answers the findings the new lockfile leaves', async () =>
  {
    specWorld.documents = [];
    publishSpecPackage('http', ['1.0.0'], {
      dependencies: { '1.0.0': { json: '^1.0.0' } },
      advisories: { '1.0.0': [advisory] },
    });
    publishSpecPackage('json', ['1.2.0', '1.4.2'], { advisories: { '1.2.0': [advisory] } });
    planSpecFix({ lockfile: buildSpecLockedHttpWithJson('1.4.2'), resolved: [affectedJson], held: [youngHttp] });

    const audited = getSpecValue(await runFix());
    const [noticeText] = listSpecNoticeTexts(specWorld.events);

    expect(noticeText).toContain('\nwarning  Not fixed: 1 package\n  http 1.0.0: ');
    expect(noticeText).toContain('`bell add http@^2.0.0`');
    expect(audited.findings).toMatchObject([
      {
        kind: 'advisory',
        name: 'http',
        fixedReleaseAge: {
          version: '1.4.2',
          wait: youngWait,
          entries: ['http'],
          youngVersions: [{ name: 'http', version: '1.4.2' }],
          steps: youngHttp.steps,
        },
      },
    ]);
    expect(auditCommand.exitStatus?.(audited)).toBe(2);
    expect(planAdvisoryFix).toHaveBeenCalledTimes(1);
  });

  it('fixes an advisory below --severity too', async () =>
  {
    const audited = getSpecValue(await runFix({ severity: 'critical' }));

    expect(planAdvisoryFix.mock.calls[0]?.[0].affected).toEqual([affectedJson]);
    expect(audited).toMatchObject({ failingSeverity: 'critical', fix: { resolved: [affectedJson] } });
  });

  it('ends with the error of a plan that fails, and writes nothing', async () =>
  {
    planAdvisoryFix.mockResolvedValue({
      success: false,
      error: { code: 'registry-unreachable', message: 'The registry did not answer.', fix: 'Try again later.' },
    });

    expect(getSpecError(await runFix()).code).toBe('registry-unreachable');
    expect(specWorld.writes).toEqual([]);
  });
});

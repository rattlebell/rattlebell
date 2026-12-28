import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { VersionYank } from '@rattlebell/contract/package-document';

import '../testing/dependency-command-mocks.ts';

import type { AuditResult } from './audit.ts';

import { buildNotStoredError, formatDocumentText } from '../lib/offline.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
  toSpecName,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { auditCommand } from './audit.ts';
import { whyCommand } from './why.ts';

const yank: VersionYank = { message: 'Breaks the parser; use 1.2.1.', yankedAt: '2025-06-01T00:00:00.000Z' };

const runAudit = (env: Record<string, string> = {}): Promise<BellResult<AuditResult>> =>
{
  return auditCommand.run({ options: {}, positionals: [] }, buildSpecCommandContext(env));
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

  ▲ Could not check 1 package for a yank or the platform checks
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
warning  Could not check 1 package for a yank or the platform checks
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
      await whyCommand.run({ options: {}, positionals: ['json'] }, buildSpecCommandContext()),
    );

    expect(why.chains).toHaveLength(2);
    expect(audited.findings.find((finding) => finding.name === 'json')?.chain).toEqual(why.chains[0]);
  });

  it('ends with 0 and one calm line when every package is checked and nothing is found', async () =>
  {
    publishSpecPackage('json', ['1.0.0', '1.1.0']);
    lockDirectJson();

    const audited = getSpecValue(await runAudit());

    expect(audited).toEqual({ projectName: 'app', findings: [], unchecked: [] });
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

    const context = buildSpecCommandContext();
    const error = getSpecError(
      await auditCommand.run({ options: {}, positionals: [] }, {
        ...context,
        offline: specOfflineRun,
        registry: {
          ...context.registry,
          packages: {
            ...context.registry.packages,
            getPackageDocument: (request) =>
            {
              return Promise.resolve({
                success: false,
                error: buildNotStoredError([formatDocumentText(toSpecName(request.name))]),
              });
            },
          },
        },
      }),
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

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { SpecPerson } from '../testing/command-context.ts';
import type { InstallCommandResult } from './install.ts';

import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';
import { specAcceptedElsewhere, specOtherCompiler } from '@rattlebell/contract/package-document.fixtures';

import '../testing/dependency-command-mocks.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecPerson, listSpecNoticeTexts } from '../testing/command-context.ts';
import {
  specListedMacBuild,
  specListedRelease,
  specLockedMacBuild,
  specLockedRelease,
} from '../testing/compiler-release.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedLockfile,
  buildSpecPinnedManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { installCommand } from './install.ts';

// The real resolver runs here, which install.spec.ts replaces. Without a person, nobody can answer a question.
const runInstall = (
  frozenLockfile: boolean | null,
  env: Record<string, string> = {},
  person: SpecPerson | null = null,
): Promise<BellResult<InstallCommandResult>> =>
{
  return installCommand.run(
    { options: { 'frozen-lockfile': frozenLockfile }, positionals: [] },
    { ...buildSpecCommandContext(env), askPerson: person?.askPerson ?? null },
  );
};

const otherListedRelease = buildSpecImportedToolchain({
  compiler: specOtherCompiler,
  importedAt: '2026-12-22T10:00:00.000Z',
  proofKit: null,
});

const newerJsonPackages = { json: buildLockedRegistryPackage('json', '1.5.0') };

describe('installCommand with a pinned compiler', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.0.0', '1.4.0', '1.5.0'], { platforms: { '1.5.0': specAcceptedElsewhere } });
  });

  it.each<{ title: string; manifest: ProjectManifest; isLocked: boolean; version: string; line: string; }>([
    {
      title: 'takes the older version proved with the pinned compiler and says why it passed over the newer one',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.4.0',
      line:
        '  took json 1.4.0, passed over 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)',
    },
    {
      title: 'moves a locked version that still fits its range once the pin is a compiler that did not prove it',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: true,
      version: '1.4.0',
      line:
        '  took json 1.4.0, passed over 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)',
    },
    {
      title: 'keeps a waived locked version proved with another compiler and says so',
      manifest: buildSpecPinnedManifest({}, { unsafeDependencies: { json: '^1.0.0' } }),
      isLocked: true,
      version: '1.5.0',
      line:
        '  json 1.5.0 (in unsafeDependencies): proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3',
    },
    {
      title: 'takes without a pin the newest version whichever compiler proved it, and passes over none',
      manifest: buildSpecManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.5.0',
      line: 'Links      1 already in place in .rattlebell/crates',
    },
  ])('$title', async (example) =>
  {
    const buildLockfile = example.manifest.rattle === null ? buildSpecLockfile : buildSpecPinnedLockfile;

    specWorld.manifest = example.manifest;
    specWorld.lockfile = example.isLocked ? buildSpecLockfile(newerJsonPackages) : null;

    const installed = getSpecValue(await runInstall(null));

    expect(installed).toMatchObject({ packages: { json: { version: example.version } } });
    expect(specWorld.lockfile).toEqual(buildLockfile({ json: buildLockedRegistryPackage('json', example.version) }));
    expect(drawSpecResult(installCommand, installed).plain.trimEnd().split('\n').at(-1)).toBe(example.line);
  });

  it('fails a frozen install on a locked version proved with another compiler, naming the install that moves it, before any write', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecPinnedLockfile(newerJsonPackages);

    const installed = await runInstall(true);

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
    expect(specWorld.writes).toEqual([]);
  });

  it('fails a frozen install whose lockfile holds no toolchain of the pin, and reads no list', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') });

    expect(getSpecError(await runInstall(true)).code).toBe('lockfile-frozen');
    expect(specWorld.toolchainListReadCount).toBe(0);
    expect(specWorld.writes).toEqual([]);
  });

  it('replaces the toolchain entry of another release than the pin', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = {
      ...buildSpecLockfile(newerJsonPackages),
      toolchain: { ...specLockedRelease, compiler: specOtherCompiler },
    };

    getSpecValue(await runInstall(null));

    expect(specWorld.lockfile).toEqual(
      buildSpecPinnedLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }),
    );
    expect(specWorld.toolchainListReadCount).toBe(1);
  });

  describe('and a toolchain for a Mac in its lockfile', () =>
  {
    const lockedPackages = { json: buildLockedRegistryPackage('json', '1.4.0') };
    const macLockfile: LockfileFormat2 = {
      ...buildSpecLockfile(lockedPackages),
      formatVersion: 3,
      toolchain: specLockedRelease,
      macToolchain: specLockedMacBuild,
    };
    const otherLockfile: LockfileFormat2 = {
      ...buildSpecLockfile(lockedPackages),
      formatVersion: 3,
      toolchain: { ...specLockedRelease, compiler: specOtherCompiler },
      macToolchain: { ...specLockedMacBuild, compiler: { ...specOtherCompiler, target: 'aarch64-darwin' } },
    };

    beforeEach(() =>
    {
      specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    });

    it('keeps it, also in a frozen install, and reads no list for it', async () =>
    {
      specWorld.lockfile = macLockfile;

      getSpecValue(await runInstall(null));
      getSpecValue(await runInstall(true));

      expect(specWorld.lockfile).toEqual(macLockfile);
      expect(specWorld.toolchainListReadCount).toBe(0);
    });

    it('takes the one of the new pin along', async () =>
    {
      specWorld.lockfile = otherLockfile;
      specWorld.toolchains = [specListedMacBuild, specListedRelease];

      getSpecValue(await runInstall(null));

      expect(specWorld.lockfile).toEqual(macLockfile);
      expect(listSpecNoticeTexts(specWorld.events)).toEqual([]);
    });

    it('gives it up where the registry lists none for the new pin, and says so', async () =>
    {
      specWorld.lockfile = otherLockfile;

      getSpecValue(await runInstall(null));

      expect(specWorld.lockfile).toEqual(buildSpecPinnedLockfile(lockedPackages));
      expect(listSpecNoticeTexts(specWorld.events)).toEqual([
        'The registry lists no toolchain of Rattle Foundation 0.1.0-preview.3 for macOS on Apple silicon, so rattlebell.lock locks none any more.',
      ]);
    });

    it('loses it without a word along with the pin', async () =>
    {
      specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
      specWorld.lockfile = otherLockfile;

      getSpecValue(await runInstall(null));

      expect(specWorld.lockfile).toEqual(buildSpecLockfile(lockedPackages));
      expect(listSpecNoticeTexts(specWorld.events)).toEqual([]);
    });
  });

  it('answers toolchain-not-found for a pin the registry does not list, before it resolves or writes', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.toolchains = [otherListedRelease];

    expect(getSpecError(await runInstall(null)).code).toBe('toolchain-not-found');
    expect(specWorld.documentReads).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });
});

const OLD_PIN = '0123456789abcdef0123456789abcdef01234567';

describe('installCommand on a project from before bell 0.9.0', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.0.0', '1.4.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.toolchains = [specListedRelease, otherListedRelease];
  });

  it.each([{ env: {} }, { env: { CI: 'true' } }])(
    'pins the newest toolchain, writes the lockfile anew, and names both with --no-frozen-lockfile and $env',
    async ({ env }) =>
    {
      specWorld.oldPin = OLD_PIN;
      specWorld.hasOldLockfile = true;

      const installed = getSpecValue(await runInstall(false, env));

      expect(specWorld.manifest).toEqual(buildSpecPinnedManifest({ json: '^1.0.0' }));
      expect(specWorld.lockfile).toEqual(
        buildSpecPinnedLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }),
      );
      expect(specWorld.toolchainListReadCount).toBe(1);
      expect(installed.move).toEqual({
        pin: { oldPin: OLD_PIN, newPin: 'rattle-foundation@0.1.0-preview.3' },
        hasReplacedLockfile: true,
      });
      expect(drawSpecResult(installCommand, installed)).toEqual({
        person: `
  ✓ Compiler pin   0123456 → rattle-foundation@0.1.0-preview.3
  ✓ 1 package      1 downloaded
  ✓ Lockfile       rewritten for bell 0.9

  Next   b build
`,
        plain:
          `Compiler pin  moved from the commit ${OLD_PIN} to rattle-foundation@0.1.0-preview.3, the newest release in the registry
1 package     1 downloaded
Lockfile      rewritten for bell 0.9, every dependency resolved anew
Links         1 already in place in .rattlebell/crates
`,
      });
    },
  );

  it('replaces an old lockfile alone, and leaves a manifest without a pin as it is', async () =>
  {
    specWorld.hasOldLockfile = true;

    const installed = getSpecValue(await runInstall(false));

    expect(installed.move).toEqual({ pin: null, hasReplacedLockfile: true });
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.lockfile).toEqual(buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }));
  });

  it('changes nothing when the registry lists no toolchain to pin', async () =>
  {
    specWorld.oldPin = OLD_PIN;
    specWorld.hasOldLockfile = true;
    specWorld.toolchains = [];

    expect(getSpecError(await runInstall(false)).code).toBe('toolchain-not-found');
    expect(specWorld.writes).toEqual([]);
  });

  it.each<{ title: string; frozenLockfile: boolean | null; oldPin: string | null; code: string; }>([
    { title: 'an old pin without the flag', frozenLockfile: null, oldPin: OLD_PIN, code: 'invalid-manifest' },
    { title: 'an old pin with --frozen-lockfile', frozenLockfile: true, oldPin: OLD_PIN, code: 'invalid-manifest' },
    { title: 'an old lockfile without the flag', frozenLockfile: null, oldPin: null, code: 'invalid-lockfile' },
  ])('answers the error that names the command for $title, and writes nothing', async (example) =>
  {
    specWorld.oldPin = example.oldPin;
    specWorld.hasOldLockfile = true;

    const error = getSpecError(await runInstall(example.frozenLockfile));

    expect(error.code).toBe(example.code);
    expect(error.fix).toContain('bell install --no-frozen-lockfile');
    expect(specWorld.writes).toEqual([]);
  });

  describe('with a person at a terminal', () =>
  {
    beforeEach(() =>
    {
      specWorld.oldPin = OLD_PIN;
      specWorld.hasOldLockfile = true;
    });

    it.each(['', '  ', 'y', 'Y', 'yes', ' YES '])('moves both files over after the answer "%s"', async (answer) =>
    {
      const person = buildSpecPerson(answer);
      const installed = getSpecValue(await runInstall(null, {}, person));

      expect(person.questions).toEqual([`
  ▲ Your compiler pin uses an old format

    0123456  →  rattle-foundation@0.1.0-preview.3
    newest release in the registry

    rattlebell.lock has an old format too, so every dependency resolves anew
Update rattlebell.json? [Y/n]`]);
      expect(installed.move).toEqual({
        pin: { oldPin: OLD_PIN, newPin: 'rattle-foundation@0.1.0-preview.3' },
        hasReplacedLockfile: true,
      });
      expect(specWorld.manifest).toEqual(buildSpecPinnedManifest({ json: '^1.0.0' }));
      expect(specWorld.lockfile).toEqual(
        buildSpecPinnedLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }),
      );
      expect(specWorld.toolchainListReadCount).toBe(1);
    });

    it.each([
      { title: 'n', answer: 'n', cause: 'the answer was not yes' },
      { title: 'another word', answer: 'yep', cause: 'the answer was not yes' },
      { title: 'the end of the input', answer: null, cause: 'the input ended without an answer' },
    ])('changes nothing after $title', async ({ answer, cause }) =>
    {
      expect(getSpecError(await runInstall(null, {}, buildSpecPerson(answer)))).toEqual({
        code: 'confirmation-required',
        message: `Nobody confirmed the update of rattlebell.json, because ${cause}. Nothing was changed.`,
        fix:
          'Run `bell install` again at a terminal and answer the question with y. An AI agent stops here and leaves the answer to its user.',
      });
      expect(specWorld.writes).toEqual([]);
    });

    it('asks for an old pin alone without a word on the lockfile', async () =>
    {
      const person = buildSpecPerson('');

      specWorld.hasOldLockfile = false;

      const installed = getSpecValue(await runInstall(null, {}, person));

      expect(person.questions).toEqual([`
  ▲ Your compiler pin uses an old format

    0123456  →  rattle-foundation@0.1.0-preview.3
    newest release in the registry
Update rattlebell.json? [Y/n]`]);
      expect(installed.move).toMatchObject({ pin: { oldPin: OLD_PIN }, hasReplacedLockfile: false });
    });

    it('asks for an old lockfile alone, reads no toolchains, and names the lockfile after a no', async () =>
    {
      const person = buildSpecPerson('');

      specWorld.oldPin = null;

      const refused = getSpecError(await runInstall(null, {}, buildSpecPerson('n')));
      const installed = getSpecValue(await runInstall(null, {}, person));

      expect(refused.message).toContain('Nobody confirmed the update of rattlebell.lock');
      expect(person.questions).toEqual([`
  ▲ Your lockfile uses an old format

    The update resolves every dependency anew
Update rattlebell.lock? [Y/n]`]);
      expect(installed.move).toEqual({ pin: null, hasReplacedLockfile: true });
      expect(specWorld.toolchainListReadCount).toBe(0);
    });

    it('asks nothing for a project of today', async () =>
    {
      const person = buildSpecPerson('n');

      specWorld.oldPin = null;
      specWorld.hasOldLockfile = false;

      getSpecValue(await runInstall(null, {}, person));

      expect(person.questions).toEqual([]);
    });

    it('moves over with --no-frozen-lockfile and asks nothing', async () =>
    {
      const person = buildSpecPerson('n');
      const installed = getSpecValue(await runInstall(false, {}, person));

      expect(installed.move).toMatchObject({ pin: { oldPin: OLD_PIN }, hasReplacedLockfile: true });
      expect(person.questions).toEqual([]);
    });

    it('answers the error of the old pin with --frozen-lockfile and asks nothing', async () =>
    {
      const person = buildSpecPerson('y');

      expect(getSpecError(await runInstall(true, {}, person)).code).toBe('invalid-manifest');
      expect(person.questions).toEqual([]);
      expect(specWorld.writes).toEqual([]);
    });

    it('asks nothing when the registry lists no toolchain to pin', async () =>
    {
      const person = buildSpecPerson('y');

      specWorld.toolchains = [];

      expect(getSpecError(await runInstall(null, {}, person)).code).toBe('toolchain-not-found');
      expect(person.questions).toEqual([]);
    });

    it('keeps a dependency written by hand while the question waits', async () =>
    {
      const person = buildSpecPerson('y', () =>
      {
        specWorld.manifest = buildSpecManifest({ json: '~1.0.0' });
      });

      getSpecValue(await runInstall(null, {}, person));

      expect(specWorld.manifest).toEqual(buildSpecPinnedManifest({ json: '~1.0.0' }));
    });

    it.each([
      {
        title: 'the pin',
        editProject: (): void =>
        {
          specWorld.oldPin = 'f'.repeat(40);
        },
        change: 'rattlebell.json holds another pin',
      },
      {
        title: 'the lockfile',
        editProject: (): void =>
        {
          specWorld.hasOldLockfile = false;
        },
        change: 'rattlebell.lock has another format',
      },
    ])('writes neither file when $title changes while the question waits', async ({ editProject, change }) =>
    {
      expect(getSpecError(await runInstall(null, {}, buildSpecPerson('y', editProject)))).toEqual({
        code: 'confirmation-required',
        message:
          `The project changed while the command ran: ${change}. What the question named may differ now, so the command wrote neither rattlebell.json nor rattlebell.lock.`,
        fix: 'Run `bell install` again and answer its question anew.',
      });
      expect(specWorld.writes).toEqual([]);
    });
  });
});

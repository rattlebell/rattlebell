import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';
import type { RequestListener } from 'node:http';

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { describe, expect, it } from 'vitest';

import { startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { createRegistryClient } from '@rattlebell/contract/client';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildSpecAcceptedCheck } from '@rattlebell/contract/package-document.fixtures';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import type { BisectResult } from '../resolve/bisect/bisect-result.ts';
import type { SpecBellEnd } from '../testing/bell-process.ts';
import type { SpecRelease } from '../testing/published-programs.ts';

import { findNewestProvingToolchainPin, lockListedToolchain } from '../resolve/toolchain-lock.ts';
import { runSpecBellProcess } from '../testing/bell-process.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { createSpecCommit, createSpecRepository } from '../testing/git-repository.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { answerSpecReleases } from '../testing/published-programs.ts';

// Finds a broken update with the real compiler. Its packages come from a registry on this machine, so it publishes
// nothing, and the toolchain from the public one. It takes 3.3 GB of toolchain, so it runs only where
// RATTLEBELL_END_TO_END=1 is set; CONTRIBUTING.md says how.
const isEndToEndRun = process.env['RATTLEBELL_END_TO_END'] === '1';

// It makes up to nine proofs, and may download the toolchain first.
const BISECT_TIMEOUT_MS = 20 * 60 * 1000;

const PROOFS_FILE_TEXT = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;

const buildCrateFiles = (sourceText: string): Record<string, string> =>
{
  return { 'src/lib.rt': sourceText, 'proofs/Lib.antt': PROOFS_FILE_TEXT };
};

const buildGreetingSource = (ensuredText: string): string =>
{
  return `pub fn greeting_volume() -> u8
    ensures { ${ensuredText} }
{
    1
}
`;
};

const exactGreeting = buildGreetingSource('result ≡ 1');
// The same body, which no caller can tell from another volume below 3.
const looseGreeting = buildGreetingSource('result < 3');

const echoesSource = `pub fn echo_volume(volume: u8) -> u8
    ensures { result ≡ volume }
{
    volume
}
`;

const bellsSource = `pub fn stroke_count() -> u8
    ensures { result ≡ 3 }
{
    3
}
`;

const townCrierSource = `use bells::stroke_count;
use echoes::echo_volume;
use greeting::greeting_volume;

pub fn morning_volume() -> u8
    ensures { result ≡ 2 }
{
    echo_volume(greeting_volume()) + 1
}

pub fn morning_strokes() -> u8
    ensures { result ≡ 3 }
{
    stroke_count()
}
`;

// By the name of each package, the source of each version.
type SpecSources = Record<string, Record<string, string>>;

const firstSources: SpecSources = {
  bells: { '1.0.0': bellsSource },
  echoes: { '1.0.0': echoesSource },
  greeting: { '1.0.0': exactGreeting },
};

const updatedSources: SpecSources = {
  bells: { '1.0.0': bellsSource, '1.0.1': bellsSource },
  echoes: { '1.0.0': echoesSource, '1.1.0': echoesSource },
  greeting: { '1.0.0': exactGreeting, '1.1.0': exactGreeting, '1.2.0': looseGreeting, '1.3.0': looseGreeting },
};

const answerSources = (sources: SpecSources, platform: SpecPlatform): Record<string, RequestListener> =>
{
  const answers = Object.entries(sources).map(([name, sourcesByVersion]) =>
  {
    const releases = Object.entries(sourcesByVersion).map(([version, source]): SpecRelease =>
    {
      return { version: version, files: buildCrateFiles(source), platform: platform };
    });

    return answerSpecReleases(name, releases);
  });

  return Object.assign({}, ...answers) as Record<string, RequestListener>;
};

const forwardToPublicRegistry: RequestListener = (request, response) =>
{
  const forward = async (): Promise<void> =>
  {
    const answer = await fetch(new URL(request.url ?? '/', PRODUCTION_ORIGIN));

    response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain' });
    await pipeline(answer.body ?? Readable.from([]), response);
  };

  // bell meets the cut connection and names it.
  forward().catch(() => response.destroy());
};

type SpecTownCrier = {
  folderPath: string;
  publish: (sources: SpecSources) => void;
  runBell: (argv: string[]) => Promise<SpecBellEnd>;
};

const setUpTownCrier = async (): Promise<SpecTownCrier> =>
{
  const publicRegistry = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const { toolchains } = getSpecValue(await publicRegistry.toolchains.getToolchainList({}));
  const pin = findNewestProvingToolchainPin(toolchains);

  if (pin === null)
  {
    throw new Error('The public registry lists no toolchain that proves.');
  }

  const { compiler } = getSpecValue(lockListedToolchain(toolchains, pin));
  const platform = [buildSpecAcceptedCheck([{}], compiler)];
  const answers = answerSources(firstSources, platform);
  const registry = await startSpecRegistry(answers, forwardToPublicRegistry);
  const folderPath = await createSpecRepository();
  const manifest = buildSpecCrateManifest({
    name: 'town_crier',
    root: 'src/lib.rt',
    dependencies: { bells: '^1.0.0', echoes: '^1.0.0', greeting: '^1.0.0' },
    rattle: pin,
  });

  await createSpecCommit(folderPath, {
    '.gitignore': '.rattlebell/\n',
    [MANIFEST_FILE_NAME]: JSON.stringify(manifest),
    ...buildCrateFiles(townCrierSource),
  });

  return {
    folderPath: folderPath,
    publish: (sources) =>
    {
      Object.assign(answers, answerSources(sources, platform));
    },
    runBell: (argv) =>
    {
      return runSpecBellProcess({
        folderPath: folderPath,
        argv: argv,
        registryUrl: registry.url,
        homeFolderPath: null,
      });
    },
  };
};

describe.runIf(isEndToEndRun)('bell bisect with the real toolchain', () =>
{
  it('finds the version that weakened a contract, and the way back', { timeout: BISECT_TIMEOUT_MS }, async () =>
  {
    const project = await setUpTownCrier();

    expect(await project.runBell(['install'])).toMatchObject({ exitStatus: 0 });
    await createSpecCommit(project.folderPath, {});
    project.publish(updatedSources);
    expect(await project.runBell(['update'])).toMatchObject({ exitStatus: 0 });
    await createSpecCommit(project.folderPath, {});
    expect(await project.runBell(['check'])).toMatchObject({ exitStatus: 2 });

    const contentsBefore = await loadSpecFolderContents(project.folderPath);
    const bisected = await project.runBell(['bisect', '--good', 'HEAD~1']);

    expect(bisected).toMatchObject({
      exitStatus: 2,
      outcome: {
        ok: true,
        result: {
          laterStarts: [],
          outcome: {
            kind: 'found',
            culprits: [{
              packages: [{
                name: 'greeting',
                lastGoodVersion: '1.1.0',
                firstBadVersion: '1.2.0',
                comparison: { kind: 'compared', changes: [{ tier: 'unknown', path: 'greeting::greeting_volume' }] },
              }],
              unproved: expect.arrayContaining([
                expect.objectContaining({
                  name: 'town_crier',
                  answer: expect.objectContaining({ state: 'refused' }) as unknown,
                }),
              ]) as unknown,
              leftOut: [],
            }],
            openPartners: [],
            restore: { kind: 'command', addsDependencies: [], movesAlong: [] },
          },
        },
      },
    });
    expect(await loadSpecFolderContents(project.folderPath)).toEqual(contentsBefore);

    // The match above holds both kinds.
    const { outcome } = (bisected.outcome as { result: BisectResult; }).result;
    const commandText = outcome.kind === 'found' && outcome.restore.kind === 'command' ? outcome.restore.command : '';

    expect(await project.runBell(commandText.split(' ').slice(1))).toMatchObject({ exitStatus: 0 });
    expect(await project.runBell(['check'])).toMatchObject({ exitStatus: 0 });
  });
});

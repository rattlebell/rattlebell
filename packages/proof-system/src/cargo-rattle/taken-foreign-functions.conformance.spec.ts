import type { AssumedFunctions } from '@rattlebell/contract/checks';
import type { InternalCrateName } from '@rattlebell/contract/names';

import type { SampleProof } from '../built-crates.fixtures.ts';
import type { BuiltCrate, InstalledProofToolchain } from '../proof-system.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { internalCrateNameSchema } from '@rattlebell/contract/names';
import { beforeAll, describe, expect, it } from 'vitest';

import { collectBuiltCrate, proveSamplePackages } from '../built-crates.fixtures.ts';
import { loadReleaseToolchain, releaseFolderPath } from '../release.fixtures.ts';
import {
  addFiles,
  appName,
  appPackage,
  buildGreetingPackage,
  buildShoutPackageWith,
  greetingName,
  greetingWithForeignFunctionsPackage,
  greetingWithMacroForeignFunctionPackage,
  shoutName,
  shoutWithForeignFunctionPackage,
} from './sample-packages.fixtures.ts';

const SAMPLE_PROOFS_TIMEOUT_MS = 15 * 60 * 1000;

const listFunctionNames = (stem: string, count: number): string[] =>
{
  return Array.from({ length: count }, (_, index) => `${stem}_${index.toString().padStart(2, '0')}`);
};

const buildForeignBlock = (functionNames: string[]): string =>
{
  return `unsafe extern "C" {
${functionNames.map((name) => `    pub fn ${name}() -> i32;`).join('\n')}
}
`;
};

const buildGreetingPackageWith = (addedText: string): SamplePackage =>
{
  return buildGreetingPackage(`pub fn greeting_volume() -> u8
    ensures { result ≡ 1 }
{
    1
}

${addedText}`);
};

const greetingFunctionNames = listFunctionNames('read', 30);
// The compiler leaves these out, and the scan of the sources that the tool makes beside it does not.
const greetingWindowsFunctionNames = listFunctionNames('windows', 30);
const shoutFunctionNames = listFunctionNames('write', 10);

const listPaths = (modulePath: string, functionNames: string[]): string[] =>
{
  return functionNames.map((functionName) => `${modulePath}::${functionName}`);
};

const greetingPaths = listPaths(greetingName, greetingFunctionNames);
const greetingWindowsPaths = listPaths(`${greetingName}::platform`, greetingWindowsFunctionNames);

const LONG_FUNCTION_NAME = 'read_'.repeat(60);
const cutLongPath = `${greetingName}::${LONG_FUNCTION_NAME}`.slice(0, 256);

type AssumingCase = {
  title: string;
  greetingPackage: SamplePackage;
  // The crates of it that a package above it reaches.
  internalCrateNames: InternalCrateName[];
  // What the proof of acme__greeting alone names.
  greetingAssumed: AssumedFunctions;
  // What a proof of a package above it names of it.
  greetingAssumedBelow: AssumedFunctions;
  shoutPackage: SamplePackage;
  // What a proof names of acme__shout, and of acme__app above it.
  shoutAssumed: AssumedFunctions;
};

const assumingCases: AssumingCase[] = [
  {
    title: 'functions of another language in two packages, an internal crate, and crates no package above reaches',
    greetingPackage: greetingWithForeignFunctionsPackage,
    internalCrateNames: [internalCrateNameSchema.parse('acme__greeting___tone')],
    greetingAssumed: {
      functionNames: [
        'acme__greeting___tone::getuid',
        'acme__greeting::getppid',
        'acme__greeting___spare::geteuid',
        'serve::getgid',
      ],
      isComplete: true,
    },
    greetingAssumedBelow: {
      functionNames: ['acme__greeting___tone::getuid', 'acme__greeting::getppid'],
      isComplete: true,
    },
    shoutPackage: shoutWithForeignFunctionPackage,
    shoutAssumed: {
      functionNames: ['acme__greeting___tone::getuid', 'acme__greeting::getppid', 'acme__shout::getpid'],
      isComplete: true,
    },
  },
  {
    title: 'a function that a macro writes, so no list of it is whole',
    greetingPackage: greetingWithMacroForeignFunctionPackage,
    internalCrateNames: [],
    greetingAssumed: { functionNames: ['acme__greeting::getppid'], isComplete: false },
    greetingAssumedBelow: { functionNames: ['acme__greeting::getppid'], isComplete: false },
    shoutPackage: shoutWithForeignFunctionPackage,
    shoutAssumed: { functionNames: ['acme__greeting::getppid', 'acme__shout::getpid'], isComplete: false },
  },
  {
    title: 'more functions than an answer holds, those the compiler lists of every package before those of a scan',
    greetingPackage: addFiles(
      buildGreetingPackageWith(`mod platform;

${buildForeignBlock(greetingFunctionNames)}`),
      // Outside a .rs file the compiler takes no condition but cfg(test).
      { 'src/platform.rs': `#[cfg(windows)]\n${buildForeignBlock(greetingWindowsFunctionNames)}` },
    ),
    internalCrateNames: [],
    greetingAssumed: {
      functionNames: [...greetingPaths, ...greetingWindowsPaths.slice(0, 20)],
      isComplete: false,
    },
    greetingAssumedBelow: {
      functionNames: [...greetingPaths, ...greetingWindowsPaths.slice(0, 20)],
      isComplete: false,
    },
    shoutPackage: buildShoutPackageWith(buildForeignBlock(shoutFunctionNames)),
    shoutAssumed: {
      functionNames: [
        ...greetingPaths,
        ...listPaths(shoutName, shoutFunctionNames),
        ...greetingWindowsPaths.slice(0, 10),
      ],
      isComplete: false,
    },
  },
  {
    title: 'a function whose path is longer than an answer holds, once and in a whole list',
    greetingPackage: buildGreetingPackageWith(buildForeignBlock([LONG_FUNCTION_NAME])),
    internalCrateNames: [],
    greetingAssumed: { functionNames: [cutLongPath], isComplete: true },
    greetingAssumedBelow: { functionNames: [cutLongPath], isComplete: true },
    shoutPackage: shoutWithForeignFunctionPackage,
    shoutAssumed: { functionNames: [cutLongPath, 'acme__shout::getpid'], isComplete: true },
  },
];

const listAssumed = (proof: SampleProof): Record<string, AssumedFunctions | null> =>
{
  return Object.fromEntries(proof.outcome.crates.map(({ name, answer }) =>
  {
    return [name, answer.state === 'accepted' ? answer.cause.assumed : null];
  }));
};

const listProgramIntegrities = (proof: SampleProof): Record<string, string> =>
{
  return Object.fromEntries(proof.outcome.programs.map((program) => [program.name, program.integrity]));
};

describe.runIf(releaseFolderPath !== undefined)('proveProject with a release, over the crates of accepted proofs', () =>
{
  let toolchain: InstalledProofToolchain;

  beforeAll(async () =>
  {
    ({ toolchain } = await loadReleaseToolchain());
  });

  const prove = async (packages: SamplePackage[], builtCrates: BuiltCrate[] = []): Promise<SampleProof> =>
  {
    return proveSamplePackages({
      folderPath: await createTemporaryFolder(),
      packages: packages,
      toolchain: toolchain,
      builtCrates: builtCrates,
    });
  };

  for (const assumingCase of assumingCases)
  {
    it(`names ${assumingCase.title}, at two levels and in the order of the full proofs`, {
      timeout: SAMPLE_PROOFS_TIMEOUT_MS,
    }, async () =>
    {
      const greetingProof = await prove([assumingCase.greetingPackage]);

      expect(listAssumed(greetingProof)).toEqual({ [greetingName]: assumingCase.greetingAssumed });

      const greetingCrates = [
        ...await Promise.all(assumingCase.internalCrateNames.map((internalCrateName) =>
        {
          return collectBuiltCrate({
            manifest: assumingCase.greetingPackage.manifest,
            internalCrateName: internalCrateName,
            proofs: [greetingProof],
          });
        })),
        await collectBuiltCrate({ manifest: assumingCase.greetingPackage.manifest, proofs: [greetingProof] }),
      ];
      const shoutPackages = [assumingCase.greetingPackage, assumingCase.shoutPackage];
      const fullShoutProof = await prove(shoutPackages);
      const shoutProof = await prove(shoutPackages, greetingCrates);

      expect(listAssumed(fullShoutProof)).toEqual({
        [greetingName]: assumingCase.greetingAssumedBelow,
        [shoutName]: assumingCase.shoutAssumed,
      });
      expect(listAssumed(shoutProof)).toEqual(listAssumed(fullShoutProof));

      const shoutCrate = await collectBuiltCrate({
        manifest: assumingCase.shoutPackage.manifest,
        proofs: [shoutProof],
      });
      const appPackages = [...shoutPackages, appPackage];
      const fullAppProof = await prove(appPackages);
      const appProof = await prove(appPackages, [...greetingCrates, shoutCrate]);

      expect(listAssumed(fullAppProof)).toEqual({
        [greetingName]: assumingCase.greetingAssumedBelow,
        [shoutName]: assumingCase.shoutAssumed,
        [appName]: assumingCase.shoutAssumed,
      });
      expect(listAssumed(appProof)).toEqual(listAssumed(fullAppProof));
      expect(Object.keys(listProgramIntegrities(appProof))).toEqual(['app']);
      expect(listProgramIntegrities(appProof)).toEqual(listProgramIntegrities(fullAppProof));
    });
  }
});

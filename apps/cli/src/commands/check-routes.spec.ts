import { describe, expect, it } from 'vitest';

import type { CheckCommandResult } from '@rattlebell/contract/command-json';

import type { LocalCheckPackage, LocalCheckUndecidedCause } from '../resolve/direct/outcome.ts';
import type { LocalCheckResult } from '../toolchain/direct/direct-check.ts';

import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkCommandResultSchema } from '@rattlebell/contract/command-json';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';

// Checks the same crates through Bazel and through the direct route, with the real compiler. It needs a folder of bell
// that holds the toolchain and the proof kit below, and the Bazel of that proof kit on the PATH, so it runs only where
// this variable names such a folder; the image of the checker has the Bazel.
const homeFolderPath = process.env['RATTLEBELL_SPEC_CHECK_HOME'];

const RATTLE = '3237c1496bb7566637d2bacf51c67d8c984d4e56';
const CLI_PATH = fileURLToPath(new URL('../main.ts', import.meta.url));
const ROUTES_TIMEOUT_MS = 900_000;

type CheckedPackage = CheckCommandResult['packages'][number];

type SpecCrate = {
  // What Bazel says of the crate, so a case that stops to test what it names fails.
  expected: 'accepted' | 'refused' | 'undecided';
  // Set for a crate the direct route leaves to Bazel.
  isLeftToBazel?: true;
  dependencyNames?: string[];
  files: Record<string, string>;
};

const defaultProof = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;

const oneFunction = (contract: string, body: string): string =>
{
  return `pub fn volume() -> u8\n    ${contract}\n{\n    ${body}\n}\n`;
};

// Answers the one goal of `volume` by its name.
const buildHandProof = (crateName: string, answer: string): string =>
{
  return `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
from Rattle.${crateName}.crate.needs use volume-returns-goal

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic

pub volume-returns {𝓁} : volume-returns-goal {𝓁}
${answer}
`;
};

const libraryCrates: Record<string, SpecCrate> = {
  sound: {
    expected: 'accepted',
    files: { 'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'), 'proofs/Lib.antt': defaultProof },
  },
  sound_above: {
    expected: 'accepted',
    dependencyNames: ['sound'],
    files: {
      'src/lib.rt': `use sound::volume;\n\n${
        oneFunction('ensures { result ≡ 10 }', 'volume() * 10').replace('fn volume', 'fn loud')
      }`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  sound_modules: {
    expected: 'accepted',
    files: {
      'src/lib.rt': `mod inner;\n\n${oneFunction('ensures { result ≡ specs.one }', 'inner::one()')}`,
      'src/inner.rt': oneFunction('ensures { result ≡ specs.one }', '1').replace('fn volume', 'fn one'),
      'specs/Lib.antt': 'from Prim.Native.Nat use ℕ\n\nabbrev pub one : ℕ\none = 1\n',
      'proofs/Lib.antt': defaultProof,
    },
  },
  sound_test: {
    expected: 'accepted',
    files: {
      'src/lib.rt': `pub fn below(value: u8) -> u8
    requires { value < 5 }
{
    value
}

#[test]
fn takes_four() {
    let _value = below(4);
}
`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  broken_result: {
    expected: 'refused',
    files: { 'src/lib.rt': oneFunction('ensures { result ≡ 2 }', '1'), 'proofs/Lib.antt': defaultProof },
  },
  broken_below: {
    expected: 'refused',
    dependencyNames: ['broken_result'],
    files: {
      'src/lib.rt': `use broken_result::volume;\n\n${
        oneFunction('ensures { result ≡ 2 }', 'volume()').replace('fn volume', 'fn loud')
      }`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  // The result of the crate below holds, but its contract does not say it.
  broken_reliance: {
    expected: 'refused',
    dependencyNames: ['silent'],
    files: {
      'src/lib.rt': `use silent::volume;\n\n${
        oneFunction('ensures { result ≡ 1 }', 'volume()').replace('fn volume', 'fn loud')
      }`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  silent: {
    expected: 'accepted',
    files: { 'src/lib.rt': 'pub fn volume() -> u8 {\n    1\n}\n', 'proofs/Lib.antt': defaultProof },
  },
  // Only the #[test] function breaks the contract, so only the theorem of NAME.tests sees it.
  broken_test: {
    expected: 'refused',
    files: {
      'src/lib.rt': `pub fn below(value: u8) -> u8
    requires { value < 5 }
{
    value
}

#[test]
fn takes_five() {
    let _value = below(5);
}
`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  broken_overflow: {
    expected: 'refused',
    files: { 'src/lib.rt': 'pub fn next(value: u8) -> u8 {\n    value + 1\n}\n', 'proofs/Lib.antt': defaultProof },
  },
  // The theorem promises no end, so Bazel accepts this one.
  endless_loop: {
    expected: 'accepted',
    files: {
      'src/lib.rt': 'pub fn wait(value: u8) -> u8 {\n    while value == value {}\n    value\n}\n',
      'proofs/Lib.antt': defaultProof,
    },
  },
  broken_index: {
    expected: 'refused',
    files: { 'src/lib.rt': 'pub fn pick(items: &[u8]) -> u8 {\n    items[3]\n}\n', 'proofs/Lib.antt': defaultProof },
  },
  // Both functions break a contract, one of them only in the theorem of NAME.tests.
  broken_twice: {
    expected: 'refused',
    files: {
      'src/lib.rt': `${oneFunction('ensures { result ≡ 2 }', '1')}
fn below(value: u8) -> u8
    requires { value < 5 }
{
    value
}

#[test]
fn takes_five() {
    let _value = below(5);
}
`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  sound_by_hand: {
    expected: 'accepted',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'proofs/Lib.antt': buildHandProof('sound_by_hand', 'volume-returns known = grind_qf'),
    },
  },
  hole_in_proofs: {
    expected: 'undecided',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'proofs/Lib.antt': buildHandProof('hole_in_proofs', 'volume-returns known = ?'),
    },
  },
  // The axiom states the false goal itself, so only the rule against axioms refuses the crate.
  axiom_in_proofs: {
    expected: 'undecided',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 2 }', '1'),
      'proofs/Lib.antt': buildHandProof('axiom_in_proofs', '').replace(
        'pub volume-returns',
        'axiom pub volume-returns',
      ),
    },
  },
  axiom_in_specs: {
    expected: 'undecided',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'specs/Lib.antt': 'from Prim.Native.Nat use ℕ, ◌≤◌\n\naxiom pub wrong : 2 ≤ 1\n',
      'proofs/Lib.antt': defaultProof,
    },
  },
  import_of_nothing: {
    expected: 'undecided',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'proofs/Lib.antt': `${defaultProof}\nuse Nowhere.Atall\n`,
    },
  },
  // The proof kit holds this library, but only the verdict of a program may read it.
  import_of_the_host: {
    expected: 'undecided',
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'proofs/Lib.antt': `${defaultProof}\nuse RattleLinuxHost\n`,
    },
  },
  no_proofs: {
    expected: 'refused',
    files: { 'src/lib.rt': oneFunction('ensures { result ≡ 2 }', '1') },
  },
  does_not_compile: {
    expected: 'undecided',
    files: { 'src/lib.rt': oneFunction('ensures { result ≡ 1 }', 'true'), 'proofs/Lib.antt': defaultProof },
  },
  // The crate stands two below, and this one does not depend on it.
  undeclared_dependency: {
    expected: 'undecided',
    dependencyNames: ['sound_above'],
    files: {
      'src/lib.rt': `use sound::volume;\n\n${
        oneFunction('ensures { result ≡ 1 }', 'volume()').replace('fn volume', 'fn loud')
      }`,
      'proofs/Lib.antt': defaultProof,
    },
  },
  // bell copies no such file into the workspace of either route.
  reads_other_file: {
    expected: 'undecided',
    files: {
      'src/lib.rt': 'pub fn text() -> &\'static str {\n    include_str!("../NOTES.md")\n}\n',
      'NOTES.md': 'Notes.\n',
      'proofs/Lib.antt': defaultProof,
    },
  },
  odd_name: {
    expected: 'accepted',
    isLeftToBazel: true,
    files: {
      'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'),
      'src/un used.rt': '',
      'proofs/Lib.antt': defaultProof,
    },
  },
};

const programCrates: Record<string, SpecCrate> = {
  above_a_program: {
    expected: 'undecided',
    isLeftToBazel: true,
    dependencyNames: ['small_program'],
    files: { 'src/lib.rt': oneFunction('ensures { result ≡ 1 }', '1'), 'proofs/Lib.antt': defaultProof },
  },
  small_program: { expected: 'accepted', files: { 'src/main.rt': 'fn main() -> u8 {\n    1\n}\n' } },
  sound_program: {
    expected: 'accepted',
    dependencyNames: ['sound'],
    files: {
      'src/main.rt': 'use sound::volume;\n\nfn main() -> u8 {\n    volume()\n}\n',
    },
  },
  broken_program: {
    expected: 'refused',
    dependencyNames: ['silent'],
    files: {
      'src/main.rt': 'use silent::volume;\n\nfn main() -> u8 {\n    volume() * 10\n}\n',
      'proofs/Lib.antt': defaultProof,
    },
  },
  broken_program_test: {
    expected: 'refused',
    files: {
      'src/main.rt': `fn below(value: u8) -> u8
    requires { value < 5 }
{
    value
}

fn main() -> u8 {
    below(4)
}

#[test]
fn takes_five() {
    let _value = below(5);
}
`,
      'proofs/Lib.antt': defaultProof,
    },
  },
};

const writeCrate = async (projectsFolderPath: string, name: string, crate: SpecCrate): Promise<void> =>
{
  const manifest = {
    name: name,
    version: '1.0.0',
    description: 'A case of the spec.',
    license: 'Apache-2.0',
    rattle: RATTLE,
    ...('src/main.rt' in crate.files ? { root: 'src/main.rt' } : {}),
    dependencies: Object.fromEntries((crate.dependencyNames ?? []).map((dependencyName) =>
    {
      return [dependencyName, { path: `../${dependencyName}` }];
    })),
  };
  const files = { ...crate.files, 'rattlebell.json': JSON.stringify(manifest) };

  for (const [path, text] of Object.entries(files))
  {
    const filePath = join(projectsFolderPath, name, path);

    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, text);
  }
};

type BellRun = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const runBell = (folderPath: string, words: string[]): Promise<BellRun> =>
{
  return new Promise((resolve) =>
  {
    execFile(
      process.execPath,
      [CLI_PATH, ...words],
      {
        cwd: folderPath,
        env: { ...process.env, RATTLEBELL_HOME: homeFolderPath },
        maxBuffer: 256 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
      {
        // A signal and a start that failed have no exit code; neither may look like a success.
        const failureCode = typeof error?.code === 'number' ? error.code : -1;

        resolve({ exitCode: error === null ? 0 : failureCode, stdout: stdout, stderr: stderr });
      },
    );
  });
};

// A source with an error fails every compiling step, which run side by side, and Bazel names the one that ended first.
const compilingMnemonics = ['RattleInterface', 'RattleBodies', 'RattleObject'];

const toComparable = (result: CheckedPackage | LocalCheckPackage): unknown =>
{
  switch (result.state)
  {
    case 'accepted':
    case 'passed-locally':
      return { name: result.name, state: 'proved' };
    case 'refused':
    case 'refused-locally':
      return { name: result.name, state: 'refused', refusal: result.refusal };
    case 'undecided':
    {
      // The schema leaves the cause unread; both routes write the same kinds of it.
      const cause = result.cause as LocalCheckUndecidedCause;

      return {
        name: result.name,
        state: 'undecided',
        cause: cause.kind === 'step-failed' && compilingMnemonics.includes(cause.mnemonic)
          ? { ...cause, mnemonic: 'compiling' }
          : cause,
      };
    }
  }
};

const checkBothRoutes = async (projectsFolderPath: string, name: string): Promise<void> =>
{
  const folderPath = join(projectsFolderPath, name);
  // The second one locks the toolchain, which the store holds already.
  for (const words of [['install'], ['toolchain', 'install']])
  {
    const run = await runBell(folderPath, words);

    expect(run.exitCode, run.stderr).toBe(0);
  }

  const bazelRun = await runBell(folderPath, ['check', '--json']);
  const directRun = await runBell(folderPath, ['check', '--experimental-direct', '--json']);

  // Any other code is an error of bell, which says nothing about a package.
  expect([0, 2, 3], bazelRun.stdout).toContain(bazelRun.exitCode);
  expect([0, 2, 3], directRun.stdout).toContain(directRun.exitCode);

  // The command prints its result under this key with --json; the schema holds for the result of Bazel only.
  const readResult = (run: BellRun): unknown => (JSON.parse(run.stdout) as { result: unknown; }).result;
  const checked = checkCommandResultSchema.parse(readResult(bazelRun)).packages;
  const localResult = readResult(directRun) as LocalCheckResult;
  const local = localResult.localCheck.packages;
  const crates = { ...libraryCrates, ...programCrates };

  expect(checkCommandResultSchema.safeParse(localResult).success).toBe(false);
  expect(local.map((result) => result.name)).toEqual(checked.map((result) => result.name));

  // The rule the direct route stands on, for every crate: it passes nothing that Bazel does not accept.
  const acceptedNames = checked.filter((result) => result.state === 'accepted').map((result) => result.name);
  const passedNames = local.filter((result) => result.state === 'passed-locally').map((result) => result.name);

  expect(acceptedNames).toEqual(expect.arrayContaining(passedNames));

  for (const [index, result] of checked.entries())
  {
    const crate = crates[result.name];
    const localPackage = local[index];

    if (crate === undefined || localPackage === undefined)
    {
      continue;
    }

    expect.soft({ name: result.name, state: result.state }).toEqual({ name: result.name, state: crate.expected });

    if (crate.isLeftToBazel === true)
    {
      expect.soft(localPackage).toMatchObject({ state: 'undecided', cause: { kind: 'not-comparable' } });
    }
    else
    {
      expect.soft(toComparable(localPackage)).toEqual(toComparable(result));
    }
  }

  expect(directRun.exitCode).toBe(bazelRun.exitCode);
};

describe.skipIf(homeFolderPath === undefined)('both routes of bell check', () =>
{
  it('judges every library alike, and refuses at the same goal', { timeout: ROUTES_TIMEOUT_MS }, async () =>
  {
    const projectsFolderPath = await createTemporaryFolder();

    for (const [name, crate] of Object.entries(libraryCrates))
    {
      await writeCrate(projectsFolderPath, name, crate);
    }

    // One project above all of them, so one run of Bazel judges every case.
    await writeCrate(projectsFolderPath, 'all_cases', {
      expected: 'refused',
      dependencyNames: Object.keys(libraryCrates),
      files: { 'src/lib.rt': '' },
    });
    await checkBothRoutes(projectsFolderPath, 'all_cases');
  });

  it.each(Object.keys(programCrates))('judges the program %s alike', { timeout: ROUTES_TIMEOUT_MS }, async (name) =>
  {
    const projectsFolderPath = await createTemporaryFolder();

    for (const [crateName, crate] of Object.entries({ ...libraryCrates, ...programCrates }))
    {
      await writeCrate(projectsFolderPath, crateName, crate);
    }

    await checkBothRoutes(projectsFolderPath, name);
  });
});

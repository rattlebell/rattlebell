import { describe, expect, it } from 'vitest';

import { findFunctionCounts, isRoutineLine, readFunctionCounts } from './printed-lines.ts';

const COUNTS_LINE =
  'note: of 3751 functions: 0 proved by `cargo rattle prove`, 1606 with a contract that no proof covers, 2143 with no contract, 2 foreign';

describe('readFunctionCounts', () =>
{
  it('reads the counts of several functions', () =>
  {
    expect(readFunctionCounts(COUNTS_LINE)).toEqual({
      total: 3751,
      proved: 0,
      contractWithoutProof: 1606,
      withoutContract: 2143,
      foreign: 2,
    });
  });

  it('reads the same counts where the tool names itself as on a machine without cargo', () =>
  {
    expect(readFunctionCounts(COUNTS_LINE.replace('cargo rattle', 'cargo-rattle'))).toEqual(
      readFunctionCounts(COUNTS_LINE),
    );
  });

  it('reads the counts of a single function', () =>
  {
    expect(readFunctionCounts(
      'note: of 1 function: 1 proved by `cargo rattle prove`, 0 with a contract that no proof covers, 0 with no contract, 0 foreign',
    )).toEqual({ total: 1, proved: 1, contractWithoutProof: 0, withoutContract: 0, foreign: 0 });
  });

  it.each([
    { title: 'in other words', line: COUNTS_LINE.replace('with no contract', 'without a contract') },
    { title: 'with one more count', line: `${COUNTS_LINE}, 0 ignored` },
    { title: 'with counts that do not add up', line: COUNTS_LINE.replace('3751', '3752') },
  ])('answers null for a line $title, which then is no routine line', (testCase) =>
  {
    expect(readFunctionCounts(testCase.line)).toBeNull();
    expect(isRoutineLine(testCase.line)).toBe(false);
  });
});

describe('findFunctionCounts', () =>
{
  it('finds the counts among the lines of a build', () =>
  {
    expect(findFunctionCounts(['   Compiling app v1.0.0 (/w)', COUNTS_LINE, 'note: more'])?.total).toBe(3751);
  });

  it('answers null where no line holds them', () =>
  {
    expect(findFunctionCounts(['   Compiling app v1.0.0 (/w)'])).toBeNull();
  });
});

describe('isRoutineLine', () =>
{
  const routineLines = [
    '   Compiling acme__app v1.2.0 (/work/project)',
    '    Finished `dev` profile target(s) in 0.38s',
    '    Checking the proof kit of /release',
    '     Proving acme__shout v1.2.0 (acme__shout)',
    '     Proving the program `proof_root` as a whole',
    '      Reused what antt kept of 2 steps of an earlier run (for a verdict that others rely on, run `cargo rattle prove --no-cache`, which starts from nothing)',
    '      Reused what antt kept of 1 step of an earlier run (for a verdict that others rely on, run `cargo rattle prove --no-cache`, which starts from nothing)',
    '      Proved `acme__greeting`, `acme__shout`, `proof_root` (17 steps, 23.5s)',
    '        Made the proved program /work/target/prove/bin/proof_root',
    'note: nothing was proved, so the program comes with no guarantee.',
    'note: nothing was proved: this read the code and checked its types, not its contracts; `cargo rattle prove` proves them.',
    'note: nothing was proved: this read the code and checked its types, not its contracts; `cargo rattle prove` proves them, on Linux only.',
    'note: this code is specialized, so no theorem covers it',
    COUNTS_LINE,
    "note: assumed and not proved: no foreign function, and the compiler, the proof checker and the standard library's contracts (rattle/docs/THREAT_MODEL.md)",
    "note: assumed and not proved: no foreign function found in the source, and the compiler, the proof checker and the standard library's contracts (rattle/docs/THREAT_MODEL.md)",
    'note: `cargo rattle status` lists every function; `--json` gives the same for tools',
    "note: this is plain Rattle: a build with no proof checks each index, sum, division and shift as the program runs, as Rust's debug build does. To show that none of them can fail, run `cargo rattle prove`; to leave the checks out of a build, add `--unchecked`. Code of the standard library is never checked here.",
    'note: this proof is for no features (another feature set is another program).',
    "note: this rests on this compiler's own checker, which is not itself verified, and on the logic and the standard library's proofs, which are taken from the proof kit, which was checked when it was made. It says that the code meets its contracts (specs/), and nothing about whether they say enough: read them.",
    "note: this rests on this compiler's own checker, which is not itself verified, and on the logic and the standard library's proofs, which are taken from the proof kit, which was checked when it was made. It says that the code meets its contracts (`requires`, `ensures`, and specs/ if there is one), and nothing about whether they say enough: read them.",
    'note: proved up to assumptions: 1 foreign function (acme__shout::getpid) is taken on trust, as the contract that is stated for it says; `cargo rattle status` lists them',
    'note: `prove` ran no tests, and this package has 3 `#[test]` functions: a test that fails need not stop a proof. Run them with `cargo rattle test`.',
    'note: `prove` ran no tests, and this package has 1 `#[test]` function, and may have more that the source does not show (a macro may make them): a test that fails need not stop a proof. Run them with `cargo rattle test`.',
    '     Running unittests src/lib.rt (/work/target/debug/test/harness_lib_acme__shout)',
    '     Running tests/volume.rt',
    'note: tests ran, and nothing was proved. A test tries the inputs that it names; `cargo rattle prove` proves the contracts for all of them.',
    'error: test failed, to rerun pass `--lib`',
    'error: test failed, to rerun pass `--test Upper-Case.1`',
    'error: 2 targets failed:',
    '    `--lib`',
    '    `--bin acme__app`',
  ];

  it.each(routineLines)('counts "%s"', (line) =>
  {
    expect(isRoutineLine(line)).toBe(true);
  });

  it.each(routineLines.filter((line) => line.includes('cargo rattle')))(
    'counts it where the tool names itself as on a machine without cargo: "%s"',
    (line) =>
    {
      expect(isRoutineLine(line.replaceAll('cargo rattle', 'cargo-rattle'))).toBe(true);
    },
  );

  it.each([
    'warning: unused variable: `volume`',
    '  --> acme__app/src/main.rt:3:9',
    '   |',
    '3  |     let volume = 1;',
    '  Compiling is what this line of a warning quotes',
    '  Reused what antt kept of 2 steps of an earlier run',
    '      Reused a file whose contents changed',
    'warning: Reused what antt kept of 2 steps of an earlier run',
    'error: nothing named `missing` is in scope',
    'note: the lint is on by default',
    "note: O3 declined 6 of 27781 functions, which aren't optimized",
    "note: `acme__shout::finish` is left to the baseline generator (lowering: shared code doesn't cover this use of a generic type or of a witness)",
    'note: proved up to assumptions: 1 axiom is taken on trust; `cargo rattle status` lists them',
    'note: the doc tests were not run: they take no --list, --exact, --skip, --ignored or --json (`cargo rattle test --doc` runs them)',
    'error: test failed',
    '    `--lib` is what this line of a warning quotes',
    'note: a file in specs/, lemmas/ or proofs/ is no .antt file, so it is left out and nothing in it is checked: "proofs/notes.md"',
    '',
  ])('does not count "%s"', (line) =>
  {
    expect(isRoutineLine(line)).toBe(false);
  });
});

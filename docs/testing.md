# Testing

This page explains how `bell test` runs the tests of your project, what a test shows and what a proof shows, and how to read the line on the proof beside the count.

## What a test shows, and what a proof shows

**A test tries a function on the inputs it names.** When it passes, the function did the right thing for those inputs, and nobody knows about the others.

**A proof holds for every input.** When `bell check` accepts a package, each of its functions keeps its contract for all inputs the contract allows. It says nothing beyond the contract: a function without one, or with one that asks too little, can be proved and still not do what you want.

Take this function, whose two tests pass:

```text
pub fn larger_half(number: u8) -> u8
{
    (number + 1) / 2
}

#[cfg(test)]
mod tests {
    use super::larger_half;

    #[test]
    fn halves_an_even_number() {
        assert_eq!(larger_half(84), 42);
    }

    #[test]
    fn rounds_an_odd_number_up() {
        assert_eq!(larger_half(5), 3);
    }
}
```

For 255 it panics, since `number + 1` does not fit in a `u8`. No test tries that number. [bell prove](/docs/proving) finds it without one: the goal that the sum fits stays open.

So take both. A test runs in moments, needs no proof kit, and tells you early that the code does what you mean, on examples you can read. A proof takes longer, and then no input is left out.

## bell test

```sh
bell test [--release] [--jobs <workers>] [--shard <index/count>] [--lib | --doc | --no-doc | --bin <program> | --test <file>] [--include-ignored | --ignored] [--list | --fail-on-empty] [--fail-fast] [--junit <file> [--overwrite]] [--skip <filter>]... [--exact] [<name>]
```

Run it in a project after `bell install`. It needs the pinned toolchain, which it downloads when the store lacks it, and never its [proof kit](/docs/toolchains#proof-kits). It runs where [the compiler runs](/docs/building#where-the-compiler-runs), directly or in Docker.

The toolchain has to be 0.1.0-preview.4 or a newer one. For an older one, `bell test` ends with [toolchain-too-old](/docs/errors#toolchain-errors) before it downloads or runs anything.

When the project holds other packages than `rattlebell.lock` locks, `bell test` stops with `not-installed`; see [A current install](/docs/building#a-current-install).

Use `bell test --release` to compile the test functions and examples with the optimizations of a [release build](/docs/building#development-and-release). You can combine it with a selection or `--list`. The test programs stay in the store. A test run leaves the programs in `.rattlebell/release/` alone. In [VS Code Test Explorer](/docs/vscode#test-explorer), choose **Run with bell using release optimizations** to run your selection this way.

Use `bell test --jobs 1` to run tests one at a time, for example when they share a file or a port. A whole number from 1 to 256 limits compiler threads, test functions and documentation examples at each stage. The functions finish before the examples start. During `--list` the limit applies to compilation. Leave out `--jobs` to use the compiler's defaults.

## What runs

`bell test` builds the project and runs, in this order:

- the functions marked `#[test]` in `src/`, in the [internal crates](/docs/manifest#internal-crates), and in the [programs below `bins/`](/docs/manifest#programs);
- the functions marked `#[test]` in the files of `tests/`. Each file right in that folder is a program of its own, which sees only what your package exports, as a package that depends on it does. Unlike such a package, it can also use the internal crates, by names such as `acme__http___codec`. A folder with a `main.rt`, such as `tests/volume/main.rt`, counts as one file, `volume`. What several files share stands in a folder of its own, such as `tests/common/mod.rs`, which each of them names with `mod common;`;
- the examples in the docs of the library and of each internal crate, the code blocks of their `///` and `//!` comments.

By default the compiler runs all the selected targets even if a test fails. Use `bell test --fail-fast` to stop after the first failing target. A target is a library, an internal crate, a program or a file in `tests/`. The compiler builds the selected targets before running them and finishes the current target, so several tests can still fail.

A failure in a test function then skips the separate run of examples. If the functions pass, the examples run together as usual. Leave out `--list` and `--doc` with `--fail-fast`. The counts and JUnit report cover just the tests the compiler reported. Later targets have no entries.

The tests of a package you depend on never run. A test uses what the package itself depends on, in `dependencies` and the lists beside it; a list for the tests alone does not exist yet.

A proof takes the test functions in `src/` for code like any other. So a test there has to keep the `requires` of each function it calls: one that breaks it on purpose, to see the function panic, passes here and stays an open goal of `bell prove`.

A mistake in the sources ends the command with [build-failed](/docs/errors) and the place of each error, also one in a test. So does a link in `tests/`, at any depth, since `bell` reads no link and a test it left out in silence would look like one that passed. A link whose name starts with a dot, or that stands in a folder with such a name, is left out.

An internal crate has no `tests/` of its own. `bell test` refuses a folder such as `crates/codec/tests/` with `build-failed`, for the same reason: "no test run takes the folder crates/codec/tests, since the test files of a package stand in its own folder tests". Move the files into `tests/` of the package.

## Choose the tests

In VS Code, [Test Explorer](/docs/vscode#test-explorer) can list the tests and run your selection.

Use `bell test --list` to see the full names and targets before running a test. The compiler builds the selected test programs and lists the functions and examples without running them. A build error can still end the command.

```sh
bell test --list
bell test --list --lib rounds
bell test --list --ignored
bell test --list --doc
bell test --list --no-doc
```

The list includes ignored tests. Use `--ignored` to see just the ignored functions. A list with no matches exits with 0. Choose either `--list` or `--fail-on-empty`, which checks that a test ran.

```sh
bell test rounds
bell test --lib
bell test --doc
bell test --doc larger_half
bell test --bin serve
bell test --release --bin serve
bell test --test volume
bell test --skip network --skip slow
bell test --exact tests::rounds_an_odd_number_up
bell test --ignored
```

- **A name** keeps the tests whose name holds that text, wherever it stands in it: `rounds` runs `tests::rounds_an_odd_number_up`.
- **`--skip`** excludes test functions whose names contain the given text. Repeat it to exclude several groups. For example, `bell test --list --skip network --skip slow rounds` lists functions with `rounds` in their name unless it also contains `network` or `slow`. With `--exact`, both the name and each exclusion match full names.
- **`--exact`** requires the full name of a test function, including any module names. If several targets have a function with that name, give a target too. `--lib` takes the library and every internal crate, so two of these can still share a name.
- **`--lib`** keeps the tests of the library and of every internal crate, **`--bin`** those of one program, by the name [bell run](/docs/running#several-programs) knows it by, and **`--test`** those of one file of `tests/`, named without its ending. Each leaves the examples in the docs out.
- **`--doc`** runs only the examples in the docs of the library and of every internal crate. You can give it a name to narrow the selection, just as with `--lib`, `--bin`, or `--test`. Choose one of those four targets per call. The examples in the docs of a program never run.
- **`--no-doc`** leaves out examples and keeps test functions in every library, program and file in `tests/`. Use `bell test --no-doc` and `bell test --doc` in separate jobs to run each test once. Both also work with `--list`.
- **`--include-ignored`** also runs the tests marked `#[ignore]`, which are left out otherwise, such as one that takes an hour. An example in the docs marked `ignore` stays left out, so `--doc` takes no `--include-ignored`.
- **`--ignored`** runs only the test functions marked `#[ignore]`. Choose one of `--ignored` and `--include-ignored`.

In [VS Code Test Explorer](/docs/vscode#test-explorer), choose the **Run with bell including ignored tests** profile for the effect of `--include-ignored` on the selected tests.

`--skip`, `--exact` and `--ignored` leave out examples in the docs and cannot go with `--doc`. You can combine them. For example, `bell test --lib --ignored --exact tests::slow` runs only the ignored functions called `tests::slow` in the library and the internal crates.

Use the options of `bell test` before `--`. A call such as `bell test -- --nocapture` ends with `invalid-request`. What a failed test printed stands in the output without it.

A script named `test` in [`rattlebell.json`](/docs/manifest#scripts) runs as before with `bell run test`.

## Split the targets across jobs

Use `--shard` to spread a large project over several CI jobs. Each job runs the same command with its own number. To try the split before running the tests, add `--list`.

```sh
bell test --shard 1/2 --junit reports/first.xml
bell test --shard 2/2 --junit reports/second.xml
```

Bell assigns groups in turn, starting with job 1 and going back to 1 after the last job. First come the library and all internal crates together. Each program follows as its own group, in order of its name. Next comes each test file in name order. The examples in the docs form one last group when the selection includes them.

For a library with a program `serve` and a test file `volume`, job 1 gets the library and `volume`. Job 2 gets `serve` and the examples. A name filter can leave a group empty. It never moves the other groups to a different job. Jobs can share dependencies and can take different amounts of time.

Use the same revision, filters and total number of jobs on every machine. The first number starts at 1 and cannot exceed the second, which can be at most 256. Leave out `--lib`, `--doc`, `--bin` and `--test`, which each choose a single group. Use `--no-doc` to leave the last group of examples out.

Each job has its own [exit status](#exit-status), counts and report. A job with no targets runs nothing and succeeds unless you use `--fail-on-empty`. The limit in `--jobs` and the early stop in `--fail-fast` apply inside each job.

## Read the output

With a third test that tries 255, `bell test` prints for the function above:

```text
  ✗ tests::halves_the_largest_number in the library failed
    src/lib.rt:3:6: attempt to add with overflow

  ✗ 1 of 3 tests failed   0.5 s
    Nothing here is proved, as far as bell knows: bell prove tries it

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ passed      2    67 %
    ■ failed      1    33 %
    ■ left out    0     0 %
```

Each failed test stands first, with its place, its message, and below them what else it printed. The place is where it panicked, in your package or in one it depends on. An example in the docs that failed in another way stands at its own line. `bell test` cuts a long text and says how much it left out; `--verbose` shows all of it, and names the tests that were left out.

The status counts the tests. When none failed, its title says what that shows: `3 tests passed, on the inputs they try`. The line right below the title says what is proved of these sources:

- `Proved for all inputs: 3 of 3 packages, by a bell check of these sources`: an earlier proof accepted your package and those it depends on. `some of it on trust` stands behind it where that proof [takes something on trust](/docs/checking#the-four-answers).
- `… itself is not proved`: only packages your project depends on are.
- `Nothing here is proved, as far as bell knows`: no proof of these sources ran on this machine, or none accepted a package. [bell prove](/docs/proving) tries it.

`bell test` starts no proof for that line. `bell check` and `bell prove` remember their answers on this machine, together with a hash of all they read: the sources of every package, the settings, and the toolchain. The line counts a proof only where the tested sources have the same hash, so after an edit in `src/` it is gone until the next proof. Of several proofs of the same sources, the one that accepted the most packages stays, unless a later one refuses a package it accepted. A change in `tests/` alone keeps it, since no proof reads that folder.

By default, `bell test` ends with 0 when a project has no tests, a name matches nothing or every selected test was left out.

Use `--fail-on-empty` in a CI job that needs to run at least one test. For example, `bell test --lib --fail-on-empty rounds` ends with 2 if the library no longer has a matching test or every match is marked `#[ignore]`. Add `--include-ignored` to run those matches too.

On [GitHub Actions](/docs/ci#running-the-tests), the error annotation for a failed test gives its name, target and failure message. The log also shows what the test printed. With `--json`, both streams stay free of annotations.

In a package named `app`, and in one that depends on such a package, directly or through another, the examples in the docs are left out, and a line says so. The toolchain builds each example under that very name, so none of them compiles there. The other tests run.

## Save a JUnit report

```sh
bell test --junit reports/tests.xml
```

This writes one JUnit XML file after the tests finish, including when the exit status is 2. You still get the usual output. With `--json`, the result gives the absolute path in `junitFile`.

The path starts at the folder where you ran `bell`. Missing folders are created when the report is ready. Choose a fresh file for each run or add `--overwrite` to replace an earlier one. Otherwise, a file in the way ends the command with [test-report-exists](/docs/errors#test-report-errors). A build error leaves earlier reports untouched, so collect only the file from the current run. A listing takes no `--junit`.

The suite gives the total time in seconds. Each test keeps its full name. The class name identifies the package and target, so `tests::rounds` in the library and in `crates/codec` have different classes. A failed test includes the message, any location and what it printed. A test left out is marked as skipped.

Keep the command's exit status in the job. When `--fail-on-empty` gives the run its status, the suite explains why in `system-err` and the count of failed tests stays zero.

## Where a test runs

`bell` copies the sources and the folder `tests/` and runs each test in that copy. So a test finds a file such as `tests/data.txt` by that path, and no file from elsewhere in your project. Left out of the copy are a file right in `tests/` whose name starts with a dot, and a folder with such a name at any depth. What a test writes there is gone with the next run. A test has no stdin.

A test runs code of your project and of the packages it depends on. Directly on x86-64 Linux, it runs with the rights of your user; in Docker, it has no network and reaches nothing of your machine but its work folder. See [Building and proving a package](/docs/security#building-and-proving-a-package).

A test may run as long as it likes: `bell test` sets no limit, and Ctrl-C stops it. Only an example in the docs is stopped after 60 seconds.

`bell test` keeps its folder for the next run, beside [that of bell build](/docs/building#where-it-keeps-its-files), at `<RATTLEBELL_HOME>/store/.work/<sha256>/test/`. Only one `bell test` at a time works on a project: a second one ends with [project-busy](/docs/errors#work-folder-errors).

## Exit status

| Status | Outcome                                                           |
| ------ | ----------------------------------------------------------------- |
| `0`    | No test failed and any requirement to run a test was met.         |
| `1`    | The command ends with an error, such as a mistake in the sources. |
| `2`    | A test failed, or no test ran with `--fail-on-empty`.             |

## The JSON result

With `--list --json`, the result includes `listed` set to `true`, the project name, `projectFolder`, the selection and `durationMs`. Each entry in `tests` has just a `target` and a `name`. A listing has no outcomes, counts or proof.

A run with `--json` returns the following fields.

- `name` gives the project name and `projectFolder` gives the absolute path to the folder containing its manifest. Resolve a failure path here only when its `crateName` matches `name`.
- `nameFilter` gives the chosen name or `null`. `target` gives the single target or `null` for the whole project or a shard. Its `kind` is `library`, `documentation`, `program` or `test-file`. The last two also have a `name`.
- With [`--shard`](#split-the-targets-across-jobs), a run or listing includes `shard`. Its `index` and `count` are the two numbers in the option. `totalCount` counts target groups across all jobs and `targets` lists the groups assigned to this job, even those with no matching tests.
- `release` is `true` with `--release` and absent otherwise, for a run or a list.
- `failFast` is `true` when the run used `--fail-fast`, even if every test passed. Other runs omit the field.
- `jobs` gives the requested limit for a run or list. It is absent without `--jobs`.
- `skipFilters` lists the values of `--skip` in order. A run or listing without exclusions omits the field. Excluded tests are absent from the results, counts and JUnit report. A selected test marked `#[ignore]` can still count as `leftOut`.
- `exact` is `true` only with `--exact`, `ignoredOnly` only with `--ignored` and `skipExamples` only with `--no-doc`. Each field is absent otherwise.
- `durationMs`: how long the run took, in milliseconds;
- With `--junit`, `junitFile` gives the absolute path of the [JUnit report](#save-a-junit-report).
- `counts`: how many tests `passed`, `failed`, and were `leftOut`;
- `tests`: an entry for each test, with its `target`, its `name`, and its `outcome`, `passed`, `left-out`, or `failed`. A test of an internal crate has the target `{ "kind": "internal-crate", "name": "codec" }`, named by its folder, also where the call chose `library`. An example in the docs has the target kind `documentation`. One left out also holds a `reason`, `null` where its source marks it `#[ignore]`. A failed one holds its `failure`: the `crateName`, the `message`, the `place` or `null`, and in `printedText` what else it printed;
- `proof`: `null` where `bell` knows no proof of these sources, or none that accepted a package, else the command it was `provedBy` and its `packages`, each in the form of [bell check](/docs/checking#the-json-result).

`ok` is `true` also with exit status `2`. Only when `--fail-on-empty` causes that status does the result include `emptyRunFailed` with the value `true`. The count of failed tests stays zero in that case. See [JSON output](/docs/json-output).

# Commands

This page is the reference of every command of `bell` with its usage, its options, the global options, and what a terminal shows while a command runs.

Call `bell` as `bell <command> [options]`. `bell --help` lists the commands, and `bell help <command>` or `bell <command> --help` prints the usage and the options of one. A name of a package can be written as the crate name `scope__name` or as `@scope/name`; see [Package names](/docs/package-names).

## Output

While a command runs, `bell` tells what it does now, its notices, and the lines of the compiler that need a reader, and when it ends, its outcome. [JSON output](/docs/json-output#where-each-line-goes) says which of them goes to stdout and which to stderr, with `--json` and without it.

What `bell` prints has two forms with the same facts:

- **For a person**, on a terminal: blocks with a sign and a color for each state, `✓` for done, `▲` for what needs you, `✗` for broken, `?` for a question, and `◆` for a verdict. Below them, `Next` names the commands that clearly follow.
- **Plain**, everywhere else, such as in a pipe, in a file, in CI, or for an AI agent: short lines without a color, a sign, a bar, or `Next`. What needs you starts with `warning`.

Each stream takes its own form, so `bell info file_path | less` still shows you an error in the form for a person. `NO_COLOR` takes the colors and keeps the signs.

To use plain lines on a terminal, run `bell install --plain` or set [RATTLEBELL_PLAIN](/docs/environment-variables#rattlebell_plain) to `1`. Both output streams then use plain text and each activity gets its own line. You can still type an answer when stdin and stderr are terminals. In CI or with `--json`, `bell` skips questions as usual.

`--verbose` shows every line of the compiler and the name of every package a command else counts, below an open goal of [bell prove](/docs/proving#read-the-output) each known fact whole, and below an error its whole message and fix.

### What a command does now

On a terminal, what a command does now, such as `Downloading 3/12`, is one animated line, with the seconds the step has run. It stands on the last row while the command works and is gone when the command ends, so the notices, the lines of the compiler, and the outcome are all that stays. Each run picks one of four small animations at random.

Everywhere else it is a plain line each time it changes: when stderr is a pipe or a file, when the environment sets `CI` or `TERM=dumb`, and with `RATTLEBELL_ANIMATION=off`. With `--json` it is an event of the kind `activity`. See [Environment variables](/docs/environment-variables).

<!-- bell:commands -->

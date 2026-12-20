# Commands

This page is the reference of every command of `bell` with its usage, its options, the global options, and what a terminal shows while a command runs.

Call `bell` as `bell <command> [options]`. `bell --help` lists the commands, and `bell <command> --help` prints the usage and the options of one. A name of a package can be written as the crate name `scope__name` or as `@scope/name`; see [Package names](/docs/package-names).

## Output

While a command runs, `bell` tells what it does now, its notices, and the lines of the compiler, and when it ends, its outcome. [JSON output](/docs/json-output#where-each-line-goes) says which of them goes to stdout and which to stderr, with `--json` and without it.

On a terminal, what a command does now, such as `Downloading 3/12`, is one animated line. It stands on the last row while the command works and is gone when the command ends, so the notices, the lines of the compiler, and the outcome are all that stays. Each run picks one of four small animations at random.

Everywhere else it is a plain line each time it changes: when stderr is a pipe or a file, when the environment sets `CI` or `TERM=dumb`, and with `RATTLEBELL_ANIMATION=off`. With `--json` it is an event of the kind `activity`. `NO_COLOR` takes the colors of the animated line and keeps the line. See [Environment variables](/docs/environment-variables).

<!-- bell:commands -->

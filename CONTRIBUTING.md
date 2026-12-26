# Contributing

## Issues

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new) for a bug, a question, or an idea. For a bug, three things help most:

- the output of `bell --version`;
- the command you ran;
- the error as `bell` printed it: every error carries a `code`, a `message`, and a `fix`.

A vulnerability is no issue: [SECURITY.md](SECURITY.md) says how to report it in private.

## Pull requests

Anyone may open a pull request, from a fork into `main`. No check is required on it: the workflows of a pull request from outside run only once a maintainer approves them, so run `pnpm run check` before you open it.

Its title has the form `<type>(<scope>): <summary>`, such as `fix(cli): ...`, since [the changelog](apps/cli/RELEASING.md#the-changelog) is written from the titles.

## Reading and running the code

The repository is a pnpm workspace, and `.tool-versions` pins its Node.js and its pnpm.

```sh
pnpm install
pnpm run check
```

`pnpm run check` runs `format:check`, `lint`, `typecheck`, and `test`. To run the CLI from the source:

```sh
pnpm --filter rattlebell run build
node apps/cli/dist/bell.mjs --help
```

The specs of `packages/proof-system` replay recorded output of `cargo-rattle`. To run the same cases against the real tool, unpack the release `0.1.0-preview.3` for Linux on x86-64 from the [releases of the Rattle Foundation](https://github.com/rattle-foundation/rattle/releases), which takes 3.5 GB, and name its folder:

```sh
RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/conformance.spec.ts
```

It takes some minutes and needs Python 3.11 or later; `RATTLE_PYTHON_PATH` names one other than `/usr/bin/python3`. With `RATTLE_RECORD_OUTPUT=1`, each case that passes replaces its recording.

## License

A contribution is licensed under the Apache License 2.0, as [LICENSE](LICENSE) states.

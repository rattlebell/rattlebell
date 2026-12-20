# Contributing

rattlebell is in alpha, and its source moves into this repository part by part.

## Issues, for now

A contribution comes as an issue for now: a bug, a question, or an idea. Pull requests are limited to the collaborators of the repository, so GitHub opens none from a fork.

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new). For a bug, three things help most:

- the output of `bell --version`;
- the command you ran;
- the error as `bell` printed it: every error carries a `code`, a `message`, and a `fix`.

A vulnerability is no issue: [SECURITY.md](SECURITY.md) says how to report it in private.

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

## License

A contribution is licensed under the Apache License 2.0, as [LICENSE](LICENSE) states.

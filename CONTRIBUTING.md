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

## Changing the platform checker

`apps/checker/recipe.json` holds the recipe, a fingerprint of what the checker hands to `cargo-rattle` and of the names of its isolation cases in `apps/checker/isolation`. No code stores a result under its recipe yet. The recipe is there so that an accepted result can be reused later, as long as the recipe it was made under still stands, so a change that matters to a result has to change it. Two checks hold that:

- `recipe.spec.ts` fails where the recipe is not the recorded one, and prints the new value. Where you meant the change, record it and commit the file:

  ```sh
  pnpm --filter @rattlebell/checker exec vitest run isolation/recipe.spec.ts --update
  ```

- `check-watched-files.ts` fails a pull request that changes a file the isolation rests on and leaves the recipe as it was. Add a case for what changed, which changes the recipe, or say in a line of `apps/checker/isolation/still-valid.md` why the results from before stay valid. A new file below `apps/checker/src` is watched too, until an exemption in `watched-files.ts` names what holds it instead.

A case that promises something else than before takes a new name. The cases of the image run in CI, as root in the built image; to run them yourself:

```sh
docker build --platform linux/amd64 --file apps/checker/Dockerfile --tag rattlebell-checker:ci .
docker run --rm --network none --volume "$PWD:/workspace:ro" --entrypoint /usr/bin/tini rattlebell-checker:ci -- node /workspace/apps/checker/isolation/run-image-cases.ts
```

## License

A contribution is licensed under the Apache License 2.0, as [LICENSE](LICENSE) states.

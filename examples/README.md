# Examples

Three small packages of Rattle source: the first packages of the registry, and the fixtures of the end-to-end run of `bell publish` and `bell install`. The name of each folder is the name of its package and of its crate.

- `bell_example_greeting`: a library with no dependency.
- `bell_example_shout`: a library that depends on `bell_example_greeting`.
- `bell_example_app`: a program with the root `src/main.rt` that depends on `bell_example_shout` and exits with `10`.

The Rattle sources were written without a compiler at hand, so the first build of the round trip is their first check.

## Round trip

Publish them in the order of their dependencies, greeting, shout, app, since the registry takes a version only once each range it depends on has a version to resolve. From the root of the repository, against a stage:

```sh
export RATTLEBELL_REGISTRY=<origin of the stage>
bell login

cd examples/bell_example_greeting
bell publish --dry-run
bell publish

cd ../bell_example_shout
bell publish --dry-run
bell publish

cd ../bell_example_app
bell publish --dry-run
bell publish

bell install
bell build
```

`bell publish --dry-run` lists the files the tarball takes. `bell install` fetches `bell_example_shout` and `bell_example_greeting` back from the registry and writes `rattlebell.lock` and `.rattlebell/`, which `examples/.gitignore` keeps out of git. `bell build` prints the path of the program it built; run it, and its exit code is `10`.

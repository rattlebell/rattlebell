# Examples

Three small packages of Rattle source: the first packages of the registry, and the fixtures of the end-to-end run of `bell publish` and `bell install`. The name of each folder is the name of its package and of its crate.

- `bell_example_greeting`: a library with no dependency.
- `bell_example_shout`: a library that depends on `bell_example_greeting`.
- `bell_example_app`: a program with the root `src/main.rt` that depends on `bell_example_shout` and exits with `10`.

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

bell toolchain install
bell install
bell build
bell check
```

`bell publish --dry-run` lists the files the tarball takes. `bell toolchain install` pins the newest release of the compiler the stage lists, as `rattle` in the `rattlebell.json` of the app. The pin belongs to that stage, so do not commit it. `bell install` fetches `bell_example_shout` and `bell_example_greeting` back from the registry and writes `rattlebell.lock`, `Rattle.json`, and `.rattlebell/`, which `examples/.gitignore` keeps out of git. `bell build` prints the path of the program it built; run it, and its exit code is `10`. `bell check` accepts the three packages.

`bell install` takes only versions the platform accepted, so it fails with `version-not-accepted` until the stage accepted `bell_example_shout` and `bell_example_greeting`, the first together with the version of the second it installs. On a stage that does not check them, add both to `unsafeDependencies` of the app in one command in place of `bell install`, since a package below an unsafe one needs an entry of its own:

```sh
bell add bell_example_shout bell_example_greeting --unsafe
```

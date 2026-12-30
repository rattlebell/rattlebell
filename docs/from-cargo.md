# Coming from Cargo

If you use Cargo for Rust, start with two differences. In `rattlebell.json`, `"1.2.3"` pins one version. And `bell check` asks the prover whether the code keeps its contracts.

This guide covers a new Rattle project. If you already have a `Rattle.json` from `cargo-rattle`, see [Moving to rattlebell](/docs/moving-to-rattlebell) for the fields `bell init --from Rattle.json` can carry over.

## Run a first program

After you [install bell](/docs/install-the-cli), try this in an empty folder.

```sh
bell new --bin demo
cd demo
bell run
bell check
```

`bell run` builds and runs `src/main.rt`. The first run can download the compiler pinned in [rattlebell.json](/docs/manifest). The first check can also download the proof kit. For a library, use `bell new numbers` and start in `src/lib.rt`.

| What you want to do                               | In a Rattle project                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| Compile the project                               | [bell build](/docs/building), or `bell build --release` for an optimized build |
| Run the project’s tests                           | [bell test](/docs/testing)                                                     |
| See the proof goals that still need work          | [bell prove](/docs/proving)                                                    |
| Get a verdict on the project and its dependencies | [bell check](/docs/checking)                                                   |
| See which dependency brought in a package         | `bell why <name>` or `bell tree`                                               |
| Install a published command for your user         | [`bell add -g <name>`](/docs/published-programs)                               |
| Split a library into crates nobody else can use   | a folder for each below [crates/](/docs/manifest#internal-crates)              |

[Cargo check](https://doc.rust-lang.org/cargo/commands/cargo-check.html) checks compilation without the final code generation step. A test in `bell test` tries specific inputs. A proof in `bell check` has to cover every input the contract allows. Read the contract alongside the verdict to see what the proof establishes.

## Translate version requirements

[Cargo's default requirement](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html#default-requirements) allows compatible updates. In `rattlebell.json` write the caret explicitly to keep that behavior. These pairs admit the same stable releases.

| In `Cargo.toml` | In `rattlebell.json` | Included | Excluded |
| --------------- | -------------------- | -------- | -------- |
| `"1.2.3"`       | `"^1.2.3"`           | `1.5.0`  | `2.0.0`  |
| `"=1.2.3"`      | `"1.2.3"`            | `1.2.3`  | `1.2.4`  |
| `"1.2"`         | `"^1.2.0"`           | `1.3.1`  | `2.0.0`  |
| `"0.2.3"`       | `"^0.2.3"`           | `0.2.9`  | `0.3.0`  |
| `"~1.2.3"`      | `"~1.2.3"`           | `1.2.7`  | `1.3.0`  |
| `">=1.2, <1.5"` | `">=1.2.0 <1.5.0"`   | `1.4.99` | `1.5.0`  |

Separate comparisons with a space. A comma makes the range invalid. A partial version such as `"1.2"` in `rattlebell.json` stays on the 1.2 line.

With `bell add <name>`, bell resolves the name first and writes a caret range from the version it picked. To choose the exact version, give it with the name, as in `bell add file_path@1.2.3` if that version is published.

## Switch to a local copy

From inside `demo`, make a sibling library and add it.

```sh
cd ..
bell new numbers
cd demo
bell add --path ../numbers
bell tree
```

The dependency now reads `"numbers": { "path": "../numbers" }` in the manifest. Edits to the library are available to the next build. Before publishing, give the [path dependency](/docs/dependencies#path-dependencies) a `version` range that the local copy satisfies. If you started with a registry dependency, `bell add --path` keeps its range for you.

## Understand the lockfile

`bell install` resolves dependencies and links them into the project. Commit [rattlebell.lock](/docs/lockfile) with the manifest. On a fresh checkout, use `bell install --frozen-lockfile` to fail if the lockfile needs to change. This is the default in CI. To work without the network, [fetch the dependencies and toolchain ahead of time](/docs/offline).

[Cargo can resolve incompatible versions separately](https://doc.rust-lang.org/cargo/reference/resolver.html#semver-compatibility). A Rattle build has one crate per name. If one dependency needs `^1.0.0` and another needs `^2.0.0` of the same crate, look for versions of those dependencies that agree. An [override](/docs/dependencies#overrides) replaces the range everywhere, so test the affected packages before keeping it.

Use [bell outdated](/docs/installing#bell-outdated) to see what an update would move. The newest published release can be outside the range, younger than the [minimum release age](/docs/dependencies#minimum-release-age), or missing a [platform check](/docs/platform-checks) with your compiler and the other versions in the graph.

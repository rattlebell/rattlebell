# Toolchains

This page explains the prebuilt toolchains of the registry: what one holds, how the registry builds and verifies it, and how `bell toolchain` installs and pins it.

The Rattle repository compiles on x86-64 Linux only, and bootstrapping its compiler takes four to six hours on a large machine. A toolchain saves that: the registry bootstraps the compiler once per commit of the [Rattle repository](https://github.com/anthropics/rattle) and serves the result, so `bell build` can run without a checkout of your own.

## What a toolchain is

A toolchain is one gzip tar archive per commit of the Rattle repository, built for the target `x86_64-linux`, the only target the Rattle repository has. It is named by that commit, 40 lower-case hex digits, since Rattle has no versions yet. The archive holds the layout of `RATTLE_HOME`:

- `build/rattle`: the compiler, one static executable.
- `library/`: the source of the library crates of Rattle.
- `LICENSE` and `NOTICE` of the Rattle repository.

## How the registry builds and verifies it

The registry follows the newest commit of the branch `main` of the Rattle repository. For each commit, two independent builds bootstrap the compiler from scratch, each on its own machine. The registry publishes the archive only once both builds produced the same bytes, the same SHA-256. Until then it is not listed and cannot be installed. The registry can withdraw a toolchain it finds defective and build its commit again; the integrity a lockfile pins for that commit then no longer matches.

The page [Toolchains](/toolchains) lists every verified toolchain with its integrity and its two builds as the evidence, and shows how to check an archive yourself. `bell` reads the same list, and passes over a toolchain whose target it does not know, or whose name is no commit.

## Proof kits

A verified build of a project needs more than the toolchain: the Bazel module of Rattle with its rules, and the recorded results of the proofs of Rattle's own logic and library. Without those records, every verified build first proves Rattle itself. A proof kit carries them, one per toolchain, built by the registry after the toolchain is verified, so a listed toolchain can stand without a kit.

The archive of a kit is a tar compressed with zstd, hundreds of megabytes. It holds the folder `rattle` of the Rattle repository at the commit of its toolchain, whole, with the recorded results of `bazel build --define checked=record` under `build/checked/`. It also carries what the module reads beside itself in a checkout, each at a path inside the module: the crates of `antt` under `antt/`, and the files of the model of x86 under `x86-model/`, which `bell check` names to Bazel as `X86_MODEL`. It holds files and folders alone, no links, and under `build/` nothing but `checked/`. It leaves out the compiler `build/rattle`: that comes from the installed toolchain, whose two equal builds verified it, and is placed at `build/rattle` of the kit when it is installed.

The registry lists a kit as the entry `proofKit` of its toolchain, absent while the toolchain has none, with the integrity and the size of its archive and the one build that produced it as the evidence. Recorded proofs may not come out byte for byte the same in two builds, so the registry builds a kit once and promises no second, equal build of it, as it does for a toolchain. The address to ask for the archive is `/registry/proof-kits/<target>/<rattle>/<sha256>.tar.zst` at the registry, with `<sha256>` the SHA-256 of the kit archive in hex, not that of its toolchain archive: a kit built again takes a new path, and the bytes behind a path never change.

The registry sends the download on to GitHub. An hourly job copies each listed kit into a release of the [public repository](https://github.com/rattlebell/rattlebell/releases), tagged `proof-kit-<target>-<rattle>-<sha256>`, with the archive as its one asset. Once that asset is there, and its SHA-256 and its size are those the registry lists, the path redirects to it; until then the registry serves the archive itself. At times it does not serve it, and the path answers 503 with `proof-kit-unavailable`. For a kit the registry withdraws, the path answers 404 with `proof-kit-not-found` at once, and the next hourly run deletes the release.

## Tested toolchains

Others have ported Rattle to Apple silicon. A tested toolchain is built from such a port, for the target `aarch64-darwin`. It lets `bell build` run natively on a Mac; see [Building](/docs/building#build-natively-on-an-apple-silicon-mac).

It is not a verified toolchain, and the registry lists it apart. What it builds is tested, not proved. It has no proof kit, `bell check` does not use it, and nothing it builds counts as accepted by the platform.

The registry has published no tested toolchain yet, and no run on a Mac has shown one work with `bell`.

### What the registry says about one

Several ports exist, and they work in different ways, so each entry names its own:

- `rattle`: the commit of the Rattle repository the port is based on. Its language and its library are those of the toolchain.
- `port`: the repository of the port, its commit, and its license. `programLicense` is the license of the code the port puts into every program it builds, or `null` when it puts none.
- `proofReach`: how far the proofs of the port reach, as the table below says.
- `testRun`: how many of the test programs of the port passed, failed, and were skipped with this compiler on a Mac. "Tested" stands on this run and on nothing more.
- `builds`: each build that gave this archive, byte for byte.

| `proofReach`   | What the proofs of the port can cover                                                        |
| -------------- | -------------------------------------------------------------------------------------------- |
| `none`         | No step of a build for this target.                                                          |
| `mir`          | The way to MIR, the intermediate code of the compiler. Nothing from there to the executable. |
| `machine-code` | The machine code of each function too. Not the executable as a whole.                        |
| `executable`   | The executable, under the assumptions the port states.                                       |

The proof reach describes the port, not your program. `bell build` runs no proof, so its output is tested, not proved, at every reach.

An x86-64 toolchain is published only after two independent builds gave the same bytes. A tested toolchain needs one build. With one, the build shows only where the archive came from, and nothing confirms that the source gives these bytes. With two, they gave the same bytes. Neither says that the compiler is right.

### The archive

The archive holds the layout of a toolchain, and one folder more:

- `build/rattle`: the entry point. It takes the arguments of `rattle build` and writes the arm64 executable to `--output`, whatever steps the port takes for that.
- `library/`, `LICENSE`, and `NOTICE`, as in every toolchain.
- `port/`: everything else of the port, such as its programs, its runtime, and its license.

`bell` downloads such a toolchain and runs it as a separate program. `bell` holds no code of any port. The archive stands at `/registry/tested-toolchains/<target>/<rattle>/<sha256>.tgz`.

### Install one

```sh
bell toolchain install --target aarch64-darwin [<rattle>]
```

It takes the newest tested toolchain of the commit `rattlebell.json` pins, and without a pin the newest of all. A commit other than the pin is refused, so both toolchains of a project hold one language and one library. It checks the SHA-256 before it unpacks, as for every toolchain, and works on every machine, so a colleague on Linux can lock it too.

It writes the entry [`testedToolchain`](/docs/lockfile#tested-toolchain) into `rattlebell.lock` and never changes `rattlebell.json`. A tested toolchain that is locked stays: a newer one, or one of another port, is taken only after you remove that entry, once the project pins another commit, or, in a project without a pin, when you name another commit. The toolchain lies in the store at `<RATTLEBELL_HOME>/tested-toolchains/<target>/<rattle>/<sha256>/`.

`bell toolchain ls` lists the tested toolchains below the verified ones, each with its port, its proof reach, its test run, and its builds.

A `bell` from before the tested toolchains refuses a `rattlebell.lock` with this entry, so everyone on the project has to update `bell` once one is locked.

## bell toolchain install

```sh
bell toolchain install [<rattle>] [--proof-kit]
```

`bell toolchain install` installs a toolchain into the store. It takes the commit you name; without one, the pin of `rattlebell.json`; without a pin, the newest verified toolchain. It downloads the archive, checks its SHA-256 against the integrity the registry lists, and only then unpacks it. While it downloads, it says so; see [Commands](/docs/commands#output) for how a terminal shows it.

It writes the pin into `rattlebell.json` when the project has none or the argument names another commit, and the entry `toolchain` into `rattlebell.lock`, as `bell add` writes a dependency. It reads both files again right before it writes them, so an edit you make while it asks or downloads stays. When the pin changed meanwhile, or the locked packages did while it changes the pin, it ends with `confirmation-required` and writes neither file; the toolchain is in the store by then, so a second run downloads nothing. With a frozen lockfile it changes neither file and installs what the lockfile names. It works on every host, also where the compiler cannot run.

The pin decides which versions an install takes, since [the answer of the pinned Rattle counts](/docs/installing#the-rattle-that-counts). So before `bell toolchain install`, with a commit or without one, changes the pin or writes the first one, it reads what the platform says of each package `rattlebell.lock` holds from the registry, and lists those not proved with the new Rattle, such as `foo 1.5.0 (proved with Rattle fedcba9, not with Rattle 0123456)`, those of `unsafeDependencies` and `failedProofDependencies` included. A package whose index document did not load stands in the list as unknown. At a terminal it then asks whether to go on, and only `y` or `yes` does: any other answer ends the command with `confirmation-required`, before anything is downloaded or written. Without a terminal, in CI, and with `--json` it asks nothing and goes on; the `--json` result holds the list as `unproved` and `unchecked`. The next `bell install` moves the listed packages to versions proved with the new Rattle and fails where there is none. Entries of `failedProofDependencies` stay as they are, and so do those of `unsafeDependencies`, unless the new Rattle refused the version: such an entry fails the install when its range holds no other version.

With `--proof-kit` it installs the proof kit of the toolchain too, after the toolchain, so that `bell check` runs without a checkout of your own. It downloads the kit archive the registry lists, following the redirect of the registry to GitHub, checks its SHA-256 and its size against the list of the registry, the same way wherever the bytes come from, unpacks it by the rules of a kit, and places the compiler of the installed toolchain at `build/rattle` of the kit; it says so once, with the size of the archive, before it starts. A kit the store already holds under the listed integrity, whole, it leaves as it is. A toolchain the registry lists without a kit ends the command with `proof-kit-not-found` before anything is downloaded or written. A listed kit that cannot be downloaded at the moment ends it with `proof-kit-unavailable`; run the command again later. The project files are written only after the kit is installed, so a refused kit leaves them as they were; the toolchain, once installed, stays in the store. With a frozen lockfile `--proof-kit` still writes no file: it reads the index for the kit of the locked toolchain, since the lockfile locks no kit, and ends with `integrity-mismatch` when the registry lists another build of that toolchain. An interrupted download starts over on the next run.

## bell toolchain ls

```sh
bell toolchain ls
```

`bell toolchain ls` lists the verified toolchains of the registry, the newest first, and marks the one that is installed, the state of its proof kit, and the one the project pins. The state of the kit is one of:

- `no kit`: the registry lists none, and the store holds none.
- `kit not installed`: the registry lists one, and the store holds none.
- `kit installed`: the store holds the kit the registry lists, whole.
- `kit outdated`: the store holds a kit the registry has built again since, or one without its record. `bell toolchain install --proof-kit` replaces it.
- `kit incomplete`: the store holds a kit that lacks a path a verified build needs. `bell toolchain install --proof-kit` replaces it.
- `kit unlisted`: the store holds a kit, and the registry lists none for the toolchain.

## The pin

The key `rattle` of [rattlebell.json](/docs/manifest#rattle) names the commit whose toolchain builds the project, and the entry `toolchain` of [rattlebell.lock](/docs/lockfile#toolchain) records the integrity of its archive. Commit both. The pin belongs to the project alone: a published `rattlebell.json` never carries it, and only the pin of the root project counts, never one of a dependency.

## The store

An installed toolchain lives in the store under `RATTLEBELL_HOME`, by default `~/.rattlebell`, in the folder `<RATTLEBELL_HOME>/toolchains/<target>/<rattle>/<sha256>/`, with `<sha256>` the SHA-256 of the toolchain archive in hex, such as `~/.rattlebell/toolchains/x86_64-linux/<rattle>/<sha256>/`. It is fetched once for every project on the machine that pins it. `bell build` uses it as described in [Building](/docs/building).

Beside it, the proof kit of the same toolchain lives in `<RATTLEBELL_HOME>/proof-kits/<target>/<rattle>/<sha256>/`, with `<sha256>` again the SHA-256 of the toolchain archive, where `bell check` looks for it; see [Checking](/docs/checking#the-proof-kit). The kit records the integrity of the kit archive it came from in its own file `build/proof-kit-integrity`, since the registry may build the kit of a toolchain again under the same toolchain. An install of a rebuilt kit unpacks the new one beside the old, moves the old one aside, and renames the new one in, so `bell check` sees a whole kit or none. An interrupted install leaves a hidden work folder `.unpack-...` beside the kit; the next install into the same folder deletes it once the process that left it is gone, or, for a folder another machine or another container left, after 7 days.

An install needs room for the kit archive and its unpacked tree at once. It checks the room for the archive before it downloads, and the room for the unpacked tree once the archive is downloaded and its entries are admitted, before it writes the first file; without the room, it ends with `disk-space-insufficient`. The compiler at `build/rattle` of a kit is a hard link to the compiler of its toolchain, so it takes no second room, unless the kits stand on another file system than the toolchains: then it is a copy.

No command removes a kit, and `bell store prune` touches no toolchain and no kit. To remove one by hand, give the folders of the kit back the write rights the store took, `find <folder> -type d -exec chmod u+w {} +`, then delete the folder. Leave its files read-only: its `build/rattle` shares its bytes with the compiler of the toolchain, which a `chmod -R` would make writable too.

## Nothing runs

Installing a toolchain executes nothing: `bell toolchain install` downloads, verifies, and unpacks the archive, and runs none of its files, nor any of a proof kit. The compiler first runs when `bell build` calls it.

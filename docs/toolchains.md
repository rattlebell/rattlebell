# Toolchains

This page explains the toolchains of the registry: what one holds, where it comes from, and how `bell toolchain` installs and pins it.

A toolchain is one release of the Rattle compiler with all it needs to build and to prove a project. A project pins the release it is written for, so everyone who works on it, and the CI, builds and proves with the same one.

## What a toolchain is

The toolchains are the releases of the [Rattle Foundation](https://github.com/rattle-foundation/rattle), for x86-64 Linux, and where a release has one also [for a Mac](#toolchains-for-a-mac). The registry serves each in two archives, so that a build does not wait for what only a proof needs:

- the **build archive**: the compiler, the library of Rattle, the tool `cargo-rattle`, which drives both, and the [formatters](/docs/formatting);
- the [proof kit](#proof-kits): what proves a project.

The registry takes the archive of the release from its publisher, checks it against the SHA-256 it pins for that release, and packs the two archives from it. It also builds the compiler of the release from its source, and lists whether that build gave the same bytes.

The page [Toolchains](/toolchains) lists every toolchain with its integrities and this evidence. It also lists toolchains the registry built itself from other sources. They stand there as evidence for earlier checks, and `bell` installs none of them.

## Proof kits

The proof kit holds the prover and the recorded proofs of the library of Rattle, so a proof of your project does not begin with that of the library. [bell check](/docs/checking), [bell prove](/docs/proving), [bell mutate](/docs/mutating) when it tries changes, [bell strength](/docs/contract-strength), [bell bisect](/docs/finding-a-broken-update), and [bell lint](/docs/linting) need it, `bell lint` since the compiler reads the logic of the kit before it looks at a contract. `bell build`, [bell test](/docs/testing), [bell mutate --list](/docs/mutating#preview-the-changes), [bell diff](/docs/comparing-contracts), [bell docs](/docs/documenting), and [bell capabilities](/docs/capabilities) do not. [bell fmt](/docs/formatting#antt-files-it-skips) formats more files with it, but never downloads it.

A release can stand in the registry without a proof kit for a while. It builds projects then, and proves and lints none.

The registry may send the download of an archive on to another host. `bell` checks the bytes against the integrity either way.

## Toolchains for a Mac

Where a release of the Rattle Foundation has a compiler for macOS on Apple silicon, the registry can list a second toolchain of that release, for the target `aarch64-darwin`. With it, `bell build` and `bell run` work natively on such a Mac; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac). [bell toolchain ls](#bell-toolchain-ls) shows which releases have one. You can also use [a compiler from a folder](/docs/building#with-a-compiler-from-a-folder) for a single build, a run or [a program of a published package](/docs/published-programs#build-it-for-a-mac).

Such a toolchain proves nothing, so it has no proof kit, and what it builds is tested, not proved. It stands beside the toolchain for x86-64 Linux and never in its place: the platform and each command that needs a proof kit take that one on every machine.

A project pins one release for both. It uses the toolchain for a Mac once somebody [installs it](#install-one-for-a-mac) in the project.

## The pin

The key `rattle` of [rattlebell.json](/docs/manifest#rattle) names the release, by its distribution and its version:

```json
{ "rattle": "rattle-foundation@0.1.0-preview.3" }
```

The entry `toolchain` of [rattlebell.lock](/docs/lockfile#toolchain) records which compiler that is and the integrities of the compiler, of the build archive, and of the proof kit. Commit both files. The pin belongs to the project alone: a published `rattlebell.json` never carries it, and only the pin of the root project counts, never one of a dependency.

The pin also decides which versions of a package an install takes; see [Installing](/docs/installing#the-rattle-that-counts).

## bell toolchain install

```sh
bell toolchain install [<pin>] [--target <target>] [--proof-kit]
```

`bell toolchain install` installs a toolchain into the store and pins it in the project. It takes the pin you name; without one, the pin of `rattlebell.json`; without that, the newest release the registry lists. Outside a project it only fills the store.

You need it to pin a toolchain or to change the pin. The [commands that run the toolchain](/docs/building#where-the-compiler-runs) download by themselves what they need of the one the lockfile names, but for `bell run` with [the name of a program](/docs/running#a-program-by-its-name), which downloads nothing. To build the contracts of a published version, [bell diff](/docs/comparing-contracts#where-the-contracts-come-from) and [bell docs](/docs/documenting#what-a-build-takes) can download another toolchain than the pinned one, and they change no pin. Run [bell fetch](/docs/offline) to have all of it, and the packages, before you go offline.

A toolchain the store holds under the hashes of the lockfile is taken as it stands, without asking the registry. Before a download, the command compares the lockfile with the registry, and ends with `integrity-mismatch` where the two hold different hashes for the same release. It does so too, download or not, while the lockfile locks no proof kit, since it then asks the registry for one. It checks the SHA-256 of each archive it downloads, and only then unpacks it. It works on every machine, also where the compiler cannot run.

For an archive larger than 1 MB, `bell` shows how much of the download has arrived. At 100% it has the bytes and still has to check and unpack them. With [`--json`](/docs/json-output#activity) the count on stderr is in bytes.

If the connection breaks while an archive is coming in, `bell` asks for the remaining bytes up to twice in the same run. It stops if a retry brings no new bytes.

If the network still fails, run the command again. Where `bell` could save part of the archive, the next download of the same archive asks for the rest. A server that sends the whole archive again works too. The check of the size and SHA-256 covers the whole file, including the saved bytes. If that check fails, the next download starts from the beginning. An unfinished download cannot serve an offline command.

With `--proof-kit` it installs the proof kit too. For a toolchain the registry lists without one, it ends with `proof-kit-not-found` before it downloads or writes anything.

With a frozen lockfile, as in CI, it changes no file and installs what the lockfile names. It ends with `lockfile-frozen` where the project pins no toolchain, or the lockfile holds none or another one.

### Install one for a Mac

```sh
bell toolchain install --target aarch64-darwin
```

With `--target aarch64-darwin`, the command installs the toolchain for a Mac of the release it would else take, and without a pin of the project the newest release that has one. It locks both toolchains of that release in `rattlebell.lock`, the one for a Mac as [macToolchain](/docs/lockfile#mactoolchain), and downloads that one alone. It works on every machine, so somebody on Linux can lock it for the project too. For a release without one it ends with `toolchain-not-found`. `--proof-kit` does not go with it.

From then on the project keeps one. When the pin changes, `bell toolchain install`, `bell install`, `bell add`, `bell update`, and `bell remove` lock that of the new release. Where the registry lists none for it, they drop the entry and say so.

The entry gives the lockfile another [format](/docs/lockfile#the-format), which an older `bell` refuses with the advice to update. So everyone who works on the project needs a `bell` that knows it, and so does its CI.

### A change of the pin

A package is proved with one compiler, and may not be with the next. So before the pin of a project with a lockfile changes, `bell toolchain install` lists each locked package that is not known to be proved with the new release, those of `unsafeDependencies` and `failedProofDependencies` included. One whose document did not load stands in the list as unknown.

At a terminal it then asks whether to go on, and only `y` or `yes` does. Any other answer ends the command with `confirmation-required`, before anything is downloaded or written. Without a terminal, in CI, and with `--json` it asks nothing and goes on; the `--json` result holds the list as `unproved` and `unchecked`.

The next `bell install` moves the listed packages to versions proved with the new release, and fails where there is none. Entries of `failedProofDependencies` and of `unsafeDependencies` stay as they are, with two exceptions, which fail the install:

- an entry of `unsafeDependencies` whose version was refused with the new release, when its range holds no other version;
- an entry of `failedProofDependencies` the platform cannot check with the new release, since [uncheckable](/docs/platform-checks#the-states) takes an entry in `unsafeDependencies`.

The command reads both project files again right before it writes them, so an edit you make while it asks or downloads stays. When the pin, the locked toolchain, or, on a change of the pin, the locked packages changed meanwhile, it ends with `confirmation-required` and writes neither file. The toolchain is in the store by then, so a second run downloads nothing.

## bell toolchain ls

```sh
bell toolchain ls [--local]
```

`bell toolchain ls` lists the toolchains you can pin, the newest first, each pin once, with what the store holds of it and the one the project pins. It works in every folder, also in a project whose pin or lockfile `bell` cannot read:

```text
Toolchain                           State       Proof kit
rattle-foundation@0.1.0-preview.3   installed   not installed   pinned by this project
```

The state of the proof kit is one of:

- `none`: the registry lists none.
- `not installed`: the registry lists one, and the store lacks it.
- `installed`: the store holds it.

Once the registry lists a toolchain [for a Mac](#toolchains-for-a-mac), a column `For a Mac` shows its state in the same words.

To see what is on this machine, even without a saved list from the registry, run `bell toolchain ls --local --offline`. It reads the [store](#the-store) directly and shows one row per build or proof kit, including older copies of a release that was packed again. A row marked `incomplete` is an unfinished download. Use `--verbose` to see the folder paths in a terminal.

## bell toolchain remove

```sh
bell toolchain remove <pin> [--target <target>] [--proof-kit] [--dry-run]
```

Name one release to remove from the shared store. Preview the folders first. For example, to keep building with an older release but reclaim the space of its proof kit, run these two commands.

```sh
bell toolchain remove rattle-foundation@0.1.0-preview.3 --proof-kit --dry-run
bell toolchain remove rattle-foundation@0.1.0-preview.3 --proof-kit
```

Without `--proof-kit` the build goes too. The default target is `x86_64-linux`. Use `--target aarch64-darwin` to remove only the build [for a Mac](#toolchains-for-a-mac). That target has no proof kit. When the registry has packed the same release more than once, the command includes every stored copy for the chosen target. The preview and the removal include any unfinished downloads of those archives.

The command works offline and changes no project file. A project that pins the release still pins it. Before you next need that toolchain offline, run [bell toolchain install](#bell-toolchain-install) in the project again, with `--proof-kit` if you need to prove. Removing a toolchain that is already absent succeeds.

A running command that uses or installs the same release for that target holds off a removal with [toolchain-busy](/docs/errors). Older copies of `bell` and programs started outside `bell` cannot signal their use. Let them finish before removing their files.

## The store

An installed toolchain lives in `<RATTLEBELL_HOME>/compilers/`, by default `~/.rattlebell/compilers/`, once for every project on the machine that pins it. Below a folder for the compiler stands one folder per archive, named by the SHA-256 of the build archive, and for a toolchain with its proof kit by those of both. So two archives never share a folder.

The folder with the proof kit is a whole release. It shares the files of the build by hard links, so they take no second room. A toolchain with its proof kit takes about 3.3 GB. A release holds some files under two names, by symbolic links. On Windows these are hard links, since most users there may make no symbolic link.

An installed folder appears whole or not at all, and is read-only. A stopped process can leave a hidden work folder `.unpack-...` beside it. The next install of the same compiler deletes it once the process that left it is gone, or, for a folder another machine or another container left, after 7 days.

After a network failure, the bytes already downloaded can stay in a separate `.partial-...` folder beside the installation. Allow room for that part as well as the full archive on the next attempt. A successful install clears the saved part. To give up the download and reclaim that space use [bell toolchain remove](#bell-toolchain-remove).

An install needs room for an archive and its unpacked files at once. It checks the room for the archive before it downloads, and the room for the files before it writes the first one; without the room, it ends with `disk-space-insufficient`.

[bell store prune](/docs/installing#the-store) leaves toolchains alone. Use [bell toolchain remove](#bell-toolchain-remove) to reclaim their space. On Windows, Docker holds a copy of each folder a command used, which [a command of its own](/docs/building#on-windows) removes.

### Leave it out of backups

`bell` can download the toolchains and the [packages in the store](/docs/installing#the-store) again. So it marks `<RATTLEBELL_HOME>/compilers/` and `<RATTLEBELL_HOME>/store/` as caches with a file [CACHEDIR.TAG](https://bford.info/cachedir/), written after the first download into each folder. Backup programs that know this file can skip both folders: restic, Borg and GNU tar do so with `--exclude-caches`.

Time Machine ignores the file. On a Mac, you can exclude each cache folder that already exists.

```sh
bell_home="${RATTLEBELL_HOME:-$HOME/.rattlebell}"
for cache in "$bell_home/compilers" "$bell_home/store"
do
  if [ -d "$cache" ]; then
    tmutil addexclusion "$cache"
    tmutil isexcluded "$cache"
  fi
done
```

Check that each folder shows as `[Excluded]`. The exclusion belongs to the folder. Run the commands again when the other folder first appears or after you delete and recreate either one.

After you restore a backup without them, run `bell install` in each project. The mark leaves out `<RATTLEBELL_HOME>/programs/`, since the commands you kept with [bell add -g](/docs/published-programs) start from there.

## Nothing runs

An install of a toolchain executes nothing: `bell toolchain install` downloads, verifies, and unpacks, and runs none of the files. Its programs first run when one of the [commands that run the toolchain](/docs/building#where-the-compiler-runs) calls them.

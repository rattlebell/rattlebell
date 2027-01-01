# Offline

This page explains how `bell fetch` loads all a project needs onto your machine, how `--offline` then works without a network, and what a run offline cannot know.

```sh
bell fetch
bell install --offline
bell build --offline
bell check --offline
```

## bell fetch

Run `bell fetch` in a project while you have a network. By default it loads what `rattlebell.lock` names, and what the commands of the project need beyond it:

- the document of each package, which lists its versions with their yanks and their state in the [platform checks](/docs/platform-checks);
- the tarball of each package, into [the store](/docs/installing#the-store);
- the list of the toolchains at the registry;
- the [toolchain](/docs/toolchains) the lockfile locks, with its [proof kit](/docs/toolchains#proof-kits), and on a Mac with Apple silicon also the [toolchain for a Mac](/docs/toolchains#toolchains-for-a-mac), where the lockfile locks one;
- the image of the compiler, on a machine that runs the compiler [in Docker](/docs/building#build-in-docker).

It takes the lockfile as it stands and changes no file of the project. Where `rattlebell.lock` is missing or no longer fits `rattlebell.json`, it ends with `lockfile-frozen`, and where a locked version does not pass the platform checks, with `version-not-accepted`, both as a [frozen install](/docs/lockfile#frozen-lockfile) does. It links no package either: `bell install --offline` does that.

A toolchain with its proof kit takes about 3.3 GB. What the machine holds already is not loaded again, except the documents and the list of the toolchains, which can change. So a second `bell fetch` is quick, and one that broke off goes on with what is still missing.

Without `--target`, a project without a [pin](/docs/toolchains#the-pin) gets its packages alone, and one whose lockfile locks no proof kit cannot be checked offline. `bell fetch` says so in both cases. With `--json`, the result names all it loaded; see [What a fetch loaded](/docs/json-output#what-a-fetch-loaded).

When fetching the Linux toolchain on a machine that cannot run the compiler, such as one with Windows on ARM or one where Docker does not answer, `bell fetch` in a project with a pin ends with that error. By then it has loaded the documents, the tarballs, and the list of the toolchains, so `bell install --offline` works there all the same.

On Apple silicon, `bell fetch` brings the native Mac toolchain first if the lockfile names one. It [checks x86-64 emulation](/docs/building#faults-of-the-emulation) in the Docker image before downloading a missing Linux toolchain or proof kit. If that check fails, you can still use the native Mac toolchain.

## Prepare an offline install

Use `--packages-only` if you just need the dependencies, for example on a machine that has no compiler or when you bring your own [Mac compiler](/docs/building#build-natively-on-a-mac).

```sh
bell fetch --packages-only
bell doctor --project --packages-only
bell install --offline --frozen-lockfile
```

The fetch reads each package document and downloads missing tarballs. The same lockfile, version and integrity checks apply. It skips the toolchain list, both compilers, the proof kit and Docker. It needs no compiler pin. Leave out `--target` and `--build-only`.

The doctor checks only the package files. It can report them ready on a machine that cannot build the project. If files are missing, the suggested fetch keeps `--packages-only` and the registry.

## Prepare a native Mac build

If the project already [locks a Mac toolchain](/docs/lockfile#mactoolchain), fetch just that build and the project's packages while online. This skips Docker, the Linux compiler and the proof kit.

```sh
bell fetch --target aarch64-darwin
bell doctor --project --target aarch64-darwin
bell install --offline
bell build --target aarch64-darwin --offline
```

You can fetch the Mac build on any machine. To [build and run natively](/docs/building#build-natively-on-a-mac) you need a Mac with Apple silicon. Adding `--build-only` downloads the same files because the Mac toolchain has no proof kit.

An explicit target requires a pin and a matching lock. To add a missing Mac build to the lockfile, run `bell toolchain install --target aarch64-darwin` online. A fetch never adds it.

With `--target x86_64-linux`, even on a Mac, the fetch leaves out the Mac build. It still prepares Docker where needed. Add `--build-only` to skip the Linux proof kit.

## Prepare for offline builds and tests

When you plan to build and test a project, you can skip the proof kit. Run the first command while online. The next ones work after you disconnect.

```sh
bell fetch --build-only
bell doctor --project --build-only
bell install --offline
bell test --offline
bell mutate --list --offline
```

This still fetches the locked packages, documents, compiler and any required Docker image. On Apple silicon it also brings the locked Mac build. The lockfile stays as it was. A proof kit already in the store stays there too.

To run `bell check`, `bell prove`, `bell lint`, `bell strength`, `bell bisect` or `bell mutate` without `--list`, prepare the full toolchain with `bell fetch`. It reuses the downloaded build. [Formatting](/docs/formatting#antt-files-it-skips) can use a proof kit when one is present.

## Check what is missing

For one target, run `bell doctor --project --target aarch64-darwin` or `bell doctor --project --target x86_64-linux`. Each checks the machine and the files that [fetching that target](#prepare-a-native-mac-build) brings. The Mac check skips Docker and the Linux proof kit. The suggested fetch keeps the target, any `--build-only` choice and the registry.

The machine check and the file check can give different answers. For example, a Linux machine can hold all the files for a Mac build. The files are ready, but the machine cannot run that compiler. That gives exit status 1.

Use `bell doctor --project --build-only` to check just what [a build needs](#prepare-for-offline-builds-and-tests). If any of those files are missing, the suggested fetch also uses `--build-only`.

For the full check before you go offline, run `bell doctor --project` in the project or a folder inside it. The [machine report](/docs/install-the-cli#look-for-problems-with-bell-doctor) then also lists what is missing from the items above. The check works without a network and leaves the project and store alone.

```sh
bell doctor --project
bell fetch --no-offline
bell doctor --project
```

Run the middle command online if the first one lists missing files. If you use another registry, use the fetch command that the report prints. Each registry has its own saved answers. If the lockfile is missing or out of date, run `bell install` first.

Missing files give exit status 1. A project without a pin or without a locked proof kit gets a warning about which commands it can use offline. The check looks for the files and reads the saved answers. To compare the contents of each stored package with its archive, run [`bell store verify`](/docs/installing#check-and-repair-stored-packages) online.

## --offline

`--offline` is a global option, so it goes with every command. `bell` then sends no request, takes everything from your machine, and says how old it is:

```text
Offline: what the registry said comes from the store, as of 2026-12-20 14:03 UTC, 8 days ago.
```

The time is that of the oldest answer the run took from the store. With `--json` it stands as [asOf](/docs/json-output#the-age-of-an-answer) beside `ok`. A run that needed no answer of the registry, such as `bell build`, names none.

To work offline for longer, set [RATTLEBELL_OFFLINE](/docs/environment-variables#rattlebell_offline) in place of the option. `--no-offline` uses the network for one call all the same.

The option binds `bell` itself. A program or a script that `bell run` starts can still use the network, but each `bell` in the script is offline too.

## What the store remembers

Each time a command loads the document of a package or the list of the toolchains, `bell` saves it in the store with the time. So a project you installed a moment ago can often work offline without a `bell fetch`; only `bell fetch` makes sure that nothing is missing.

The store keeps the answers of each registry apart. Offline, a call with another `--registry` finds only what was loaded from that one.

An offline run reads the [private packages](/docs/installing#private-packages) the store holds without any token. `bell fetch` needs the token that reads them. When your right to a package ends, or a run lacks the token, the registry answers `not-found`, but `bell` keeps the answer it saved before, so an offline install still works.

A saved answer counts as it does online. A version that was yanked or refused when its document was loaded stays so offline: a new resolution does not take it, a yank, a [deprecation](/docs/deprecating), or an [advisory](/docs/advisories) of a locked version is reported, and a frozen install ends on a refused one.

What came after that time, `bell` cannot see offline: a new version, a later yank, a later advisory or its withdrawal, or a later refusal. The [minimum release age](/docs/dependencies#minimum-release-age) goes by the clock of your machine, so a version that was too young when its document was loaded can be old enough now, without a look at what became of it since. Read the age, and run `bell fetch` again once you have a network.

## bell never goes offline by itself

When the registry does not answer, a command without `--offline` ends with `registry-unreachable`, also where the store holds everything. Otherwise somebody who blocks your network could hide from you that a version was refused or yanked. Whether an older answer will do is your decision, and `--offline` is how you make it. Where the message names the clock of your machine, the network is fine: set the clock right and run the command again.

## When something is missing

A command offline looks for all it needs before it writes a file or starts a program. Where something is missing, it ends with `not-stored` and names each piece it knows of:

```text
error  not-stored
cause  This run is offline, and this machine does not hold the document of @acme/http and the document of file_path.
fix    Once the network is there, run `bell fetch --no-offline` in the project, which loads everything rattlebell.lock names, then run the command again. For what no lockfile names, run the command itself once with --no-offline in place of --offline.
```

A frozen install takes everything from the lockfile, so it names every missing document and tarball at once. A command that resolves, such as `bell install` outside CI or `bell add`, learns step by step what it needs, so the next run can name further pieces:

1. It names the documents its resolution asked for, and the list of the toolchains where it has to look up the pin. What a package without a document depends on, it cannot know yet.
2. Once it has every document, it names the tarballs, also those of packages `rattlebell.lock` holds already.

One `bell fetch` brings all of what the lockfile names, whichever pieces the message listed.

A command that has no use without the registry ends with `network-required` and sends nothing.

## What each command does

| Command                                                                 | With `--offline`                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bell install`, `bell add`, `bell remove`, `bell update`                | Resolve from the saved documents and link the packages of the store.                                  |
| `bell update --dry-run`                                                 | Resolves from the saved documents without needing the package archives.                               |
| `bell outdated`, `bell info`, `bell toolchain ls`                       | Answer from the saved documents and the saved list. `bell info` leaves out the weekly downloads.      |
| `bell toolchain ls --local`                                             | Reads stored builds, proof kits and unfinished downloads directly. No saved list is needed.           |
| `bell audit`                                                            | Answers from the saved documents, says their age, and lists a package without one as not checked.     |
| `bell audit --fix`                                                      | Plans from the saved documents and links the packages of the store.                                   |
| `bell capabilities`                                                     | Takes the toolchain and the image of the machine, and the state of each version as it was saved.      |
| `bell build`, `bell run`, `bell test`, `bell mutate --list`             | Use the stored compiler and the image where needed. These commands need no proof kit.                 |
| `bell check`, `bell prove`, `bell lint`, `bell strength`, `bell mutate` | Also need the proof kit.                                                                              |
| `bell fmt`                                                              | Takes the toolchain and the image of the machine, with the proof kit where the store holds it.        |
| `bell diff`                                                             | Takes the saved documents, the packages, the toolchains, and the image of the machine.                |
| `bell bisect`                                                           | Takes the same with the proof kit, for both lockfiles, and leaves out a missing version between them. |
| `bell docs`                                                             | [Builds the document](/docs/documenting#offline) from the store, so no function has a finding.        |
| `bell new`, `bell init`                                                 | Take the pin from the saved list, and write the project without one where no list is saved.           |
| `bell toolchain install`                                                | Pins a toolchain the store holds.                                                                     |
| `bell x`, `bell add -g`, `bell update -g`                               | Take a program this machine downloaded before. `bell fetch` brings none, since no lockfile names one. |
| `bell search`, `bell functions`                                         | End with `network-required`.                                                                          |
| `bell fetch`, `bell login`, `bell whoami`                               | End with `network-required`.                                                                          |
| `bell store ls`                                                         | Reads the stored copies and the links of the recorded projects.                                       |
| `bell store verify`                                                     | Ends with `network-required` because it compares packages with fresh copies.                          |
| `bell doctor --project`                                                 | Lists missing offline files. With `--build-only` it skips the proof kit.                              |
| `bell publish`, `bell unpublish`, `bell yank`, `bell unyank`            | End with `network-required`. `bell publish --dry-run` works, since it asks no registry.               |
| `bell deprecate`, `bell undeprecate`                                    | End with `network-required`.                                                                          |
| `bell advisory change`, `withdraw`, `ls`, `info`                        | End with `network-required`.                                                                          |
| `bell advisory file`, `bell add --allow-failed-proof`                   | End with `network-required`, or with `not-stored` where the document of the package is missing.       |
| `bell logout`                                                           | Deletes the token on this machine, but does not revoke it at the registry.                            |
| `bell ls`, `bell tree`, `bell why`, `bell pack`                         | Work as always, since they ask no registry.                                                           |

`bell add`, `bell update`, and `bell audit --fix` also [read what the changed packages may do](/docs/capabilities#the-warning-of-a-gained-capability), with the toolchain and the image of the machine. They download neither for it, with a network or without one, and go on where one is missing.

`bell update` compares the [contracts](/docs/installing#contracts-that-got-weaker) of what it moves with the documents of the registry alone, and the store keeps none of them. So offline it compares nothing and says so for each package. With [`--no-weaker-contracts`](/docs/installing#take-no-weaker-contract) every package then stays at its locked version, since nobody can tell whether a newer one is weaker. To compare two versions the store holds, run `bell diff --offline`.

After a `bell logout` offline, the token stays valid at the registry until it expires. To end it sooner, revoke it on the page `/account`.

Where `bell x` runs a program [in Docker](/docs/published-programs#in-docker), the machine has to hold the image too, which is the one of the compiler. A run of `bell x` with a network downloads it, and so does `bell fetch` in a project with a pin.

Offline, `bell` also leaves out its [look for a newer version](/docs/environment-variables#rattlebell_update_notice) of itself.

## In CI

The saved documents stand in the folder `store`, so [a cache of it](/docs/ci#caching-the-store) holds them too, and a job that restores it can install with `--offline`. For a build or a proof it needs the folder `compilers` as well.

Take it for a job without a network, not as the way to a faster install: a run online asks the registry whether a locked version was refused since, and one offline cannot.

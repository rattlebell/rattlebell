# Platform checker

This page explains how the registry checks a published version: the steps of a check, the answers it gives, what keeps a package away from the credentials, the network, and the result, what the image of the checker holds, and how you make the same check yourself.

The registry decides each [platform check](/docs/platform-checks) by a proof it makes itself, with `cargo-rattle`, the tool each compiler release of the Rattle Foundation carries. For each check it starts one container, and in it the platform checker. The checker is public source, in `apps/checker` of the repository [rattlebell/rattlebell](https://github.com/rattlebell/rattlebell), and the registry builds its image from that source with the `Dockerfile` beside it.

## What the checker does

The checker starts as root and makes the proof as the user `checker`. It starts no check unless the home of `checker` is a folder that belongs to root and that neither its group nor others can write to. Otherwise it ends with the event `checker-user-invalid` and the reason `home-unprotected` in its log, such as in an image that builds on this one and gives the home another owner. One check runs these steps:

1. It reads its settings from the environment of the container, and takes the toolchain of the compiler under check from the list of the registry. The check ends here, without an answer, when the registry lists no toolchain with a proof kit for that compiler.
2. It loads the check, from the registry or from [its assignment](#the-assignment-of-a-check). The check must be running and name the same package, version, and compiler. Then it loads what the registry lists of the version and of every version below it. The versions below are part of the check, each one exact.
3. It puts the toolchain in place: the build archive and the proof kit, unpacked into one folder that belongs to root. A folder the image was built with serves as it stands; otherwise both archives come from the storage of the registry, each compared with the integrity the registry lists.
4. It loads the tarball of every version from that storage and compares it with its integrity. As root, it opens none of them.
5. It starts itself again as `checker`, [without a network](#the-isolation). This second process unpacks the tarballs, reads each `rattlebell.json`, writes one project in which every package is a crate with its dependencies by path, and runs `cargo-rattle prove` on it, with a deadline that leaves room for the steps after it. Each [program](/docs/manifest#programs) and each [internal crate](/docs/manifest#internal-crates) of the version under check is a crate there too, and so are the internal crates that the main crate of a package below it uses. The tool gives its full verdict to a program alone, so each library of the version that none of its programs uses, an internal crate included, is proved below a small generated one that depends on it and does nothing else.
6. It kills every process of `checker`, by a command it starts as `checker` in the same way.
7. As root again, it reads the one line the second process printed as text nobody vouches for.
8. Where that line accepts the version, it stores the file the proof left of each program. It takes a regular file of the user `checker` alone, of at most 50 MB, and only one whose SHA-256 is that of the proof.
9. It stores one answer for the check, which lists the stored programs and names each one it could not store. Such a program changes no answer.

A check that is asked for it also stores [the files the proof built](#the-files-of-a-proof), which takes one more step before the proof and one more before the answer. A check that is handed [files of earlier proofs](#crates-from-an-earlier-proof) loads them right before the proof.

## The assignment of a check

Whoever starts a check can hand it an assignment, a JSON document behind a signed address, in two variables:

- `PLATFORM_CHECK_ASSIGNMENT_URL` holds the signed address.
- `PLATFORM_CHECK_ASSIGNMENT_INTEGRITY` holds the integrity of the document, the SHA-256 of its bytes in the form `sha256-<base64>`.

Without both, a check asks the registry for its run and proves every crate itself. One without the other, an empty or malformed value, and an address without `https` end the check before it starts, with the name of the missing or faulty variable in the log and never a value.

An assignment holds:

- **The run.** It names the package, the version, the compiler, and the exact version of every package below. The checker takes it in place of the one the registry lists, and does not ask the registry for that one.
- **The artifact entries of packages below the version**, each [stored by an earlier accepted check](#the-files-of-a-proof). An entry comes with its key, the size, the SHA-256, and a signed address of its document, and a signed address of each packed file. A package without an entry is absent.

The checker loads the assignment without a credential, follows no redirect, and reads at most 32 MiB. It compares the bytes with the integrity before it parses them. Where the assignment cannot be loaded, is too large, is not the one of the integrity, is malformed, or is of another version, another compiler, or a check that does not run, the check ends as `undecided`. The reason holds no address. The checker does not ask the registry for the run instead, since that could be another one by then.

## The files of a proof

A proof builds files for each crate, such as its compiled interface and its contracts. With the variable `PLATFORM_CHECK_SAVE_ARTIFACTS` set to `true`, the checker stores those of the version under check, together with a document that lists them, the artifact entry. Without the variable, a check stores none of them. Any other value ends the check before it starts, with the name of the variable in the log.

**Before the proof.** The checker starts itself as `checker` with the command `list-crates <job file>`, below the same network filter and with the same few variables as the proof, for at most 10 seconds. This process unpacks the tarballs into a temporary folder and prints one line: the crates of every package, each internal crate included, with what each depends on. Then the checker kills every process of `checker`. Where that fails, it starts no proof, and the check ends as `undecided`. Otherwise it makes the two folders `checker` writes to anew, also where the process failed or ran out of its time, so the proof finds the disk as it was before. With less than 90 seconds to the timeout of the check, it stores no entry and starts no such process for one.

As root, it computes the key of the entry from that list and from what it knows itself: the version and the integrity of every package, the compiler, the integrities of the toolchain, and the proof system. The list has to name each package of the check exactly once, with the version under check last. The key stands before the proof starts, so nothing the process of the proof prints or writes reaches it.

**After the proof.** Where the version is accepted, the checker packs the files of its main crate and of each internal crate, one after the other, and stores them. It takes a regular file of the user `checker` alone. The files of a package below belong to the check of that package, so it stores none of them. All of this has 5 minutes at most, ends 30 seconds before the timeout of the check at the latest, and does not start with less than 90 seconds to it.

**What a check stores, in this order.** Each object stands in the folder of the check:

1. `programs/<program>`, the file of each proved program.
2. `artifacts/<crate>.<kind>.zst`, each file of the entry, packed with zstd.
3. `artifacts/entry.json`, the entry: its key, all the key was computed from, and each file with its size and its SHA-256, plain and packed.
4. `result.json`, the answer. Its field `artifactEntry` names the SHA-256 and the size of `entry.json`.

**Where an entry fails.** A failed entry changes no answer. The one exception stands above: a process of `checker` that lives on after the list of the crates ends the check as `undecided`. Where the list of the crates fails or does not fit the check, what it left cannot be cleared, a file is missing or cannot be taken, a store fails, or the time runs out, the checker stores the answer without `artifactEntry` and logs why. Files it stored before the fault stay in the folder, and no answer names them.

## The answers

The checker reads the verdict of the tool, its exit status, and the record of what it proved. An output it does not know is never taken for an acceptance.

- `accepted`: the verdict is `proved`, and the programs and crates the tool recorded as proved are exactly those of the project. So the main crate, each program, and each internal crate of the version are proved, also an internal crate that nothing uses. The answer names each function of another language the packages declare, since the proof takes its contract on trust, and says where there may be more than it names.
- `refused`: a goal of the version stayed open, the compiler rejects its source, or a package below it was refused. The answer lists the first open goals, each with its function and its place, and counts all of them, or names the error or the package. A fault in `crates/` or `bins/` counts as such an error, and so does a package of its own there: a version that holds a `rattlebell.json` in `crates/<name>/` or `bins/<name>/` is refused, since that folder would otherwise look proved and is not. `bell publish` packs no such folder.
- `uncheckable`: the tool cannot judge the version, which is no fault found in it. The answer names the cause:
  - `setting-unsupported`, with the names of the settings: `axioms` and `unproved` for what the [proof](/docs/manifest#proof) of its `rattlebell.json` declares, `root` for a root file the tool does not know, `include` for a file the code includes and the proof cannot read, `language-feature` for valid code the proofs of the compiler do not support yet, and `global-allocator` for a library that sets an allocator of its own, since the program above it sets one too.
  - `foreign-call`, with the functions of another language its code calls.
  - `dependency-uncheckable`, with the package below it that is uncheckable.
- `undecided`: everything else, which is no finding about the version. The time ran out, the tool ended without a verdict or stopped at another package before it covered this one, the compiler met a limit or a fault of its own, the machine failed it, such as by a full disk, a step before the proof failed, or the proof took [crates from an earlier one](#which-answer-stands) and did not end as `accepted`.

What a `rattlebell.json` already says needs no proof, so a check whose packages declare axioms or unproved modules, or name an unknown root file, runs none.

These four are the answers of the checker. The fifth state of a check, `pending`, is that of a check that is queued or running; see [The states](/docs/platform-checks#the-states). There you also find which of them let an older answer stand.

Every answer carries its provenance: the integrity of the compiler and of both archives of the toolchain, the name of the proof system with the version of its method, and the version of `bell` in the same commit of the source. Root takes the integrities from the list of the registry, never from the process that read the package.

## What the log says

The checker prints its log to stdout, one JSON object per line, each with its `time`, the `runId` of the check, and its `event`. These tell how a check went:

- `step-ended` follows each step, `toolchain`, `tarballs`, `proof`, and, for an accepted version with programs, `programs`, with its `durationMs`. A check that is asked for [the files of its proof](#the-files-of-a-proof) has two more: `crates` before `proof`, and, for an accepted version whose entry has a key, `artifacts` after `programs`. One that is handed [entries of earlier proofs](#crates-from-an-earlier-proof) its tool can take has `crates` too, and then `entries`, in which it loads them.
- `entry-left-out` names a package below the version, its version, and [why its entry was left out](#what-is-left-out).
- `entry-hash-mismatch` stands in the place of `entry-left-out` where a file of the entry has another size or SHA-256. Root compared them itself while it loaded the entry.
- `entries-taken` names the packages whose entries the proof takes, and counts them. It stands before the proof, whatever its end.
- `built-crate-mismatch-reported` says that the process of the proof reported a file of an entry that unpacks to another one than its document names. This is the word of that process, which runs as `checker`, and root has not compared the file itself, so the line says nothing more. It stands beside `proof-discarded`.
- `proof-discarded` names the state and the cause of an answer that [does not stand](#which-answer-stands), since the proof took files of entries.
- `crate-list-stderr` carries each line the process that lists the crates printed to stderr, or the cause where it did not start.
- `prover-stderr` carries each line the process of the proof printed to stderr. Where the run stopped below the version, a line names each package it stopped at and why that one is undecided. Where a process of `checker` did not start, such as without its network filter, a line names the cause.
- `check-undecided` names the reason of an answer without a verdict. For a proof that took files of entries, `proof-discarded` stands in its place.
- `check-answered` names the state and the kind of its cause.
- `program-not-saved` names a proved program whose file the checker did not store, and why.
- `artifact-entry-not-saved` says why an accepted version that was to store the files of its proof has no entry. It stands once at most, and never for a version that is not accepted.

```json
{
  "time": "2026-12-26T00:34:01.486Z",
  "runId": "b0c1",
  "event": "step-ended",
  "step": "proof",
  "durationMs": 23637
}
```

The log of a [private package](#private-packages) says less.

## Private packages

The registry offers [private packages](/docs/publishing#private-packages) as a beta by invitation. To check one, the registry gives the checker a read token of the scope of the package, in the variable `PLATFORM_CHECK_READ_TOKEN`. The token alone makes a check private. An empty or malformed one, and one beside a name without a scope, ends the check before it starts, with the name of the variable in the log and never its value.

**What it reads, and where.** For the check and every package of that scope, the checker asks the routes for members first, with the token. Only where they answer `not-found` does it ask the public routes, and it takes no package there that another scope owns. It never asks the routes for members about a package outside the scope. The tarball of a private package comes from a signed address, which the checker asks the registry for and loads without the token. Where the storage refuses that address, it asks for one more, once. It follows no redirect with the token or with a signed address. The files of [an entry](#crates-from-an-earlier-proof) come from signed addresses as well, those its assignment holds, and never with a credential of the task, for a public package as for a private one. The proof and the form of the answer are those of a public package.

**What it logs.** The log names no package and quotes no line of source:

- `run-started` stands without the package, the compiler, and the timeout.
- `step-ended` names the step and its `durationMs`, as for a public package.
- `check-answered` and `result-saved` name the state alone.
- `toolchain-not-listed`, `result-not-saved`, `checker-user-invalid`, and `storage-unavailable` keep their reason, since such a check stores no answer that could say it.
- `artifact-entry-not-saved` stands without its reason, which could name a package.
- `entry-left-out`, `entry-hash-mismatch`, `built-crate-mismatch-reported`, and `proof-discarded` stand without any detail, and `entries-taken` gives the count alone.
- `crate-list-stderr`, `prover-stderr`, `check-undecided`, and `program-not-saved` are left out.

**What it records nowhere.** The reason of an answer without a verdict stands in the answer. These causes stand neither there nor in the log:

- What a process of `checker` printed to stderr: which package below the version stopped the run, and why; why such a process did not start; and the error by which the process of the proof failed. The answer says only how that process ended.
- What was under way when the time ran out. The answer says that it ran out, and the log shows the steps that ended.
- The cause and the reason of a check whose answer could not be stored. The log says why the answer was not stored.
- Why the file of a proved program was not stored. The answer names the program.
- Why the files of a proof were not stored. The log says that they were not.
- Which entry was left out, and why. The log says that one was, and by its event whether a file had another size or SHA-256.
- How a proof ended whose answer does not stand, since it took files of entries. The log says that it was discarded.

**What the proof never sees.** A process that reads the packages gets neither the token nor a signed address, that of the assignment and those in it included: not in its environment, its arguments, its input, or a file it can read.

## The isolation

Two boundaries stand between the checker and the package: the user ID and a network filter. The checker runs as root and reaches the network; what unpacks a tarball or a file of an entry, `cargo-rattle`, the compiler, and the prover run as `checker`, with the user ID 10001, and reach none. Root unpacks neither of the two: it compares each with its SHA-256 and leaves it packed. The user ID holds five things:

- **The credentials of the task.** They live in the environment of the checker alone, and so do the read token of a [private package](#private-packages) and the address of [the assignment](#the-assignment-of-a-check). The kernel lets no other user read the environment of a root process, and `checker` starts with a short list of variables: `PATH`, `HOME`, `USER`, `TMPDIR`, and `LANG`. No credential is written to a file or passed as an argument.
- **The place of the answer, of the programs, and of the files of the proof.** Only root writes them, and only after every process of `checker` is dead.
- **What root runs, and the toolchain.** The checker, Node.js, Python, and the toolchain belong to root, so nothing a check starts can change the compiler or the prover that judges it.
- **What a proof is handed.** The home of `checker` belongs to root, which the checker confirms before each check, and so do the tarballs, the job, and the packed files of the entries in it. `checker` can read them, and can neither change, rename, nor remove one. It can write to two folders there, `work` and `tmp`, which root makes for each check, and elsewhere in the image to the folders for temporary files alone.
- **The other checks.** Each check has a container of its own, so nothing one check leaves behind in it reaches another. What a check stores can serve a later one, as [Crates from an earlier proof](#crates-from-an-earlier-proof) describes.

The network filter leaves `checker` nothing but local sockets, those of the family `AF_UNIX`. The program `start-confined.py` of the image starts every process of `checker`: as root, it sets the filter, then becomes `checker`, and only then starts the command. It is a seccomp filter of the Linux kernel, for which the container needs no privilege. It holds for the command and all it starts, and none of them can take it off. It closes three ways out:

- **A socket of a network.** The kernel refuses to make a socket of any other family, for TCP, UDP, and raw sockets, over IPv4 and IPv6. Without one, no name can be looked up either.
- **A call the filter would not see.** The kernel ends a process that makes a system call of 32-bit x86 or of x32, which number their calls in another way. It refuses `io_uring`, which works on sockets without those calls, and `request_key`, which can have the kernel look up a name.
- **A socket somebody else opened.** The command starts with its three standard streams and no other open file. The kernel refuses `recvmsg`, `recvmmsg`, and `pidfd_getfd`, the calls that take over an open file of another process.

The proof needs none of what is refused. Where the filter cannot be set, the command does not start, and the check ends as `undecided`.

The filter does not cover these:

- **What the proof prints.** The log and the answer carry text a package can decide, such as that of a goal or an error, and they leave the container. So do the file of a proved program and the files of the proof. All of them can hold only what `checker` can read, and no credential is among that.
- **Local sockets.** A process of `checker` can connect to one that another process of the container opened. The checker opens none.
- **What the kernel tells of the network.** `checker` can read the addresses and the open connections of the container in `/proc/net`.

## Crates from an earlier proof

With [an assignment](#the-assignment-of-a-check), a check can take the files of packages below the version from the artifact entries of earlier accepted checks, in place of proving and building those packages once more. This saves time and nothing else: a package without an entry, and one whose entry is left out, is proved in the check itself.

### What root compares

The checker takes an entry only where its key is the one it computes itself. For that it has the crates of every package listed and computes the key of each package, as a check that stores [its own entry](#the-files-of-a-proof) does before the proof. For handed entries alone, the process that lists the crates has at most 10 seconds, and at most a tenth of the time that is left until 30 seconds before the timeout of the check.

Then root holds each entry against these, in this order:

1. The key of the entry is the computed one. The key covers the version and the integrity of the package and of every package below it, its crates, the compiler, the integrities of the toolchain, and the proof system. An entry with another key is left out before anything of it is loaded.
2. The document has the size and the SHA-256 the assignment names, and the inputs it lists give the same key.
3. It lists every file the proof needs, of the main crate of the package and of each internal crate that one uses, and the assignment has an address for each.
4. Each packed file has the size and the SHA-256 the document names.

The checker loads up to eight entries at once, for at most 3 minutes, and at most a tenth of the time that is left until 30 seconds before the timeout. All their files together, packed and unpacked, take at most half of the free disk.

### What is left out

An entry is left out, and its package proved in the check, for one of these reasons:

- The `cargo-rattle` of the toolchain takes no built crate. The checker hands crates to the one release it was written for, which it tells by its SHA-256.
- The check has no list of its crates, since the process that makes it failed or had no time.
- The entry has another key.
- A file could not be loaded.
- A file has another size or SHA-256.
- The document is none this checker reads, such as one of a newer format.
- A file the proof needs is missing.
- The files find no room on the disk.
- The time to load the entries ran out.

The first two hold for every entry of the check, each other one for the entry alone.

### What the proof does with them

The process of the proof unpacks the files into its work folder, as `checker`. It stops a file that grows past the size its document names, and compares the SHA-256 of each, once more where `cargo-rattle` takes it. A file that unpacks to another one ends the proof, before `cargo-rattle` starts.

`cargo-rattle` then proves the other crates, and ends with its verdict of the whole program. Every check makes that verdict over all crates together, those it took among them, and it refuses files that do not fit one another. The check of the version stores [its own files](#the-files-of-a-proof) as without entries.

The answer names the functions of other languages of the taken packages too. The proof lists them from the sources of each crate, as in a check without entries.

### Which answer stands

Of a proof that took files of an entry, only `accepted` stands. One of these files can be the cause of any other answer. So the checker discards such an answer, stores no program and no entry, and ends as `undecided`, always with the same reason: the proof took files of earlier proofs and did not end accepted, so the check has to be made without them. What the proof said stands in the log alone, and for a [private package](#private-packages) nowhere.

This gives a rule to whoever starts checks: **an `undecided` of a check that was handed entries is no answer yet. Make the check once more without entries, and the answer of that one stands.** A `refused` and an `uncheckable` stand as they are, since they only come from a proof that took nothing.

## What the container cannot rely on

A proof reads what the publisher wrote, and the authors of `cargo-rattle` leave sources written to deceive the tool [outside of what it defends against](https://github.com/rattle-foundation/rattle/blob/main/rattle/docs/THREAT_MODEL_DETAILS.md#the-adversary). The process that unpacks a package also reports its answer. So the isolation above is made to hold on its own: whatever a package gets the tool to do can touch the answer, the programs, and the files of the proof of that one check, but not the credentials of the task, the place of the answer, the toolchain, or the network. It rests on the Linux kernel, so a fault of the kernel can open it.

The files an accepted check stored can also serve the checks of the packages above it, and those then rely on that check too. So whoever relies on an acceptance relies, for each package [taken from an entry](#crates-from-an-earlier-proof), on three things beside the proof of the check itself:

- the accepted check of that package, which built its files from its sources;
- the registry, which took the files from that check alone, as those of exactly the inputs their key covers;
- the verdict of the whole program, which every check makes over all crates together. It shows only that the files fit one another, and refuses those that do not. That they were built from the sources of the package rests on the two above.

An accepted version proves what its contracts say, and says nothing on whether they say enough. Read the contracts of a package before you rely on them.

## What the image holds

The image builds from `apps/checker/Dockerfile`, on Debian 13 pinned by digest, for linux/amd64. It holds:

- the checker at `/opt/rattlebell/checker.mjs`, which the image starts through `tini` as root, and the executable of Node.js 24 that runs it;
- the program `/opt/rattlebell/start-confined.py`, which starts a command as `checker` below the network filter;
- the program `/opt/rattlebell/take-crates.py`, which starts `cargo-rattle` for a proof that takes [crates from an earlier one](#crates-from-an-earlier-proof);
- Python 3.13, which runs both programs and `cargo-rattle`, which needs Python 3.11 or later;
- the user `checker`, with the user ID and group ID 10001 and the home `/home/checker`, which belongs to root;
- `LICENSE` and `NOTICE` of rattlebell, the licence of Node.js as `LICENSE-node`, and the notices of the packages bundled into the checker as `THIRD-PARTY-NOTICES`, all in `/opt/rattlebell/`.

It holds no compiler, no `bell`, and no setuid or setgid binary.

The command `prepare-toolchain <compiler>` of the checker puts the toolchain of a compiler into an image that builds on this one, so no check has to download it. It takes the archives from the public routes of the registry, compares them with the integrities the registry lists, and needs no credential. The toolchain takes about 3.3 GB on the disk.

Build the image yourself at the root of the repository. The build needs neither the history of git nor a secret:

```sh
docker build --platform linux/amd64 --file apps/checker/Dockerfile --tag rattlebell-checker .
```

## Making the same check

You need neither the registry nor the image to make the proof of a check: the release of the Rattle Foundation makes it. It runs on Linux on x86-64 with AVX2, and needs Python 3.11 or later and 4 GB of free disk space. This example proves `bell_example_shout` 0.1.1 together with `bell_example_greeting` 0.1.1, the one package below it.

Download the release of the compiler the check names, and compare its files with their checksums:

```sh
curl -fLO https://github.com/rattle-foundation/rattle/releases/download/v0.1.0-preview.3/rattle-x86_64-linux.tar.xz
tar -xf rattle-x86_64-linux.tar.xz
(cd rattle-x86_64-linux && sha256sum --check --quiet SHA256SUMS)
```

Unpack the version and each version below it, at the exact versions of the check, into a folder of its name. These addresses serve public packages alone; the files of a private one stand in [the store](/docs/installing#the-store) after an install. Add a program that does nothing, which stands above the library:

```sh
mkdir -p project/bell_example_greeting project/bell_example_shout project/proof_root/src
curl -fsSL https://rattlebell.com/registry/tarballs/bell_example_greeting/0.1.1.tgz | tar -xz -C project/bell_example_greeting
curl -fsSL https://rattlebell.com/registry/tarballs/bell_example_shout/0.1.1.tgz | tar -xz -C project/bell_example_shout
echo 'fn main() {}' > project/proof_root/src/main.rt
```

Write `project/Rattle.json`, which names every crate with its folder and what it depends on:

```json
{
  "name": "bell_example_shout",
  "version": "0.1.1",
  "crates": {
    "bell_example_greeting": { "path": "bell_example_greeting", "deps": ["std"] },
    "bell_example_shout": { "path": "bell_example_shout", "deps": ["std", "bell_example_greeting"] },
    "proof_root": { "path": "proof_root", "deps": ["std", "bell_example_shout"] }
  }
}
```

A package whose root file is `src/main.rt` is a program itself, so leave `proof_root` out for it. Leave it out for a package with programs below `bins/` too, and add each of those as a crate, such as `serve` with the path `<package>/bins/serve`. Its `deps` are those of the package and, where that is a library, the package itself.

Add each [internal crate](/docs/manifest#internal-crates) of the version as a crate too, such as `acme__http___codec` with the path `acme__http/crates/codec`, and of a package below it those its main crate uses. The `deps` of every crate of a package also name the internal crates its sources name. An internal crate the main crate does not use has the package itself in its `deps` as well, where that is a library. One that no program uses needs `proof_root` above it, also where the package has programs.

Then prove the project, with the options the checker passes:

```sh
cd project
python3 -I ../rattle-x86_64-linux/cargo-rattle prove --no-unfold --no-values --offline \
  --compiler ../rattle-x86_64-linux --message-format json
```

The proof of this example takes about half a minute. Its last line on stdout gives the verdict:

```text
{"reason":"prove-finished","version":1,"verdict":"proved","exit_status":0,"goals":0,"errors":0,"message":null}
```

The tool names each open goal and each error in a line of its own before that one. The file `target/prove/record.json` lists under `programs` each program with the crates the verdict covers and, as `verdict`, the SHA-256 of its file in `target/prove/bin/`. It also holds `compiler_sha256`, the SHA-256 of the compiler, which the provenance of a check names as the integrity of the compiler. For an `accepted`, the crates must be all of your `Rattle.json`.

The checker hands the tool less of a package than its tarball holds: of each crate the folder `src`, and the `.antt` files of `specs`, `lemmas`, and `proofs`, without any file of Bazel. When the tool stops on another file of a package, delete that file and prove again.

### Comparing program files

Two proofs can both pass and produce different program files. A program can hold the full paths of its sources. For example, `ratwc` 0.1.0 built with Foundation 0.1.0-preview.4 holds the paths of `main.rt` and `lines.rt`. Changing one letter of the work folder changes both paths and the build ID.

To compare files, give each run a fresh container with the same paths inside it. The checker uses `/home/checker/work/proof/project` for the project and passes `--target-dir /home/checker/work/proof/target` to `cargo-rattle`. Compare the SHA-256 of each whole file in that target folder's `prove/bin/` with its `verdict` in `prove/record.json`, then compare the files from the two runs byte for byte.

# Platform checker

This page explains how the registry checks a published version: the steps of a check, the answers it gives, what keeps a package away from the credentials and the result, what the image of the checker holds, and how you make the same check yourself.

The registry decides each [platform check](/docs/platform-checks) by a proof it makes itself, with `cargo-rattle`, the tool each compiler release of the Rattle Foundation carries. For each check it starts one container, and in it the platform checker. The checker is public source, in `apps/checker` of the repository [rattlebell/rattlebell](https://github.com/rattlebell/rattlebell), and the registry builds its image from that source with the `Dockerfile` beside it.

## What the checker does

The checker starts as root and makes the proof as the user `checker`. One check runs these steps:

1. It reads its settings from the environment of the container, and takes the toolchain of the compiler under check from the list of the registry. The check ends here, without an answer, when the registry lists no toolchain with a [proof kit](/docs/toolchains#proof-kits) for that compiler.
2. It loads the check from the registry, which must be running and name the same package, version, and compiler, and then what the registry lists of the version and of every version below it. The versions below are part of the check, each one exact.
3. It puts the toolchain in place: the build archive and the proof kit, unpacked into one folder that belongs to root. A folder the image was built with serves as it stands; otherwise both archives come from the storage of the registry, each compared with the integrity the registry lists.
4. It loads the tarball of every version from that storage and compares it with its integrity. As root, it opens none of them.
5. It starts itself again as `checker`. This second process unpacks the tarballs, reads each `rattlebell.json`, writes one project in which every package is a crate with its dependencies by path, and runs `cargo-rattle prove` on it, with a deadline that leaves room for the steps after it. The tool gives its full verdict to a program alone, so a library is proved below a small generated program that depends on it and does nothing else.
6. As root again, it kills every process of `checker`.
7. It reads the one line the second process printed as text nobody vouches for, and stores one answer for the check.

## The answers

The checker reads the verdict of the tool, its exit status, and the record of what it proved. An output it does not know is never taken for an acceptance.

- `accepted`: the verdict is `proved`, and the crates the tool recorded as proved are exactly the crates of the project. The answer names each function of another language the packages declare, since the proof takes its contract on trust.
- `refused`: a goal of the version stayed open, the compiler rejects its source, or a package below it was refused. The answer lists the open goals, each with its function and its place, or names the error or the package.
- `uncheckable`: the tool cannot judge the version. Its [proof](/docs/manifest#proof) declares axioms or unproved modules, which the tool stops on, or its code calls a function of another language, or a package below it is uncheckable. The answer names the settings, the functions, or the package. What the sources already say needs no proof, so such a check ends in seconds.
- `undecided`: everything else. The time ran out, the tool ended without a verdict, or a step before the proof failed.

Every answer carries its provenance: the integrity of the compiler and of both archives of the toolchain, the name of the proof system with the version of its method, and the version of `bell` in the same commit of the source. Root takes the integrities from the list of the registry, never from the process that read the package.

The registry counts `undecided` and a check without an answer alike: an older answer stands; see [The states](/docs/platform-checks#the-states).

## What the log says

The checker prints its log to stdout, one JSON object per line, each with its `time`, the `runId` of the check, and its `event`. These tell how a check went:

- `step-ended` follows each step, `toolchain`, `tarballs`, and `proof`, with its `durationMs`.
- `prover-stderr` carries each line the process of the proof printed to stderr.
- `check-undecided` names the reason of an answer that is none.
- `check-answered` names the state and the kind of its cause.

```json
{
  "time": "2026-12-26T00:34:01.486Z",
  "runId": "b0c1",
  "event": "step-ended",
  "step": "proof",
  "durationMs": 23637
}
```

## The isolation

The boundary between the checker and the package is the user ID. The checker runs as root; what unpacks a tarball, `cargo-rattle`, the compiler, and the prover run as `checker`, with the user ID 10001. It holds four things:

- **The credentials of the task.** They live in the environment of the checker alone. The kernel lets no other user read the environment of a root process, and `checker` starts with a short list of variables: `PATH`, `HOME`, `USER`, `TMPDIR`, and `LANG`. No credential is written to a file or passed as an argument.
- **The place of the answer.** Only root writes the answer, and only after every process of `checker` is dead.
- **The toolchain.** It belongs to root, so nothing a check starts can change the compiler or the prover that judges it.
- **The other checks.** Each check has a container of its own, so nothing one check leaves behind reaches another.

## What the container cannot rely on

A proof reads what the publisher wrote, and the authors of `cargo-rattle` leave sources written to deceive the tool [outside of what it defends against](https://github.com/rattle-foundation/rattle/blob/main/rattle/docs/THREAT_MODEL_DETAILS.md#the-adversary). The process that unpacks a package also reports its answer, and the container reaches the network. So the isolation above is made to hold on its own: whatever a package gets the tool to do can touch the answer of that one check, but not the credentials of the task, the place of the answer, or the toolchain.

An accepted version proves what its contracts say, and says nothing on whether they say enough. Read the contracts of a package before you rely on them.

## What the image holds

The image builds from `apps/checker/Dockerfile`, on Debian 13 pinned by digest, for linux/amd64. It holds:

- the checker at `/opt/rattlebell/checker.mjs`, which the image starts through `tini` as root, and the executable of Node.js 24 that runs it;
- Python 3.13, since `cargo-rattle` needs Python 3.11 or later;
- the user `checker`, with the user ID and group ID 10001 and the home `/home/checker`;
- `LICENSE` and `NOTICE` of rattlebell, the licence of Node.js as `LICENSE-node`, and the notices of the packages bundled into the checker as `THIRD-PARTY-NOTICES`, all in `/opt/rattlebell/`.

It holds no compiler, no `bell`, and no setuid or setgid binary. The label `org.opencontainers.image.revision` names the commit it was built from, where the build was given one.

One command puts the toolchain of a compiler into the image while it is built, so no check has to download it. It takes the archives from the public routes of the registry, and needs no credential:

```dockerfile
RUN node /opt/rattlebell/checker.mjs prepare-toolchain rattle-foundation@0.1.0-preview.3@5e4eded2ac5599c3f13a62d70219694c4853e85e@x86_64-linux
```

The argument is the key of a compiler: its distribution, its version, its commit, and its target. The toolchain takes about 3.3 GB on the disk.

## Making the same check

With `bell`, make a project that pins the compiler of the check and lists the version under check, and each version below it, at its exact version. Then run `bell check`. It proves the project through the same code as the checker, `packages/proof-system`, with the same archives of the toolchain. See [Checking](/docs/checking).

Or build the image from the source, at the root of the repository. The build needs neither the history of git nor a secret:

```sh
git clone --depth 1 https://github.com/rattlebell/rattlebell
cd rattlebell
docker build --platform linux/amd64 --file apps/checker/Dockerfile --tag rattlebell-checker .
```

In that image, the command `prove <job file>` is the second process of a check, step 5 above. It asks no service and needs no credential: the job file names the tarballs, the folder of the toolchain, and the deadline, in the form `apps/checker/src/prover-job.ts` states, and the command prints its answer as one line of JSON. Start it as `checker`, with a toolchain `prepare-toolchain` put in place.

A check needs x86-64 with AVX2 and about 2 GB of memory. The proof of a small package takes about half a minute.

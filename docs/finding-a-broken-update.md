# Finding a broken update

This page explains how `bell bisect` finds the dependency, and the version of it, that broke the proof of a project, how long that takes, and what it cannot tell.

A project was proved. Then somebody ran `bell update`, several packages moved, and now [bell check](/docs/checking) refuses the project. `bell bisect` proves the project with other versions of these packages until it can name the package at fault, the first version that breaks the proof, and the command that goes back to the last one that does not.

## bell bisect

```sh
bell bisect --good <commit or lockfile> [--timeout <seconds>]
```

`--good` names the earlier [rattlebell.lock](/docs/lockfile), one the project was proved with:

- **A file**, by its path relative to the folder you are in. `bell` looks for a file first.
- **A commit**, by any name git takes for one, such as `HEAD~1`, a branch, or a tag. `bell` reads the `rattlebell.lock` that the folder of the project holds in that commit.

Without git, or outside a repository, name a file. When `--good` leads to no lockfile, the command ends with [earlier-lockfile-not-found](/docs/errors#bisect-errors).

The sources of the project stay as they are now, and only the versions of the packages move. So `bell bisect` answers one question: which update broke the project as it stands?

It changes no file of the project and nothing in git, and it does not run the way back itself. It proves a copy of the sources, and the line with the [number of proofs](#how-long-it-takes) says that the copy is complete. Leave the project as it is until that line stands; from then on, you can edit it while the command runs.

## Read the output

`town_crier` was proved with `greeting` 1.0.0. An update moved `greeting` to 1.3.0, `echoes` from 1.0.0 to 1.1.0, and `bells` from 1.0.0 to 1.0.1:

```sh
bell bisect --good HEAD~1
```

```text
  ✗ greeting 1.2.0 breaks the proof
    The last version that proves is greeting 1.1.0

  Not proved with greeting 1.2.0
    ✗ town_crier 1.0.0   refused, with 1 unproved goal
      src/lib.rt:8:5 in morning_volume: returns : ⟦result ≡ 2⟧ where result = echo_volume.result +
      1

    The proof ended there, before it decided 3 packages

  What changed from greeting 1.1.0 to 1.2.0
    ▲ Unknown: 1 change
      greeting::greeting_volume: clause ensures changed
        was: result ≡ 1
        now: result < 3
      The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what
      it had

    ▲ greeting 1.2.0 changes contracts of 1.1.0, and their texts do not tell what a caller loses
      Unchanged: 0 functions, 0 types

    This compares texts and proves nothing: whether a new clause implies the old one stays unknown
    Not compared: constants, statics, type aliases, traits, macros, what another crate declares,
    and the definitions a clause names

  The search stopped here and did not judge every other update: if bell check still refuses the
  project after the way back, one more bell bisect finds the next

  Next   bell add greeting@1.1.0   go back to the last version that proves
```

1. The first lines name the first version that breaks the proof and the last one that does not.
2. **Not proved with** lists the open goals, as `bell check` [shows them](/docs/checking#the-four-answers). Here `morning_volume` promises 2, one more than the volume of `greeting`.
3. **What changed** compares the two versions as [bell diff](/docs/comparing-contracts#read-the-output) does, with the contracts [from the same places](/docs/comparing-contracts#where-the-contracts-come-from). Here `greeting_volume` promised exactly 1, and now only a volume below 3, so `town_crier` can no longer rely on it.
4. **Next** is the way back: one call of `bell add` that pins the last version that proves.

Where the project does not list the package itself, the call makes it a direct dependency, and the output says so. It also lists what else the call moves. The call names further updates only where `bell` finds no call without them that brings the project back. Where `bell` finds no call at all, such as for a last good version that is [yanked](/docs/unpublishing#yanking), the output says why.

Instead of going back, you can stay at the new version and mend the proof of the project with [bell prove](/docs/proving).

`--verbose` also lists every set of versions that was tried, with its answer. The [plain form](/docs/commands#output) always does.

## How it searches

1. **Both ends.** It proves the project with the current versions, then with the earlier ones. The search goes on only when the first is refused and the second accepted.
2. **The package.** It moves half of the packages to their current version, proves, and halves again, until one package turns the answer.
3. **That package alone.** One proof with this package alone at its current version tells whether it breaks the project by itself. When it does not, it fails only together with another one, and the search looks for that one too.
4. **The version.** It halves the versions of the package between the earlier and the current one.

Packages that only fit together count as one package here. Between their earlier and their current versions, `bell` looks for sets of their versions that fit, each as near to the one before as it finds, and halves these sets. The output names the packages whose version differs between the last set that proves and the first that does not: one where a set tells it apart, else several together.

A package that moved can also be gone from the last set that proves, because no package there needs it, and come back with the package that breaks the proof. A package that is new in the project can come with it in the same way, and so can one that did not move. The output names such a package too, with the last version of it that a proof accepted. Where no proof without the package that breaks the proof accepted any version of it, the output says that it came into the project with the other one. `bell` offers no way back that leaves such a package at the version it came with. Where another update keeps the package in the project at that version, the way back takes that update back too, where `bell` finds one call of `bell add` that does both. When a proof accepted that same version of it without the package that breaks the proof, the output does not name it.

Where no versions fit together for a step, `bell` leaves the step out and never forces it. No set of versions is proved twice.

## How long it takes

Each step is a full proof of the project and its dependencies, as `bell check` makes it. For a large project that is minutes for each step, and a bisect can take an hour or more.

This is the largest number of proofs where one package is at fault, by how many packages moved and how many versions lie between the earlier and the current one:

| Packages that moved | No version between | 1 between | 4 between | 10 between |
| ------------------- | ------------------ | --------- | --------- | ---------- |
| 1                   | 2                  | 3         | 5         | 6          |
| 2                   | 4                  | 5         | 7         | 8          |
| 5                   | 6                  | 7         | 9         | 10         |
| 10                  | 7                  | 8         | 10        | 11         |
| 20                  | 8                  | 9         | 11        | 12         |
| 50                  | 9                  | 10        | 12        | 13         |

The package with the most versions between counts. Packages that only fit together count as one, with the sets of their versions that `bell` tries between. It takes more proofs where several packages fail only together, or where a proof gives no answer.

Before the first proof, `bell bisect` says this number for your project:

```text
▲ At most 7 proofs where one package is at fault; packages that fail only together, and proofs
  without an answer, add more.
```

The run above needed 6 of these 7 proofs, and took 91 seconds on an x86-64 Linux machine with 4 CPUs that held the toolchain already.

`--timeout <seconds>` bounds each proof, not the whole run. Without it, a proof runs until it ends.

Ctrl-C ends the run, also in the middle of a download, and shows the sets of versions it had tried by then. Before the first proof, there are none to show.

## Which versions it takes

`bell bisect` takes what [bell install](/docs/platform-checks#what-an-install-takes) takes: versions the platform accepted, held to their integrity and past the [minimum release age](/docs/dependencies#minimum-release-age), with its exception for the fix of an advisory and those `rattlebell.json` lists. As for an install, a version that one of the two lockfiles holds stays available when it was yanked.

- **An earlier version that cannot be taken any more**, such as one that was unpublished or that the platform refused since: the package starts at the first version after it that can, and the output names both with the reason. A package that only the earlier lockfile holds starts at any version that fits instead, and the output names it too.
- **A version between** that cannot be taken, such as a yanked one: it is left out. So is a version of packages that only fit together where `bell` finds no versions of the others that fit beside it, or where it cannot load what they depend on, and a version of a package that the last set that proves does not hold. When such a version lies between the last version that proves and the first that does not, the output names it with the reason, since the fault can have come with it.

A proof that ends [undecided or uncheckable](/docs/checking#the-four-answers) is no verdict, and neither is a download that failed. `bell bisect` steps over such a set of versions, and says so when that leaves the answer open. A timeout is never a finding.

## What it cannot tell

- **Whether another update is broken too.** The search stops at the first package it finds and does not judge every other one without it. When `bell check` still refuses the project after the way back, one more `bell bisect` finds the next.
- **Which of several packages is at fault, where no proof tells them apart.** Packages that only fit together can have to move in one step, and then no proof holds the new version of one without that of the others. The same holds for a package that comes into the project with another one.
- **Whether a test or a program broke.** It judges the proof alone.
- **Which commit of your project broke it.** It searches no commits. When the project is refused with the earlier versions too, the change lies in the project itself, and the output says so.

## Exit status

| Status | Outcome                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------ |
| `0`    | Nothing is broken: the project proves as it stands.                                                                |
| `1`    | The command ends with an error.                                                                                    |
| `2`    | It found the package, or the packages, that broke the proof.                                                       |
| `3`    | No answer: a proof it needs gave none, or the project is refused at the start without all of its earlier versions. |
| `4`    | The change lies in the project itself: it is refused with the earlier versions too, or no package moved.           |
| `130`  | Ctrl-C ended the run, which shows what it had tried.                                                               |

A proof gives no answer when it ends undecided or uncheckable, or when no versions fit together for it. The project is refused without all of its earlier versions when some of these cannot be taken any more, which does not say how it stood with them.

## The JSON result

With `--json`, the result holds every set of versions that was tried with its answer, and the `outcome` with a `kind`. [JSON output](/docs/json-output#what-a-bisect-finds) lists the fields. `ok` is `true` also when an update broke the project; it is `false` only for an error of the command.

## Offline

With [--offline](/docs/offline), `bell bisect` works when the store holds every version it needs. When one of the current or of the earlier versions is missing, it ends with `not-stored` and names each one. A missing version between them is left out as one without an answer, and named when it leaves the answer open. `bell fetch` loads only what the current `rattlebell.lock` names, so it does not bring the others.

## The machine

`bell bisect` runs where `bell check` does, in Docker too; see [Where the compiler runs](/docs/building#where-the-compiler-runs). It needs the pinned toolchain with its [proof kit](/docs/toolchains#proof-kits), and downloads what the store lacks. The project needs a `rattlebell.lock` that fits `rattlebell.json`, but no install.

## Where it keeps its files

It works in a new folder of the [package store](/docs/installing#the-store), and removes it at the end, also after Ctrl-C. The versions it downloaded stay in the store.

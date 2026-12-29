# Capabilities

This page explains how `bell capabilities` lists what each package of a project may do to your machine, when `bell add`, `bell update`, and `bell audit --fix` warn of a package that may do more than before, and what none of them catches.

## The three capabilities

The Rattle compiler knows of each function whether it is marked for input and output, called IO here, and whether its body is Rattle at all. `bell` makes three capabilities of that:

- **Any IO**: a function of the package may read and write files, use the network, start other programs, and everything else a program can do. The source marks such a function, or the whole package, as `unconfined`. The compiler does not say which kind of IO it is, so `bell` cannot tell a package that reads a file from one that opens a connection.
- **IO under a contract**: a function may do IO, and its contract has a clause named `io` that says which. Read the clause to learn what it allows: it can allow little, or everything.
- **Foreign code**: a function whose body does not stand in the Rattle sources of the package, such as one of a C library. The compiler sees its name and not what it does.

A capability is no fault. A package that fetches a page needs IO. One that formats a number does not, and there it is worth a look.

## bell capabilities

```sh
bell capabilities
```

Run it in a project after `bell install`. It lists the project first and then every package it depends on, also the indirect ones:

```text
app 0.1.0
├─ any IO: app::main in src/main.rt:3:1, and 2 more
├─ no foreign code
└─ through its dependencies
   ├─ any IO: http
   └─ foreign code: sqlite
http 2.1.0
├─ any IO: http::connect in src/client.rt:40:1, and 6 more
└─ no foreign code
json 1.4.0
├─ IO unknown: it is not proved, and only a proof finds IO that nothing marks
└─ no foreign code
sqlite 3.0.0
├─ foreign code: sqlite::sqlite3_open in src/lib.rt:8:3, and 12 more
└─ IO unknown: it holds foreign code, which can do anything
text 1.0.0
└─ no IO, no foreign code

The compiler never says whether a package reads the environment or starts threads
```

Each capability names the first function it comes from, private ones included, and counts the others. `--verbose` names every function, and so does the [plain form](/docs/commands#output). For a package with IO under a contract, `no other IO` or `other IO unknown` says what is known of the rest. The last line stands below every list; see [What this does not catch](#what-this-does-not-catch).

It needs the pinned toolchain, which it downloads when the store lacks it, and never its [proof kit](/docs/toolchains#proof-kits). It runs where [the compiler runs](/docs/building#where-the-compiler-runs), directly or in Docker. The compiler reads the sources and runs no code of a package; see [Security](/docs/security#building-and-proving-a-package) for what that means for a package you do not trust.

The command changes no file of the project. It exits with 0 whatever a package may do. With `--json`, the result holds every function; see [JSON output](/docs/json-output#what-a-package-may-do).

### Present, none, or unknown

Each capability of a package is in one of three states:

- **Present**: at least one function has it.
- **None**: no function has it. For IO, this holds only for a [proved](#what-counts-as-proved) package without foreign code.
- **Unknown**: nobody can tell, and the line says why.

The compiler takes a function that does IO without a mark, and only a proof refuses it. So a package that marks nothing and is not proved shows its IO as unknown, not as none. Foreign code needs no proof to be found: the compiler names each such function.

The reasons for unknown are:

- The compiler did not read the package.
- The package holds foreign code, which can do anything.
- The compiler could not read a contract the package inherits.
- The package is not proved.

When the compiler rejects the source of a package, that package and every one that depends on it stay unread, and the others are still read. Below the list, `bell` names each package it did not read, with the reason and the fix. It also names each one whose document did not load, so that nobody knows whether the registry accepted it.

### What counts as proved

For `bell capabilities`, a package is proved when one of these holds:

- The registry accepted its version for the compiler your project pins, together with the versions `rattlebell.lock` locks; see [Platform checks](/docs/platform-checks#versions-accepted-together).
- An earlier `bell check` or `bell prove` on this machine accepted these very sources. After an edit, this no longer holds until the next proof.

The [warning](#the-warning-of-a-gained-capability) counts the first alone.

### Through its dependencies

A package can call the functions of the packages below it. So `through its dependencies` lists what those may do, direct and indirect ones, apart from what the package does with functions of its own. Each line names the packages it comes from. Where one package has a capability and it is unknown for another, the line names the one that has it. The part is missing where no package below has a capability or an unknown one.

## The warning of a gained capability

`bell add`, `bell update`, and [bell audit --fix](/docs/installing#bell-audit---fix) compare what the changed packages may do with what they could do before. They read them after the download and before they write `rattlebell.json` and `rattlebell.lock`, and one line then names the packages that gained a capability, at most five of them. After the install, a block names every one:

```text
Gained a capability: 2 packages
json 1.4.0 → 1.5.0: any IO, by json::fetch in src/net.rt:3:1
http 2.1.0, new: any IO, by http::connect in src/client.rt:40:1, and 6 more
A capability is no fault. Look at the function before you trust the version; `bell capabilities --verbose` names each one
```

The warning refuses nothing and asks nothing: the command goes on and writes its files. The question of `bell audit --fix` comes before the download, so its plan does not hold the warning yet.

It comes once, with the change that brings the capability. `rattlebell.lock` does not record what a package may do, so no later install stops for it, not even a [frozen one](/docs/lockfile#frozen-lockfile) in CI.

A package gains a capability when it has one it did not have before, or when one that was none is unknown now. Where it was unknown before, the line says so. A new package had none before, so each capability it brings is a gain. IO under a contract is no gain for a package that may do any IO, before or after the change.

### Which packages are read

`bell` reads each package of the registry that is new, whose version or archive changed, or that stands above a package that changed. The last kind matters because a macro of a dependency writes functions into the package that calls it. So a package can gain a capability while its own version stays, and the warning then says `with other sources in or below it`.

A [path dependency](/docs/dependencies#path-dependencies) is not compared. `bell install` and `bell remove` read nothing.

### Not read

A reading that fails never ends the command; only Ctrl-C during it does, and then the command fails and writes neither `rattlebell.json` nor `rattlebell.lock`. The packages that were not read stand in a block of their own with the reason, and nobody knows whether they gained a capability:

```text
Could not read what 3 packages may do
http, json, text: The time of 20 seconds for reading the changed packages is over.
Fix: Run `bell capabilities`, which reads without a bound.
```

A package can stay unread for these reasons:

- The project pins no toolchain, or the toolchain is not on this machine. The three commands start the compiler only where it is there already, and download neither the toolchain nor the image of [Docker](/docs/building#build-in-docker) for it. On Windows, they also make no [copy of the toolchain for Docker](/docs/building#on-windows), which can take minutes; the first `bell capabilities` makes it.
- The machine cannot run the compiler, or Docker does not answer.
- The compiler rejects the source of the package or of one below it.
- The time is over. All readings of one command together have 20 seconds.

`bell` also downloads no earlier version to compare with. Where the store does not hold it, what it could do counts as unknown.

## What bell keeps

`bell` keeps what the compiler read of a package version in [the store](/docs/installing#the-store), and deletes it together with that version. The [warning](#the-warning-of-a-gained-capability) takes a kept reading without starting the compiler. It counts only for the same compiler and the same versions of everything below the package. The files of a path dependency can change at any time, so nothing is kept of it or of a package above it.

A kept reading never says whether the package is proved. `bell` finds that out anew on each run.

## What this does not catch

A list without a surprise does not make a package safe. These stay hidden:

- **Harm within a capability a package always had.** A package that could use the network before can send your files away in its next version, and no warning comes. Where only the `io` clause of a public function changed, [bell diff](/docs/comparing-contracts) shows the old text and the new one.
- **What foreign code does.** It can do anything, and neither the compiler nor a proof looks into it.
- **The environment and threads.** A function can read the environment variables, a token among them, or start a thread without any mark. The compiler says nothing about it, even for a proved package.
- **Code for another target.** Code that only another target compiles is not in the list.
- **IO that an unproved package does not mark.** `bell` shows the IO of such a package as unknown. It cannot tell you whether there is any.

See [Security](/docs/security#what-rattlebell-does-not-check) for what else rattlebell does not check.

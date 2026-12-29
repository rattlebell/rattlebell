# Windows

This page explains what `bell` does on Windows itself, the two ways to the compiler there, and how you get from an empty machine to a proved package without Docker.

## What runs on Windows itself

The commands that manage packages run on Windows itself, such as `bell new`, `bell add`, `bell install`, and `bell search`. [Install bell in PowerShell](/docs/install-the-cli#powershell) for them.

The commands that run the compiler need Linux, since the Rattle compiler is a program for Linux: [Where the compiler runs](/docs/building#where-the-compiler-runs) lists them, `bell build` and `bell check` among them. The [published programs](/docs/published-programs#where-a-program-runs) of `bell x` are for Linux too. On an x86-64 processor, two ways lead there:

- **Docker Desktop.** The `bell` of Windows runs the compiler and the programs in a container. [On Windows](/docs/building#on-windows) says what that needs, what differs, and what was run.
- **Linux in WSL2.** WSL2 runs Linux on the same machine, and a `bell` of its own runs there as on any other Linux, without Docker. The rest of this page is about this way.

Where the `bell` of Windows finds no Docker, it ends with `docker-not-found`, and the fix names both. On Windows on ARM, it ends with `host-unsupported`.

## The compiler in WSL2

You need [Windows 11, or Windows 10 of version 2004 or later](https://learn.microsoft.com/windows/wsl/install), on an x86-64 processor with AVX2. Without AVX2, `bell` ends with `host-unsupported` in WSL2 too and says so.

1. Install Ubuntu, in a PowerShell you start as administrator. Restart Windows when it asks for it. Ubuntu asks for a name and a password of your choice at its first start:

   ```powershell
   wsl --install -d Ubuntu-24.04
   ```

2. Open Ubuntu, with `wsl` or from the start menu. Install `bell` there, also where Windows has one, and start a new shell, which finds it:

   ```sh
   curl -fsSL https://rattlebell.com/install | sh
   exec bash --login
   ```

3. Create a package and prove it. The first proof downloads the compiler with its proof kit, about 3.3 GB on the disk:

   ```sh
   bell new my_thing
   cd my_thing
   bell check
   ```

From here on, everything in [Getting started](/docs/getting-started) holds as it does on Linux.

Take Ubuntu 24.04 or a newer one. The compiler needs Python 3.11 or later, which Ubuntu 24.04 brings with it, while the Python of Ubuntu 22.04 is 3.10. With that one, `bell` looks for Docker instead.

## Where to keep the project

A project can stand in the file system of Linux, such as in `~/my_thing`, or in that of Windows, which Linux sees below `/mnt/c`. Both work. The compiler and the proof work in the [store](/docs/installing#the-store) of `bell`, which stands in your home folder in Linux either way.

One project with two dependencies went through `bell new`, `bell add`, two builds, its tests, `bell run`, and three times `bell check`. All of it took 98 seconds in the file system of Linux and 103 seconds below `/mnt/c`.

Below `/mnt/c`, Linux shows every file as executable and as writable for all. A package takes nothing of that along, since `bell` gives each file it packs the same rights. The links in `.rattlebell/crates` lead to the store in Linux, and the `bell` of Windows has another one, so install and build a project from Linux alone.

## Files with the line ends of Windows

Git for Windows checks texts out with CRLF by default, and the prover refuses an AnTT file that has them:

```text
refused, since the compiler rejects its source at proofs/Lib.antt:1:44: carriage return (U+000D): use LF line endings
```

A Rattle file with CRLF builds and runs. A project of `bell new` holds a `.gitattributes` that keeps every text at LF, so its clones prove. To turn an older project to LF, follow **Line ends** in [On Windows](/docs/building#on-windows); its commands of Git are the same in Linux.

## The bell of Windows in Linux

WSL2 adds the `PATH` of Windows to the one of Linux. Where Windows has a `bell`, Ubuntu finds that one until it has its own. The install script names it and says that the new folder is not in your `PATH` yet. A new shell finds the new one first:

```sh
command -v bell
```

prints `/home/<your name>/.local/bin/bell`. A path below `/mnt/c` is the `bell` of Windows.

## Memory

WSL2 takes half the memory of Windows [by default](https://learn.microsoft.com/windows/wsl/wsl-config), so 4 GB on a machine with 8 GB. That was enough for the project above. A larger one can need more: write the limit to `.wslconfig` in your home folder in Windows, then run `wsl --shutdown` in PowerShell, so WSL2 starts anew with it:

```text
[wsl2]
memory=8GB
```

## A clock that is wrong

After a sleep of the machine, the clock in WSL2 can be behind. WSL2 sets it right by itself: a clock set 400 days behind was right again after a second. A command that runs before then ends with `registry-unreachable`, and the message says that a certificate is not valid by the clock of the machine. Run it again. Where `date` goes on showing a wrong time, start WSL2 anew from PowerShell:

```powershell
wsl --shutdown
```

## What was run

In December 2026, a Windows machine of GitHub went the way through WSL2 from the install to the proof: with a `bell` of Windows on the `PATH`, with the project in both places, with a clone that holds LF, which was accepted, with one that holds CRLF, which was refused, and with a clock set wrong. It ran Windows Server 2025 with WSL 3.0.5, Ubuntu 24.04, Python 3.12.3, and WSL2 held to 4 GB. [The same run](https://github.com/rattlebell/rattlebell/actions/workflows/wsl2.yml) starts again once a week.

Nobody has run these in WSL2 yet:

- a sleep of the machine, and the new start for a clock that stays wrong;
- `bell x` and `bell add -g`;
- Windows on ARM, where WSL2 runs a Linux for ARM;
- another Linux than Ubuntu 24.04.

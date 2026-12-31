# Install the CLI

This page shows how to install the command `bell` with curl, PowerShell, npm, pnpm, bun, Homebrew, mise, Scoop, or Nix, or as one file, and how to load its shell completion.

Every way installs the same releases, the ones npm holds, with the command `bell`, its short form `b`, and its long form `rattlebell`. All three run the same program.

## curl

On macOS or Linux, with neither Node.js nor npm on the machine:

```sh
curl -fsSL https://rattlebell.com/install | sh
```

The script needs no root and edits no startup file of your shell. It installs for your user alone:

- the npm package `rattlebell` and a Node.js of its own, into `~/.rattlebell/cli`, or `cli` in [RATTLEBELL_HOME](/docs/environment-variables#rattlebell_home);
- links to the three commands, into `~/.local/bin`, or the folder [RATTLEBELL_BIN_DIR](/docs/environment-variables#rattlebell_bin_dir) names. When that folder is not in your `PATH`, the script prints the line that adds it.

It checks Node.js against a SHA-256 the script pins, and the package against the integrity npm records for it, and unpacks neither before its check passed. A command of another install in the folder of the links is never replaced: the script stops and names it.

To install a certain version, name it:

```sh
curl -fsSL https://rattlebell.com/install | sh -s -- 0.5.0
```

The script lies in the [public repository](https://github.com/rattlebell/rattlebell/blob/main/apps/cli/install.sh), to read before you run it.

To uninstall, delete `~/.rattlebell/cli` and the three links.

## PowerShell

On Windows with an x86-64 processor, with neither Node.js nor npm on the machine, in Windows PowerShell or PowerShell 7:

```powershell
irm https://rattlebell.com/install.ps1 | iex
```

This is the way to take on Windows, since the commands it installs hand every argument on as PowerShell gave it; [npm on Windows](#npm-on-windows) says what the launchers of npm change. The commands that run the compiler need Docker, or Linux in WSL2 with a `bell` of its own; see [Windows](/docs/windows).

The script needs no administrator and changes no `PATH`. It installs for your user alone:

- the npm package `rattlebell` and a Node.js of its own, into `~\.rattlebell\cli`, or `cli` in [RATTLEBELL_HOME](/docs/environment-variables#rattlebell_home);
- the three commands `bell.exe`, `b.exe`, and `rattlebell.exe`, into `~\.local\bin`, or the folder [RATTLEBELL_BIN_DIR](/docs/environment-variables#rattlebell_bin_dir) names. When that folder is not in your `PATH`, the script says how to add it.

It makes the same checks as the script for macOS and Linux: Node.js against a SHA-256 the script pins, and the package against the integrity npm records for it, before it unpacks either. A command of another install in the folder of the commands is never replaced: the script stops and names it.

The three commands are one small program that starts `bell`. The script compiles it on your machine with the C# compiler Windows carries, so it bears no signature. A system that blocks unsigned programs, such as one with Smart App Control, blocks it: install with [npm](#npm-pnpm-or-bun) there.

To install a certain version, name it:

```powershell
& ([scriptblock]::Create((irm https://rattlebell.com/install.ps1))) 0.5.0
```

The script lies in the [public repository](https://github.com/rattlebell/rattlebell/blob/main/apps/cli/install.ps1), to read before you run it.

To uninstall, delete `~\.rattlebell\cli` and the three commands.

## npm, pnpm, or bun

The CLI is the npm package `rattlebell`. Install it globally with the package manager you use:

```sh
npm install --global rattlebell
```

```sh
pnpm add --global rattlebell
```

```sh
bun add --global rattlebell
```

The package needs Node.js 22.15 or newer, but does not run on Node.js 23.

### npm on Windows

On Windows, npm starts `bell` through launchers of its own, `bell.ps1` for PowerShell and `bell.cmd` for cmd. Mind them there, or install with [PowerShell](#powershell), which has none of the first three limits:

- PowerShell takes a bare `--` away, so write it in quotes: `bell run --bin serve '--' --port 8000`.
- Windows PowerShell refuses `bell.ps1` under its default execution policy.
- `bell.cmd`, called from PowerShell, loses the `^` of a range without a word, and `bell add` then takes another range than you wrote. Do not call it with such a range from PowerShell.
- In cmd, whatever the install, a range with `^` stands in double quotes: `bell add "@acme/strings@^2.1.0"`.

Windows PowerShell itself, whatever the install, drops an empty argument and the double quotes in one before any program gets them; PowerShell 7 hands both on.

## Homebrew

The CLI comes from the Homebrew tap [`homebrew-rattlebell`](https://github.com/rattlebell/homebrew-rattlebell), with the Node.js of Homebrew:

```sh
brew install rattlebell/rattlebell/rattlebell
```

## mise

From the first release after 0.12.0 on, [mise](https://mise.jdx.dev) installs the [standalone binary](#standalone-binary) of your system, on Linux, macOS, and Windows:

```sh
mise use --global "github:rattlebell/rattlebell[version_prefix=cli-v]"
```

`version_prefix` picks the releases of `bell`, since the repository also releases other files. mise takes a release once it is 24 hours old, unless you change its setting `minimum_release_age`, so `bell` may name a newer version a day before mise installs it.

A release can come without the files for macOS. On a Mac, mise then says that it finds none; install that release with curl or Homebrew.

## Scoop

From the first release after 0.12.0 on, [Scoop](https://scoop.sh) installs the [standalone binary](#standalone-binary) on Windows:

```powershell
scoop install https://raw.githubusercontent.com/rattlebell/rattlebell/main/packaging/scoop/rattlebell.json
```

## Nix

On Linux, and on macOS on Apple silicon, [Nix](https://nixos.org) starts `bell` without an install:

```sh
nix run github:rattlebell/rattlebell -- --version
```

Or install it into your profile:

```sh
nix profile add github:rattlebell/rattlebell
```

Both take the latest release from npm, with a Node.js of nixpkgs, and need the experimental features `nix-command` and `flakes` of Nix switched on. On an Intel Mac, which nixpkgs no longer supports, install `bell` another way.

## Standalone binary

Each [release on GitHub](https://github.com/rattlebell/rattlebell/releases/latest) after 0.12.0 holds `bell` as one file that needs no Node.js on the machine:

| System                 | File                      | Needs                                            |
| ---------------------- | ------------------------- | ------------------------------------------------ |
| Linux on x86-64        | `bell-linux-x64.tar.gz`   | glibc 2.28 or newer and libstdc++, so not Alpine |
| Linux on arm64         | `bell-linux-arm64.tar.gz` | glibc 2.28 or newer and libstdc++, so not Alpine |
| macOS on Apple silicon | `bell-macos-arm64.tar.gz` | macOS 13.5 or newer                              |
| macOS on Intel         | `bell-macos-x64.tar.gz`   | macOS 13.5 or newer                              |
| Windows on x86-64      | `bell-windows-x64.zip`    | Windows 10 or newer                              |

Download the file of your system and the list of the checksums, here for Linux on x86-64:

```sh
curl -fLO https://github.com/rattlebell/rattlebell/releases/latest/download/bell-linux-x64.tar.gz
curl -fLO https://github.com/rattlebell/rattlebell/releases/latest/download/SHA256SUMS
```

Check the archive before you unpack it, on macOS with `shasum --algorithm 256` in place of `sha256sum`:

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

On Windows, compare what `Get-FileHash bell-windows-x64.zip` prints in PowerShell with the line of the file in `SHA256SUMS`.

The [GitHub CLI](https://cli.github.com) also proves that the workflow of the public repository built the archive:

```sh
gh attestation verify bell-linux-x64.tar.gz --repo rattlebell/rattlebell
```

Then unpack it into a folder of its own, and add that folder to your `PATH`:

```sh
mkdir -p ~/.local/share/bell
tar -xzf bell-linux-x64.tar.gz -C ~/.local/share/bell
```

On Windows, `Expand-Archive bell-windows-x64.zip -DestinationPath $HOME\bell -Force` does it in PowerShell; `-Force` lets the same command replace an older `bell`.

The archive holds `bell`, the names `b` and `rattlebell`, which start the `bell` beside them, and the licences. On Windows, the two names are `.cmd` files, which lose a `^` as the [`bell.cmd` of npm](#npm-on-windows) does; `bell.exe` itself loses nothing.

No developer known to Apple or Microsoft signs the file, so the system may stop one that a browser downloaded:

- macOS refuses to open it. Once the checks above passed, run `xattr -d com.apple.quarantine bell` in its folder. A file downloaded with `curl` carries no such mark.
- Windows says that it protected your PC. Once the checks above passed, choose "More info", then "Run anyway".

To uninstall, delete the folder.

## Shell completion

`bell completion <shell>` prints a script that completes the commands of `bell` and the options of each in bash, zsh, or fish, for `bell` and `rattlebell` alike. Load it from the startup file of your shell: each new shell then completes the commands of the `bell` it runs, also after an update.

bash, in `~/.bashrc`:

```sh
eval "$(bell completion bash)"
```

zsh, in `~/.zshrc`, after the line that runs `compinit`; a `~/.zshrc` without one needs `autoload -U compinit && compinit` first:

```sh
eval "$(bell completion zsh)"
```

fish, in `~/.config/fish/config.fish`:

```sh
bell completion fish | source
```

Open a new shell, type `bell` and a space, and press Tab.

Try Tab after `bell toolchain ` for its subcommands, or after `bell add --path ` for folders. File options such as `bell add -g --from` complete file names.

For options with a fixed set of choices, Tab offers those values. Try `bell build --target `, `bell docs --format `, `bell audit --severity `, or `bell mutate --kind c` for `comparison`, `constant`, and `condition`.

In a project, `bell run` completes the scripts and programs of the project. A name they share appears once and runs the script. After `--release`, `--target`, or `--compiler`, Tab offers only the programs you can run by name with that option. Use `--bin` for a program that a script hides.

`bell run --package` completes the direct dependencies. The same package names appear with `bell remove`, `bell update`, `bell outdated`, `bell info`, and `bell docs`. Global commands skip these project names.

After `bell tree` and `bell why`, Tab also offers indirect dependencies. It follows the dependencies of the project through `rattlebell.lock`, skipping entries that no dependency reaches. With a missing or invalid lockfile it offers just the direct names.

After `bell build --bin`, `bell run --bin` and `bell test --bin`, Tab offers the programs of the project. Choosing a dependency with `bell run --package` leaves those local names out. After `bell test --test`, Tab offers test names such as `volume` for `tests/volume.rt` or `tests/volume/main.rt`.

The shell asks `bell completion --list` for names, one per line. Besides `scripts`, `packages`, `dependencies`, `programs`, and `tests`, it takes `run` for scripts and programs together, or `run-programs` for programs a script does not hide. Each reads the nearest manifest. Only `dependencies` reads the lockfile. The lists of programs and tests read entries under `bins/` and `tests/`. These calls run no script and make no registry request. A missing or invalid manifest gives an empty list.

## Check the install

```sh
bell --version
```

On a terminal, this prints the version and how this `bell` was installed, such as `installed with Homebrew` or `standalone binary`, where its folder shows that. In a pipe, it prints the version alone. On a terminal, it also asks npm on every call whether a newer one is out, which a line below the version then names.

## Look for problems with bell doctor

```sh
bell doctor
```

Run `bell doctor` to check the machine and the commands you keep with `bell add -g`. Each problem comes with a suggested fix.

- Can the Rattle compiler run on this machine or [in Docker](/docs/building#build-in-docker)? The answer applies to `bell build`, `bell check`, and `bell prove`.
- Can [published programs](/docs/published-programs#where-a-program-runs) run without a container? A [native build on a Mac](/docs/building#build-natively-on-a-mac) needs Apple silicon, Node.js for arm64, macOS 15 or later, and Python 3.11 or later.
- Does each command [still have its original file](/docs/published-programs#bell-ls--g)? Does your `PATH` find that command first?
- Does the command folder contain links that have lost their records? Even after you delete `~/.rattlebell`, these links can still take up names that `bell add -g` needs.

The command works offline. It leaves files alone and skips requests to the registry and npm. It can check the Python version and run `docker version` when the compiler needs Docker. It leaves a stopped Docker engine alone.

A problem gives exit status 1. Warnings alone give 0. For example, an Intel Mac can use Docker even though it cannot run a published program natively. Scripts can read the [JSON result](/docs/json-output#the-result-of-bell-doctor).

To check the nearest project too, run [`bell doctor --project`](/docs/offline#check-what-is-missing). It reads the manifest and lockfile, checks the store and lists the files missing for offline work. On a machine that uses Docker for the pinned compiler, it runs `docker image inspect` to check for the image. It never pulls the image or starts a container.

For an [offline install](/docs/offline#prepare-an-offline-install), run `bell doctor --project --packages-only`. It checks package documents and tarballs without checking the compiler, Docker or your installed programs.

If you only need to build and test, `bell doctor --project --build-only` checks the same files as [bell fetch --build-only](/docs/offline#prepare-for-offline-builds-and-tests).

To check the requirements for one compiler, give its target. This leaves out the checks of published programs and global commands. You can run it outside a project.

```sh
bell doctor --target aarch64-darwin
bell doctor --target x86_64-linux
```

The Mac target checks Apple silicon, an arm64 Node.js, macOS 15 or later and Python 3.11 or later. It never contacts Docker. The Linux target checks the usual native or Docker route. Neither command starts a compiler. Add [`--project`](/docs/offline#check-what-is-missing) to check the files for that target too.

If you have an [unpacked Mac compiler](/docs/building#with-a-compiler-from-a-folder), add `--compiler <folder>` to `bell doctor --target aarch64-darwin`. It checks the folder without starting any of its programs. With `--project`, the store check then covers only the files for a frozen offline install.

For release availability on a Mac, run `bell toolchain ls` online. On a machine with another processor, the first build tests whether Docker runs x86-64 programs. Errors that stop all commands, such as a broken credentials file, stop this one too.

Next, create your first project as [Getting started](/docs/getting-started) shows.

## Update

Update `bell` the way you installed it:

- curl: `curl -fsSL https://rattlebell.com/install | sh`
- PowerShell: `irm https://rattlebell.com/install.ps1 | iex`
- Homebrew: `brew upgrade rattlebell`
- npm: `npm install --global rattlebell`
- pnpm: `pnpm add --global rattlebell`
- bun: `bun add --global rattlebell`
- mise: `mise upgrade github:rattlebell/rattlebell`
- Scoop: `scoop update rattlebell`, or `scoop update --global rattlebell` for an install with `--global`
- Nix: `nix profile upgrade rattlebell`
- standalone binary: download the archive of the [latest release](https://github.com/rattlebell/rattlebell/releases/latest) and unpack it over the old one

When npm holds a newer version, `bell` names it now and then on a line of its own, with the command that updates your install, or the page to download the binary from; [RATTLEBELL_UPDATE_NOTICE](/docs/environment-variables#rattlebell_update_notice) says how often, and switches that off.

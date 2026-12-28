# Install the CLI

This page shows how to install the command `bell` with curl, PowerShell, Homebrew, npm, pnpm, or bun, and how to load its shell completion.

Every way installs the same release, the one npm holds, with the command `bell`, its short form `b`, and its long form `rattlebell`. All three run the same program.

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

This is the way to take on Windows, since the commands it installs hand every argument on as PowerShell gave it; [npm on Windows](#npm-on-windows) says what the other ways change.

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

## Homebrew

The CLI comes from the Homebrew tap [`homebrew-rattlebell`](https://github.com/rattlebell/homebrew-rattlebell), with the Node.js of Homebrew:

```sh
brew install rattlebell/rattlebell/rattlebell
```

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

## Check the install

```sh
bell --version
```

This prints the version, and asks npm on every call whether a newer one is out, which a line below the version then names.

Next, create your first project as [Getting started](/docs/getting-started) shows.

## Update

Update `bell` the way you installed it:

- curl: `curl -fsSL https://rattlebell.com/install | sh`
- PowerShell: `irm https://rattlebell.com/install.ps1 | iex`
- Homebrew: `brew upgrade rattlebell`
- npm: `npm install --global rattlebell`
- pnpm: `pnpm add --global rattlebell`
- bun: `bun add --global rattlebell`

When npm holds a newer version, `bell` names it now and then on a line of its own, with the command that updates your install; [RATTLEBELL_UPDATE_NOTICE](/docs/environment-variables#rattlebell_update_notice) says how often, and switches that off.

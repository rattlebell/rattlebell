# Install the CLI

This page shows how to install the command `bell` through npm, pnpm, bun, or Homebrew, and how to load its shell completion.

npm, pnpm, and bun install the CLI today. Homebrew does not yet: its tap is not published.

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

The package installs the command `bell` and its long form `rattlebell`. Both run the same program.

## Homebrew

The CLI comes from the Homebrew tap `homebrew-rattlebell`:

```sh
brew install <organization>/rattlebell/rattlebell
```

This command does not work yet: the tap is not published while the GitHub organization that holds it is not named, and `<organization>` is a placeholder for that organization.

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

```sh
npm install --global rattlebell
```

With pnpm, run `pnpm add --global rattlebell`; with bun, `bun add --global rattlebell`. When npm holds a newer version, `bell` names it now and then on a line of its own; [RATTLEBELL_UPDATE_NOTICE](/docs/environment-variables#rattlebell_update_notice) says how often, and switches that off.

# Getting started

This page explains what rattlebell is and walks through a first project, from `bell new` to `bell publish`.

rattlebell is a security-first package manager and registry for the language Rattle. Its command line is `bell`, and its registry is `https://rattlebell.com`. What security-first covers, and what it does not, is gathered in [Security](/docs/security).

## What you need

The commands that manage packages run wherever `bell` does, on Windows too. Those that run the toolchain of a project, such as `bell build`, need x86-64 Linux with AVX2 and Python 3.11 or later, or else Docker; [Where the compiler runs](/docs/building#where-the-compiler-runs) lists them. On a Mac with Apple silicon, `bell build` and `bell run` can also do without Docker; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac). On Windows on x86-64, Docker needs [its WSL2 engine and Linux containers](/docs/building#on-windows); on Windows on ARM, the compiler does not run. [Windows](/docs/windows) leads from an empty machine to a proved package, also without Docker.

You install no compiler yourself: `bell` downloads the release your project pins when a command such as `bell build` first needs it.

To run a program someone published, such as `ratwc`, you need neither a project nor a compiler: `bell x ratwc notes.txt` downloads the file the platform proved and starts it, on a Mac and on Windows in Docker. On x86-64 Linux and on a Mac with Apple silicon, `bell add -g ratwc` keeps it as the command `ratwc`. See [Published programs](/docs/published-programs).

## A first project

New to Rattle? In [Rattle basics](/docs/rattle-basics) you write a small library and see how a function that returns the wrong number can still pass a proof.

1. [Install the CLI](/docs/install-the-cli), which gives you the command `bell`.
2. Create the project with `bell new my_thing`, and go to its folder with `cd my_thing`. It is a library with all it needs to run; `bell new --bin my_thing` creates a program. In a folder that stands already, `bell init` does the same. See [Starting a project](/docs/starting-a-project). For a package that another Rattle tool builds today, `bell init --from` takes over its project file; see [Moving to rattlebell](/docs/moving-to-rattlebell).
3. Get the verdict on the project with `bell check`, which accepts it as it stands. The first proof downloads the compiler and its proof kit and names the size before it starts. See [Checking](/docs/checking).
4. Write your code in the root file of the package, `src/lib.rt`, which holds a function with a contract:

   ```text
   pub fn double(number: u8) -> u8
       requires { number < 128 }
       ensures { result ≡ number + number }
   {
       number + number
   }
   ```

5. See the open goals with `bell prove` while you work. `proofs/Lib.antt` sets a tactic that tries every goal, so you write only the proofs it does not find. See [Proving](/docs/proving).
6. Add a dependency with `bell add <name>`, which writes it to `rattlebell.json`, installs it, and locks it in `rattlebell.lock`. See [Dependencies](/docs/dependencies) and [Lockfile](/docs/lockfile). After a pull, `bell install` installs what the project locks; see [Installing](/docs/installing). `bell docs <name>` shows what the package offers; see [Documenting](/docs/documenting).
7. Build the project and its dependencies with `bell build`, and a program for production with `bell build --release`. See [Building](/docs/building). In a project whose root file is `src/main.rt`, `bell run` also starts the program; see [Running](/docs/running). `bell test` runs your tests, which try the code on the inputs they name; see [Testing](/docs/testing).
8. Log in to the registry with `bell login`. See [Logging in](/docs/logging-in).
9. Run `bell check` once more, and publish the package with `bell publish`. See [Publishing](/docs/publishing).

```sh
bell new my_thing
cd my_thing
bell check
bell prove
bell add file_path
bell build
bell login
bell check
bell publish
```

For a program you want others to run with `bell x`, follow [Publish a command](/docs/publishing#publish-a-command). Every command with its options is listed in [Commands](/docs/commands).

## For AI agents

These docs are also served as one plain text index at [/llms.txt](/llms.txt), and as the agent skill `rattlebell` at [/skills/rattlebell/SKILL.md](/skills/rattlebell/SKILL.md). Every error of `bell` carries a ready prompt that names the fix; see [Errors](/docs/errors). With `--json`, a command prints its events and its outcome as JSON for a script or an agent to read; see [JSON output](/docs/json-output).

### The plugin for Claude Code

In Claude Code, two commands add the marketplace of rattlebell and install its plugin:

```text
/plugin marketplace add rattlebell/rattlebell
/plugin install rattlebell@rattlebell
```

The plugin brings two things:

- the skill `rattlebell`, with which the agent drives `bell`: it starts a project, adds and installs packages, builds, proves, and checks. It publishes nothing, logs in nowhere, and passes no `--unsafe` and no `--allow-failed-proof` unless you ask for exactly that;
- the MCP server of the registry, whose tools find a package and show its versions, its README, its files, and its score.

This skill is another text than the one served at `/skills/rattlebell/SKILL.md`: it is short, links these docs, and comes with the plugin alone. An agent needs one of the two.

The plugin installs no `bell`; see [Install the CLI](/docs/install-the-cli). While it is on, Claude Code connects to the server of the registry. It holds no hook, and nothing else of it runs on its own.

Claude Code does not update the plugin by itself, since it updates by default only the marketplaces of its maker. To take a new version, run `/plugin marketplace update rattlebell`, or turn on auto-update for the marketplace: open `/plugin`, go to Marketplaces, and choose `rattlebell`.

### The MCP server

Any other agent that speaks MCP takes the server by its address, `https://rattlebell.com/mcp`, over Streamable HTTP. It only reads, and it needs no login and no key.

### The MCP server of your project

The server above knows what is published, and nothing of your project. `bell mcp` does: a client starts it on your machine, and its tools show an agent the contracts and the open goals of the project, prove and check it, and add a package. See [MCP server](/docs/mcp).

# Getting started

This page explains what rattlebell is and walks through a first project, from `bell init` to `bell publish`.

rattlebell is a security-first package manager and registry for the language Rattle. Its command line is `bell`, and its registry is `https://rattlebell.com`. What security-first covers, and what it does not, is gathered in [Security](/docs/security).

## What you need

The commands that manage packages run wherever `bell` does, on Windows too. `bell build`, `bell run`, `bell check`, and `bell prove` run the Rattle compiler, which needs x86-64 Linux with AVX2 and Python 3.11 or later, or else Docker; see [Where the compiler runs](/docs/building#where-the-compiler-runs). On a Mac with Apple silicon, `bell build` and `bell run` can also do without Docker; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac). On Windows itself the compiler does not run. Linux in WSL2 may run it, but nobody has tested that yet.

You install no compiler yourself: `bell` downloads the release your project pins when a command such as `bell build` first needs it.

To run a program someone published, such as `ratwc`, you need neither a project nor a compiler: `bell x ratwc notes.txt` downloads the file the platform proved and starts it, and `bell add -g ratwc` keeps it as the command `ratwc`. See [Published programs](/docs/published-programs).

## A first project

1. [Install the CLI](/docs/install-the-cli), which gives you the command `bell`.
2. Create `rattlebell.json` with `bell init` in the folder of your project, whose name becomes the name of the package. It pins the newest release of the Rattle compiler. See [Manifest](/docs/manifest).
3. Write the root file of the package, `src/lib.rt`, such as this function with a contract:

   ```text
   pub fn answer() -> u8
       ensures { result ≡ 42 }
   {
       42
   }
   ```

4. Add a dependency with `bell add <name>`, which writes it to `rattlebell.json` and installs it. See [Dependencies](/docs/dependencies).
5. Resolve all dependencies, write `rattlebell.lock`, and link each package into the project with `bell install`. A project without a dependency needs it too, since the lockfile holds the hashes of the compiler. See [Installing](/docs/installing) and [Lockfile](/docs/lockfile).
6. Build the project and its dependencies with `bell build`, and a program for production with `bell build --release`. See [Building](/docs/building). In a project whose root file is `src/main.rt`, `bell run` also starts the program; see [Running](/docs/running).
7. Prove the contract with `bell prove --default-tactic`. It writes `proofs/Lib.antt`, which sets a tactic that tries every goal; without it, the goal of the contract above stays open. The first proof downloads the proof kit of the compiler and names its size before it starts. See [Proving](/docs/proving).
8. Get the verdict on the project and its dependencies with `bell check`, which now accepts each package. See [Checking](/docs/checking).
9. Log in to the registry with `bell login`. See [Logging in](/docs/logging-in).
10. Publish the package with `bell publish`. See [Publishing](/docs/publishing).

```sh
bell init
bell add file_path
bell install
bell build
bell prove --default-tactic
bell check
bell login
bell publish
```

Every command with its options is listed in [Commands](/docs/commands).

## For AI agents

These docs are also served as one plain text index at [/llms.txt](/llms.txt), and as the agent skill `rattlebell` at [/skills/rattlebell/SKILL.md](/skills/rattlebell/SKILL.md). Every error of `bell` carries a ready prompt that names the fix; see [Errors](/docs/errors). With `--json`, every command prints its events and its outcome as JSON for a script or an agent to read; see [JSON output](/docs/json-output).

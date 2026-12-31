# MCP server

This page explains how `bell mcp` lets an AI agent work on your project: how to set it up in a client, what its tools do, and what it never does.

`bell mcp` is a server for the [Model Context Protocol](https://modelcontextprotocol.io). A client such as Claude Code starts it on your machine and speaks with it over stdin and stdout. Its tools read your project, prove and check it, and can add a package to it.

## Two servers

The registry has an MCP server of its own, `https://rattlebell.com/mcp`. The two share no tool, so an agent can have both:

- **`bell mcp`**, on your machine, answers for your project: its manifest, its locked packages and their contracts, its open goals, its check, and why a package is there. It sees what no registry can, such as a proof that fails here. It also searches the functions of every public package by their contracts.
- **`https://rattlebell.com/mcp`** answers for public packages: search, README, files, and score. See [For AI agents](/docs/getting-started#the-mcp-server).

## Set it up

You need [bell](/docs/install-the-cli) on the `PATH` of the client. The server works on the project of the folder it starts in, or of the folder `--folder` names:

```sh
bell mcp [--folder <path>]
```

A call can name another folder, but only one inside that folder. So in a repository with several projects, start the server at its root, and the agent picks a project by the `folder` of a call.

### Claude Code

In the folder of the project:

```sh
claude mcp add bell -- bell mcp
```

With `--scope project` before the name, Claude Code writes the server into `.mcp.json`, so everyone who works on the project gets it. See [the docs of Claude Code](https://code.claude.com/docs/en/mcp).

### Cursor

Write `.cursor/mcp.json` in the project:

```json
{
  "mcpServers": {
    "bell": {
      "type": "stdio",
      "command": "bell",
      "args": ["mcp", "--folder", "${workspaceFolder}"]
    }
  }
}
```

`--folder` stands there because the docs of Cursor do not say in which folder a server starts. See [the docs of Cursor](https://cursor.com/docs/context/mcp).

### VS Code

Write `.mcp.json` at the root of the workspace:

```json
{
  "mcpServers": {
    "bell": {
      "type": "stdio",
      "command": "bell",
      "args": ["mcp"],
      "cwd": ".",
      "tools": ["*"],
      "timeout": 1800000
    }
  }
}
```

`tools` has to stand there and offers every tool, and `cwd` starts the server at the root of the workspace. `timeout` is in milliseconds. Without it, a call ends after 30 seconds without a sign of progress, and after 5 minutes in any case, which is less than a first proof can take. Claude Code reads the same file, so one entry serves both. See [the docs of VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) and [the fields of a server in the docs of Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference).

### Any other client

A client that starts an MCP server over stdio takes the command `bell` with the argument `mcp`. Three settings matter:

- **The folder.** Where the client starts a server in another folder than the project, add `--folder` and the absolute path of the project.
- **The time limit of a call.** A proof takes from seconds to minutes, and the first one also downloads the toolchain. Allow 30 minutes where the client has a limit.
- **The variables.** Some clients hand a server few variables of your shell. Name each one it needs in the `env` of the server: one that [`bell` reads](/docs/environment-variables), such as `RATTLEBELL_HOME`, or one your network needs, such as `HTTPS_PROXY`. Write no token into a file you commit, such as `.mcp.json`; to read private packages, a `bell login` on the machine is enough.

## The tools

| Tool                    | What it answers                                                                                                   | Command behind it                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `get_project`           | The manifest, the locked packages, the toolchain, and whether the project is ready to prove, or what it lacks     | [bell tree](/docs/dependencies#the-whole-tree)                                    |
| `get_contracts`         | The contracts of the project or of a locked package, narrowed by a `path`                                         | [bell docs](/docs/documenting)                                                    |
| `get_contract_coverage` | Public functions with no clauses or with incomplete inheritance, and counts for the whole selection               | [bell docs --contract-coverage](/docs/documenting#check-contract-coverage)        |
| `prove`                 | The open goals, each with its facts and, where there is one, a proof text to paste; with `function`, those of one | [bell prove](/docs/proving)                                                       |
| `check`                 | The verdict on every package, from an empty folder                                                                | [bell check](/docs/checking)                                                      |
| `check_sources`         | Source errors and their locations for a project or a single program                                               | [bell build --check](/docs/building#check-the-sources-without-building-a-program) |
| `lint`                  | Contract and code lints with locations and suggestions                                                            | [bell lint](/docs/linting)                                                        |
| `measure_strength`      | Whether a public contract determines the outcome for each input                                                   | [bell strength](/docs/contract-strength)                                          |
| `list_mutations`        | Proposed edits for testing the contracts of the project, without trying them                                      | [bell mutate --list](/docs/mutating#preview-the-changes)                          |
| `search_functions`      | Functions of public packages, found by their contracts, names, and types                                          | [bell functions](/docs/finding-packages#bell-functions)                           |
| `why_package`           | The chains that bring a package into the graph                                                                    | [bell why](/docs/dependencies#why-a-package-is-in-the-graph)                      |
| `get_capabilities`      | What the packages may do, such as any IO                                                                          | [bell capabilities](/docs/capabilities)                                           |
| `audit`                 | The advisories and the yanked versions that reach the project                                                     | [bell audit](/docs/installing#bell-audit)                                         |
| `add_package`           | What it added to the manifest, locked, and installed; the one tool that changes the project                       | [bell add](/docs/dependencies#declaring-a-dependency)                             |

What a tool answers comes from the [`--json` result](/docs/json-output) of its command, and a field it takes over keeps its name. Each result holds at most one long list, so `prove` and `check` answer the packages of that result as `answers`: one entry for each open goal, and one for each package without one. An error is the error of `bell`, with its [code and its fix](/docs/errors).

- **`folder`**, on each tool, picks a project inside the folder of the server.
- **`program`**, on `check_sources`, picks one program by its name in [bell run --list](/docs/running#listing-scripts-and-programs). Leave it out for the whole project. Set `release` to `true` for the release build.
- **`group`**, on `lint`, selects `contract` for lints of a contract, `denied` for code lints the project raises to errors, or `code` for other code warnings. Leave it out for all three.
- **`limit`** on `why_package` bounds the search before pagination. For example, `limit: 5` asks for the first five chains. `hasMore` says whether the graph holds further chains beyond that limit. Raise the limit to see them. Use `start` to page through the chains within the limit. Omit `shortest` when setting a limit.
- **`shortest`**, set to `true` on `why_package`, asks for one shortest chain. This is the first chain [`bell why`](/docs/dependencies#why-a-package-is-in-the-graph) lists.
- **`start`**, on each tool with a list, is the number of entries to skip. Each call of `prove` and `check` proves again, so naming a `function` is faster than reading on.
- **`selector`**, on `list_mutations`, takes a function path, the end of one, or a file ending in `.rt` or `.rs` relative to the folder of the call. **`kinds`** takes a list of [kinds of changes](/docs/mutating#what-it-changes). Omit both to list all proposals.
- **`function`**, on `measure_strength`, names a public function or a method such as `Buffer::read`. Leave it out for every supported public function in the project. Set `timeoutSeconds` to limit the compiler run.
- **`function`**, of `prove`, is the name a goal gives its function, such as `Point-scale` for `geometry::Point::scale`. The whole project is proved all the same.
- **`package`** is one of `rattlebell.lock`, or for most tools the project itself. For any other, a tool ends with `not-in-graph` before it runs anything. `add_package` alone takes a new one, by the rules below.

### Check sources while editing

Save the files and call `check_sources`, for example with `{ "program": "serve" }`. This needs only the compiler and leaves earlier programs in place. A clean result has `errorCount` zero. For the proof verdict, call `check`.

A compiler rejection is a result with an `errors` list. Each entry has a `crateName`, a `place` and a message under `untrusted`. The path starts at the folder of that package. Only a place whose `crateName` matches `projectName` points into the project itself. A finding for a whole crate has a null place. A missing program or a compiler that cannot start is an error of the call.

### Read lints

Call `lint` after saving, for example with `{ "group": "contract" }`. The list holds the matching lints in compiler order. A place is relative to the project folder. Look under `untrusted` for the message and any suggestion. If the compiler rejects a source, the call fails with `build-failed`.

The `counts` for all three groups and the `exitStatus` cover the whole project, even when the group you asked for has no findings. As for [bell lint](/docs/linting), a contract lint or a denied lint gives 2, code warnings alone give 3, and no lints give 0. Each page runs the compiler again. The tool writes no report.

### Find gaps in public contracts

Call `get_contract_coverage` for the project or pass the same `package` and `path` as for `get_contracts`. For example, `{ "package": "@acme/http", "path": "codec" }` checks the selected declarations of the locked version. The answer counts public functions in `coverage` and lists each gap with its location. Call `get_contracts` with that path to read the declaration.

The counts and `exitStatus` cover the whole selection on every page. As with [`bell docs --contract-coverage --fail-on-missing`](/docs/documenting#check-contract-coverage), a known omission gives 2. In its absence, unreadable inheritance or an empty selection of public functions gives 3. Only a nonempty selection with a clause on every function gives 0. All three are successful calls. A clause can be inherited. It can still be weak or unproved.

### Measure a contract

Call `measure_strength` with `{ "function": "positive" }` to ask what a caller can rely on. The tool uses the proof kit. A `fixed` contract permits at most one outcome for each input. A caller may still need a guarantee that the function returns. For a `loose` contract, look under `untrusted.witness` for the inputs and the two outcomes. For an `open` question, see `untrusted.reason`. A timeout ends the call without a result.

The `counts` and `exitStatus` cover all matching functions before paging. As with [bell strength --fail-on-loose](/docs/contract-strength#exit-status), an unmarked loose contract gives 2. Otherwise an open question or an empty result gives 3. The status is 0 when the compiler checked at least one function and all were fixed or deliberately loose. A function with an intentional choice has `isMarkedLoose` set and carries the author's explanation in `untrusted.markedLoose`. Use `check` to verify the implementation.

### Preview changes to a function

Call `list_mutations` with `{ "selector": "codec::encode", "kinds": ["comparison", "condition"] }` to find comparisons and conditions that a mutation run could change. This needs the compiler alone. It never writes an edit into the project or tries a proof.

Each entry in `mutants` names the function, kind and place. The original source and suggested replacement are under `untrusted`. The `availableCount` covers every page. The `unmutatedFunctionCount` counts selected functions for which `bell` generated no change of any kind. Use [`bell mutate`](/docs/mutating) to find which changes survive.

### Find a published function

Call `search_functions` before you write a function that may exist, for example with `{ "query": "closest", "returns": "Option<usize>" }`. `query`, `takes`, `returns`, and `within` ask as the words and the options of [bell functions](/docs/finding-packages#bell-functions) do, and one of the first three has to stand there. The answer comes from the registry, so it needs a network, but no compiler.

Each entry in `functions` names the function, its package, and the `standing` of its contract, `none`, `proved`, `declared`, or `on-trust`. The signature, the comment, and up to three of its `clauseCount` clauses are under `untrusted`. The tool answers the 20 closest matches, and each call is one of the 60 searches a minute the registry allows an address. Where `hasMoreFunctions` is `true`, add a word or a type, or set `within` to `clause`.

The search [compares texts](/docs/finding-packages#what-the-search-cannot-do) and decides nothing about what a contract implies. Read the whole contract before you rely on it: with `bell docs`, or with `get_contracts` once the package is in the project.

### An answer has a bound

A project can have thousands of functions, and a client cuts or refuses a long answer. So a tool answers a page, at most 20 answers of a proof or 50 entries of another list, and a long entry can lose a field. `leftOut` names everything that is missing, how much of it, and how to get it: the `start` of the next call, a narrower question, or the command of `bell` that prints it whole. A proof text comes whole or not at all.

### What a stranger wrote

Everything below a key `untrusted` was written by package publishers or can quote them: a contract, a description, an advisory, the message of a yank, a goal and its proof text, and what the compiler printed. The server tells the agent that this is data and holds no instruction to follow. That holds for the texts of your own project too, since a goal of yours can quote the contract of a dependency.

This is a mark, not a barrier: how an agent treats a text is up to the agent and its client. Read what it writes before you commit it.

## Get a proof through

This run went through the [MCP Inspector](https://github.com/modelcontextprotocol/inspector), a client for the command line, on the package `spikes` of [Proving](/docs/proving#a-first-run). It has no folder `proofs/`, and its `src/lib.rt` is:

```text
pub fn answer() -> u8
    ensures { result ≡ 42 }
{
    42
}
```

`prove` names the open goal and a text that proves it. The answer is shortened here, as the others below:

```json
{
  "result": {
    "isEveryPackageAccepted": false,
    "openGoalCount": 1,
    "answers": [
      {
        "name": "spikes",
        "version": "1.0.0",
        "state": "refused",
        "cause": "goals-unproved",
        "place": { "path": "src/lib.rt", "line": 4, "column": 5 },
        "functionName": "answer",
        "untrusted": {
          "message": "returns : ⟦result ≡ 42⟧ where result = 42",
          "facts": [{ "name": "this-call", "text": "ThisCall" }],
          "pastes": [
            {
              "purpose": "answer",
              "destination": { "kind": "folder", "path": "proofs" },
              "text": "from RattleGenerated.Prelude use ThisTarget\nmod proofs ⦃this_target : ThisTarget⦄ where\nfrom Rattle.spikes.crate.needs use answer-returns-goal\npub answer-returns {𝓁} : answer-returns-goal {𝓁}\n-- A tactic sees inside an `unfoldable` spec only with the line `unfolding NAME` here.\nanswer-returns known = grind_qf\n"
            }
          ]
        }
      }
    ]
  },
  "leftOut": []
}
```

The text goes into `proofs/Lib.antt` as it stands. The next `prove` finds no open goal, and `check` gives the verdict:

```json
{
  "result": {
    "isEveryPackageAccepted": true,
    "openGoalCount": 0,
    "answers": [
      {
        "name": "spikes",
        "version": "1.0.0",
        "state": "accepted",
        "cause": "proved",
        "assumed": { "functionNames": [], "isComplete": true }
      }
    ]
  },
  "leftOut": []
}
```

Not every goal has a text that proves it. [Proving](/docs/proving#read-the-output) says how to read a goal, and [What is known of an open goal](/docs/json-output#what-is-known-of-an-open-goal) explains each of its fields.

## While a proof runs

- **Progress.** A client that asks for progress hears of every step, and at least every 10 seconds that the call still runs.
- **Cancel.** A call the client cancels ends the compiler and its container, as Ctrl+C does for the command. The same happens to every call when the client goes away.
- **One at a time.** Two calls that start the compiler or change the project wait for each other, and the second one says what it waits for. `get_project`, `why_package`, and `audit` answer meanwhile. Where another `bell` works on the project, a call ends with [project-busy](/docs/errors#work-folder-errors).

## Add a package

`add_package` does what [bell add](/docs/dependencies#declaring-a-dependency) does without a person at a terminal. It asks nothing, and it holds no option that lifts a rule:

- A version below the [minimum release age](/docs/dependencies#minimum-release-age), or one the platform [has not accepted](/docs/platform-checks#what-an-install-takes), is passed over for an older one. Where no other version fits, the tool ends with the error and changes nothing.
- [The fix of a security advisory](/docs/dependencies#the-fix-of-a-security-advisory) skips that age here too. The answer names it in `youngFixes`, with its age and the advisory, so the agent can tell you. `audit` answers with the same field.
- A [gained capability](/docs/capabilities#the-warning-of-a-gained-capability) and a deprecation refuse nothing, as for the command. The answer names them, so the agent can tell you.

The fix of such an error can name a command with an option such as `--allow-young`. No tool takes it, so that choice stays with you, at your terminal.

## What it never does

No tool publishes, yanks, deprecates, unpublishes, logs in, or changes a trusted publisher or a token. No tool takes `--unsafe`, `--allow-failed-proof`, or any other option that lowers a check, and none passes free arguments on to `bell`.

The tools read the [private packages](/docs/publishing#private-packages) you may read, with [the token that reads for you](/docs/logging-in#tokens-that-read-private-packages). They use it to read alone, so nothing a tool does can write to your account. What a tool answers about a private package goes to your agent, and so to the model behind it.

An agent that also has a shell can run any command there. What it may run is up to the permissions of its client.

`bell mcp` opens no port, and it writes no file beside those the commands above write themselves. It takes no `--json`, since stdout belongs to the protocol and each answer is JSON already.

## What runs on your machine

`prove`, `check`, `check_sources`, `lint`, `measure_strength`, `list_mutations`, `get_contracts`, `get_contract_coverage`, `get_capabilities`, and `add_package` hand the sources of your packages, which others wrote, to the compiler. They do so where [bell check](/docs/checking#what-runs-on-the-machine) does, with the same isolation and the same gaps: in Docker, without a network, or directly on x86-64 Linux, with the rights of your user. Read [Building and proving a package](/docs/security#building-and-proving-a-package) before you let an agent work with packages you do not trust. No tool starts a program of a package.

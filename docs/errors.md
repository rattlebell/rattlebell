# Errors

This page explains the shape of an error of `bell` and lists every error code with its HTTP status.

## The shape of an error

Every error carries three fields:

- `code`: a stable code from the table below.
- `message`: what went wrong.
- `fix`: a ready prompt with which an AI agent, or you, fixes the cause.

On a terminal, `bell` names the fault, what to do about it, and the command that follows; with `--verbose`, the message and the fix stand below. Everywhere else, such as in a pipe, in CI, or for an AI agent, it prints the three fields, with the message as `cause`:

```text
error  docker-not-running
cause  `docker version` exited with the code 1
fix    Start Docker, wait until `docker version` shows a Server, then run `bell build` again.
```

With `--json`, `bell` prints the outcome as one line of JSON on stdout, and a failed command exits with status 1. For an error, the outcome is `ok: false` with the error beside it:

```json
{
  "ok": false,
  "error": {
    "code": "invalid-package-name",
    "message": "The package name \"File_Path\" holds an upper-case letter.",
    "fix": "Use lower-case letters and digits in segments joined by single underscores, such as file_path. Write a scoped name as @scope/name, which is the crate scope__name."
  }
}
```

A command that succeeds prints `ok: true` with its result. The whole contract of `--json`, with the events and the exit status, is in [JSON output](/docs/json-output).

## Error codes

The status is the HTTP status the registry answers the code with. A code without a status is one only the CLI raises, such as `lockfile-frozen` or `toolchain-not-pinned`.

<!-- bell:error-codes -->

## Names and project files

- `invalid-package-name` points to a [naming rule](/docs/package-names). Check the spelling and the scope. For example, the command line accepts `@acme/file_watch` for the crate `acme__file_watch`.
- `manifest-not-found` means `bell` could not find `rattlebell.json`. Check the folder in the message, including the path of a local dependency. In a new project, [bell init](/docs/starting-a-project) creates the manifest.
- `file-system-failed` names the operation and the path the system refused. Check the parent folder, the space left on its disk and whether your account can read or write there as the operation needs. For a private package it can also mean that `bell` could not close [the store](/docs/installing#the-store) to other users. Then set `RATTLEBELL_HOME` to a folder your user owns.
- `crate-links-blocked` means a folder stands where `bell` needs a link in `.rattlebell/crates/`. Move the folder out of the way, keeping its contents, then repeat the command.

## Logging in and permissions

- `device-code-pending` is the normal reply while [bell login](/docs/logging-in#bell-login) waits for approval. Leave the command running, open its link and check the account and code before approving. The command keeps asking on its own.
- `device-code-expired` appears when the time for approval runs out. Start `bell login` again and use the new code.
- `not-logged-in` means `bell` found no login for this registry. Run `bell login` with the same registry as the command that needs it. For `bell publish --wait` with a private package it means that no token [reads the scope](/docs/logging-in#tokens-that-read-private-packages). Set `RATTLEBELL_READ_TOKEN`, or publish without `--wait`.
- `unauthenticated` can follow a change of registry or an expired login. Check which registry you selected. [RATTLEBELL_TOKEN](/docs/ci#rattlebell_token) takes precedence over a stored login. If the stored login expired, run `bell login` again. If `RATTLEBELL_READ_TOKEN` is set, it may have expired or been revoked: ask an owner of the scope for a new read token, or unset the variable.
- `invalid-credentials` means `bell` cannot read the credentials file in the form it needs. Check the path and permissions in the message. If the file is damaged, move it somewhere private and log in again to each registry you use.
- `token-kind-refused` calls for a different kind of login. For example, [a CI token](/docs/ci#the-ci-token) can publish, but `bell unpublish` and `bell whoami` need a person's login.
- `origin-refused` points to the website that sent the request. Open the registry's own website and repeat the action there.
- `github-account-mismatch` means GitHub answered for a different account. Check the account in the browser and [sign in with the intended one](/docs/logging-in#signing-in-with-another-github-account) before starting again.
- `organization-check-due` asks you to confirm [organization ownership](/docs/package-names#the-scope-of-an-organization) with GitHub. Start the check on `/account/organizations` and repeat the action when it finishes.
- `scope-not-owned` means the account lacks the right to manage the [scope](/docs/package-names#who-owns-a-name). Check the package name and the account, or ask an owner to make the change.

## A release from GitHub Actions

For [publishing without a stored token](/docs/ci#publishing-without-a-stored-token), the point at which the job stopped tells you what to check.

- `oidc-token-unavailable` means `bell` could not get a token for the job from GitHub Actions. Check that the publishing job has `id-token: write` and that the event allows it, then run that job again.
- `oidc-token-refused` comes from the registry when it cannot accept the job's token. Check that the audience is the origin of the intended registry and start a fresh job.
- `no-trusted-publisher` means the job matches no trusted publisher for the package. Compare the repository, workflow file and environment with [what a job must match](/docs/trusted-publishing#what-a-job-must-match).

## Packing and publishing

- `tarball-exists` means [bell pack](/docs/publishing#pack-the-package-into-a-file) found a file of that name in the output folder. Move it first, or add `--overwrite` to the same call if you mean to replace it.
- `archive-too-large` identifies a [size limit](/docs/publishing#limits) the archive exceeds. Check which limit the message names and leave large generated files out of the package before packing again.
- `archive-entry-refused` identifies a file or directory that breaks an [archive rule](/docs/publishing#what-a-package-carries). Check the path and reason in the message. Correct the source tree and try `bell publish --dry-run` before publishing.
- `invalid-package-folder` means the [folder of the package](/docs/publishing#the-folder-of-the-package) breaks the rules of a published package. Something in `crates/` or `bins/` breaks its rules, the package would lack the root file of one of its crates, or `rattlebell.json` spells its `root` in another way, such as `./src/lib.rt`. The message names every fault it found. Mend each one, then run the command again. No version number is spent.
- `private-package-refused` comes from the manifest setting `"private": true`. Keep that setting for an application you want to keep out of the registry. Remove it only if the project is meant for publication. The setting has nothing to do with a [private package](/docs/publishing#private-packages), which is published for the members of its scope.
- `invalid-request`: for `bell publish`, the [visibility](/docs/publishing#publish-a-private-package) of the package does not fit. The call names both `--private` and `--public`, asks for a private package under a name without a scope, names another visibility than the package has, or names none for a new package in a scope with private packages. The code also stands for a new package in a scope that holds as many private ones as [the beta allows](/docs/publishing#limits-of-the-beta); a scope over the versions of a day gets `rate-limited`. Nothing was published.
- `not-implemented`: for `bell publish`, the registry would publish the version with another visibility than the call asks for. Nothing was uploaded. Check which registry you selected and whether the package is private or public already.
- `path-dependency-refused` names a dependency with a local path and no registry version range. Publish the dependency first, then [give it a range beside the path](/docs/publishing#checks). Packing keeps the range in the archive and the path in your project.
- `dependency-unsatisfied` means the registry cannot satisfy a dependency of the release. Look up its published versions with `bell info <name>`. Publish the missing dependency first or correct the range. A public package also gets this code for a dependency on a [private one](/docs/publishing#publish-a-private-package).
- `name-taken` means the name already belongs to another owner. Check the account you are publishing from, or choose a [name in your scope](/docs/package-names#scoped-names).
- `version-exists` means the registry already has that version. Check `bell info <name>` in case another job published it. For a new release, [raise the version](/docs/publishing#raise-the-version).
- `publish-in-progress` can appear when two jobs publish the same version. Let it finish and check the version with `bell info <name>` before trying again.
- `upload-failed` gives the status the upload service returned when it refused the archive. Run `bell publish` again to start a new upload. If the same status returns, report that status and the service named in the message to the registry maintainers.
- `version-unpublished` identifies a version its owner withdrew. Choose another published version. The old number stays taken.
- `unpublish-window-closed` means the [time to unpublish](/docs/unpublishing#bell-unpublish) ran out. To keep new installs from taking the release, consider [yanking it](/docs/unpublishing#yanking).
- `unpublish-has-dependents` protects a version that another published version of the same owner depends on. Keep it available for those users. A yank can still steer new installs away from it.

## Registry replies

- `not-found` means the registry has no matching resource to show you. Check the registry, the name or version and, for a private package, [which token reads](/docs/logging-in#tokens-that-read-private-packages). A private package you may not read gives the same answer as a name that does not exist.
- `github-unreachable` indicates that the registry could not reach GitHub. Wait for the service to recover and retry the request.
- `internal` means an operation failed unexpectedly. For a publish, check `bell info <name>` before repeating it. If the problem persists, report the command, the version of `bell` and the error message, leaving out credentials.

## New project errors

These codes come from `bell new` and `bell init`, which [start a project](/docs/starting-a-project):

- `folder-exists`: a folder, a file, or a link stands where `bell new` would make the folder of the project. The command changed nothing. The fix is another name, or `bell init` in that folder.
- `manifest-exists`: the folder holds a `rattlebell.json` already, whatever stands in it, and no command overwrites one. The fix is to edit that file.

## Import errors

These codes come from `bell init --from`, which reads the project file of [another Rattle tool](/docs/moving-to-rattlebell). The command writes nothing when it ends with one:

- `foreign-manifest-not-found`: no file stands at the path the call names, or, without one, the current folder holds none of the files `bell` reads. The fix lists their names.
- `invalid-foreign-manifest`: `bell` cannot take a package from the file. The message names the cause: a file name of no tool it knows, a file that is too large or does not parse, a value of the wrong type, no crate for the current folder, where the fix names the folders to run the command in, several libraries in one `BUILD.bazel`, a package of Maraca that holds proofs and no Rattle code, or more dependencies than a `rattlebell.json` takes.

## Confirmation errors

This code comes from a command that shows what a step does, and may ask a person, before it goes on:

- `confirmation-required`: nobody confirmed the step. The answer was not the one the question takes, which is `y` or `yes` for a change of the pin and for the plan of [bell audit --fix](/docs/installing#bell-audit---fix), the same or Enter for an install that moves a project of an older `bell` over, and the name of the package for `bell add --allow-failed-proof`, or `bell add --allow-failed-proof` ran without a person at a terminal, as in CI or with `--json`. For [bell x](/docs/published-programs#the-question), `bell add -g`, `bell update -g`, and [bell advisory file](/docs/advisories#bell-advisory-file) the answer was not `y` or `yes`, or no person was there and the call held no `--yes`. For the first publish of a name in a scope with [private packages](/docs/publishing#publish-a-private-package) the answer was neither `private` nor `public`, or no person was there and the call named neither `--private` nor `--public`. For `bell x`, `bell add -g`, and `bell update -g` the code also stands for a version somebody agreed to whose [program files changed](/docs/published-programs#when-the-files-of-a-version-change) since. The command changed nothing. The fix is to run the command again at a terminal and answer the question; an AI agent stops and leaves the answer to its user. The code also stands for a project that changed while the command ran, so that what the command showed may no longer hold: another pin in `rattlebell.json`, another toolchain in `rattlebell.lock`, for a `bell toolchain install` that changes the pin, other packages there, or, for `bell audit --fix`, any other content of these two files or of the `rattlebell.json` of a path dependency. The command then writes neither file, and the fix is to run it again.

## Advisory errors

These codes come from the commands of [bell advisory](/docs/advisories), and `invalid-request` from [bell audit](/docs/installing#bell-audit) too:

- `advisory-not-found`: the registry holds no advisory of the id. The fix is to take the id from `bell advisory ls <name>`, which lists every advisory of a package.
- `version-unsatisfied`: for these commands, the ranges of `--affected` reach no version of the package, published or unpublished. Nothing was filed or changed. The fix is to name [ranges](/docs/advisories#the-affected-versions) that hold a version `bell info <name>` lists. Elsewhere the code stands for a range that no version satisfies, such as the range of a dependency or of `bell deprecate`, for a version `bell diff` does not find, and for a `bell diff` with one version of a package whose versions are all yanked or unpublished, where the fix is to name the later version too. For [bell docs](#documenting-errors) it stands for a version it cannot find.
- `outcome-unknown`: the registry did not answer `bell advisory file`, or answered with a fault, so the advisory may be filed or not. The fix is to look with `bell advisory ls <name>` first, because a second filing makes a second advisory. A script does not run the command again after this code.
- `invalid-request`: for `bell audit`, and for `bell advisory file` and `change`, among other causes the value of `--severity` is not `low`, `medium`, `high`, or `critical`. Nothing was changed. The fix is to name one of the four. `bell advisory file` and `ls` end with it too for a private package, which [has no advisories](/docs/advisories#private-packages).
- `not-implemented`: the registry [takes no advisories](/docs/advisories#a-registry-without-advisories). Nothing was filed, changed, or withdrawn. `bell deprecate` and `bell undeprecate` end with this code too at a registry [without deprecations](/docs/deprecating#a-registry-without-deprecations).

## Function search errors

These codes come from [bell functions](/docs/finding-packages#bell-functions):

- `invalid-request`: the registry cannot search for what the call names. It holds neither a word nor a type, only signs in place of a word, more words or characters than a search takes, an unknown scope behind `--within`, or `--within clause` without a word. The message says which, and `bell` did not ask the registry. The fix says what to write after a refused option, or shows how to call the command.
- `not-implemented`: the registry has no search of functions. The fix is to try again after an update of the registry.
- `rate-limited`: your address asked for more than 60 searches within a minute. Each page of `--all` counts as one. Wait as long as the error says, or a minute, and run the command again.

## Platform check errors

This code comes from [Platform checks](/docs/platform-checks#what-an-install-takes):

- `version-not-accepted`: no version of the range is accepted by the platform for this project, as for a package proved only with another compiler than the [pinned one](/docs/installing#the-rattle-that-counts) or one without a check, or no graph holds only versions the platform accepted together, or [bell diff](/docs/comparing-contracts#where-the-contracts-come-from) or [bell docs](/docs/documenting#what-a-build-takes) was to build the contracts of a version the platform has not accepted, or a frozen install met a locked version the platform does not accept, accepted only with other versions, its registry does not list, or its owner unpublished. The message names the state of each version it held back, such as `(its check at the platform still runs)`, `(the platform refused its proof)`, `(proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)`, or, for a locked version, `(not listed by its registry)` or `(unpublished)`. When no accepted graph exists, it names the package in the way and the versions it was accepted with, such as `The platform accepted a 1.0.0 only with b 1.0.0, which ^1.1.0 from the project app keeps out.`; [When no accepted graph exists](/docs/platform-checks#when-no-accepted-graph-exists) lists the ways out. For a range, the message says how to add the package anyway, with `bell add <name> --unsafe`, or with `bell add <name>@<version> --allow-failed-proof` where the platform refused every version it held back, or that nobody knows whether an entry helps, and the fix tells an AI agent to stop and ask its user, since only the user decides to build with a package the platform has not accepted. For a frozen install, the fix is `bell install --no-frozen-lockfile`, which moves each such package to an accepted version or names the command that adds it anyway, and a commit of the lockfile. For [bell x](/docs/published-programs#which-version-it-takes), `bell add -g`, and `bell update -g` it stands for a version the platform has not accepted, while a version it accepted only with others that `bell` does not take now is a [resolution-conflict](#program-errors). Two more sources: `bell pack` and `bell publish` refuse a project while its `failedProofDependencies` holds an entry, and the fix is a version the platform accepted, or another package. And `bell add --allow-failed-proof` stops when it cannot show [what failed](/docs/platform-checks#a-version-whose-proof-failed), because the latest check of the version is not a refusal, where the fix is to try later, or because this `bell` does not know the reason, where the fix is a newer `bell`.

## Release age errors

This code comes from the [minimum release age](/docs/dependencies#minimum-release-age):

- `release-age-unmet`: the version is proved, younger than the minimum release age, and not [the fix of a security advisory](/docs/dependencies#the-fix-of-a-security-advisory), which skips that age. The message names the version and the time it is old enough. The fix is to run the command again after that time, or not to wait: [bell add --allow-young](/docs/dependencies#take-a-young-version-now) takes the version into a project now, and [bell x --allow-young](/docs/published-programs#a-version-younger-than-72-hours) and `bell add -g --allow-young` lift the age for that one call and write no file of a project, where `bell add -g` [keeps the version it took](/docs/published-programs#keep-a-program-as-a-command). For these three commands the fix names the whole call; for the other installs, it names the entries for `minimumReleaseAgeExclude`. An AI agent asks its user before it takes a young version.

## Program errors

- With `bell x --compiler`, `invalid-request` means the folder is missing a compiler for Apple silicon, the target is missing or different, or the registry already serves the file for this target. See [Build it for a Mac](/docs/published-programs#build-it-for-a-mac). On a machine that cannot run that compiler the error is `host-unsupported`.

With `bell add -g`, `bell update -g` and `bell outdated -g`, [`--compiler`](/docs/published-programs#kept-commands-need-no-docker) takes no target. A machine other than a Mac with Apple silicon gives `host-unsupported`. A package that needs a build reports `invalid-request` if the folder holds no usable Mac compiler.

These codes come from [bell x](/docs/published-programs), which runs a program of a published package, and from [bell add -g](/docs/published-programs#keep-a-program-as-a-command) and `bell update -g`, which keep such programs as commands:

- `program-not-found`: the version has no program `bell` can take here. The registry lists no program of the version, none of the name `--bin` gave, or none for the target `--target` named or for this machine, and the message then lists the names that exist or the targets that have a program. Or it lists the program without a file, and the message gives the reason: a license that is not open, a license text that is missing, a file the registry took back, one it does not hold, or a reason this `bell` does not know. The fix shows how to name a program or a target that exists, or links the source; see [When there is no file](/docs/published-programs#when-there-is-no-file).
- `program-unavailable`: the registry lists the file, and it cannot be downloaded at the moment. Where the registry gave no reason of its own, the message names the address that refused and its status. The fix is to run the command again later.
- `integrity-mismatch`: for these commands, the downloaded file or the one in `<RATTLEBELL_HOME>/programs/` is not the one the registry lists. A download leaves nothing behind. For a stored file, the fix names the file to delete, and the next run downloads it again.
- `resolution-conflict`: for these commands, the platform accepted the version only together with exact versions of the packages below it, and `bell` takes none of these sets now, for example because each holds a yanked version or one that is too young. The message names the versions held back, each with its reason. The fix is to name another version, or to run the command again later. Where only the age of the packages below keeps the version out, the fix names the time to wait for and, for `bell x` and `bell add -g`, the call with `--allow-young`. An install of a project uses this code for [ranges that share no version](/docs/dependencies#overrides), and `bell diff` and [bell docs](#documenting-errors) for sets that each hold a version they cannot take.

## Errors of a run by name

These codes come from [bell run](/docs/running), which starts a script, a program of the project, or a program of a dependency:

- `program-not-found`: `bell run <name>` finds no script, no program of the project, and no [program of a direct dependency](/docs/running#a-program-of-a-dependency) with the name. The message lists the names there are, and what is broken below `bins/` of a dependency. The fix names the closest one, where one is close, and `bell x <name>` for a published package. With `--package`, the package is no direct dependency, or it has no program of the name.
- `invalid-request`: the call contradicts itself or starts nothing. `--bin` stands beside a name, `--package` stands without one, `--release`, `--target` or `--compiler` stands beside the name of a script, `--compiler` lacks `--target aarch64-darwin` or names a folder without a [Mac compiler](/docs/building#with-a-compiler-from-a-folder), two dependencies have a program of the name, where the fix names the call with `--package` for each, or a [script](/docs/running#scripts) calls itself, where the message names the chain. On Windows, a script with its arguments is longer than [Windows hands over](/docs/running#scripts-on-windows). Without a name, the project has no program, or several and none named like the package.
- `invalid-manifest`: the key [scripts](/docs/manifest#scripts) of `rattlebell.json` holds a name or a command it does not take. Every command that reads the manifest ends so.

A missing toolchain or a missing image ends a run by name too; see `toolchain-not-installed` and `docker-run-failed` in [Toolchain errors](#toolchain-errors).

## Kept program errors

These codes come from `bell add -g`, `bell update -g`, and `bell remove -g`:

- `command-taken`: a program would stand under a command name that [is taken](/docs/published-programs#when-a-name-is-taken): something else stands at its path in the command folder, the `PATH` finds another command of that name, another kept package holds it, or it is a name of `bell` itself. `bell` overwrites nothing. The fix is to remove or rename the other command, or to keep another program of the package with `--bin`.
- `registry-mismatch`: the package is kept from another registry than the one of the call, and a package is kept from one registry at a time. The message names both. The fix is `bell remove -g <name>` first, or `bell update -g` with the `--registry` the package is kept from.
- `kept-programs-busy`: another `bell` changes the kept programs. The message names its process, or says that it runs on another host or in another container. Two that start at the same moment may both end so. The fix is to wait for the other run. Where that run is gone and `bell` could not tell, such as one in a container that shares the home folder, delete the file the fix names.

## Project folder errors

`bell` keeps folders of its own in a project, all below `.rattlebell/`: the links to the packages in `crates/`, the programs in `build/`, and those of a release build in `release/`.

- `project-folder-linked`: a link or a file stands where one of these folders or `.rattlebell/` itself belongs. `bell` writes and deletes through no link of a project, since a project may be a clone that someone else wrote, and a link there would lead out of the project. The fix is to delete the link itself, not what it leads to, then run the command again. `bell init` ends with it too, before it writes anything, where `src` or the root file is a link, since `bell` reads and writes the sources of a project through no link. The fix there is to put the folder or the file itself in the place of the link, or to delete the link, then run `bell init` again.

## Work folder errors

This code comes from each command that keeps a [work folder](/docs/building#where-it-keeps-its-files) for the project:

- `project-busy`: another run works in the folder this command needs. When another command writes the manifest, the lockfile or the package links, `bell` waits up to three seconds for it to finish and checks the files again before it writes. For a build, the store lets one run at a time into each folder. The second one ends and leaves the work of the first alone. A program `bell run` started keeps no build waiting. The message names the process of the other run, or says that it runs on another host or in another container. Two that start at the same moment may both end so. The fix is to wait for the other run. Where that run is gone and `bell` could not tell, such as one in a container that shares the home folder, delete the file the fix names.

## Store errors

These codes come from an install into the store under `RATTLEBELL_HOME`, of a package, a toolchain, or a proof kit, and from the download of a program by [bell x](/docs/published-programs), `bell add -g`, or `bell update -g`:

- `disk-space-insufficient`: the file system of the store lacks room for the archive an install downloads, for its unpacked tree, or for a program. The fix is to free the room the message names on it, or to set `RATTLEBELL_HOME` to a folder on a disk with room, then run the command again.

## Offline errors

These codes come from a command with [--offline](/docs/offline) or `RATTLEBELL_OFFLINE`, which sends no request:

- `not-stored`: this machine does not hold all the command needs, and the message names each piece the command knows of; a command that resolves can [name further ones](/docs/offline#when-something-is-missing) in its next run. The command changed nothing in the project. The fix is `bell fetch --no-offline` in the project once there is a network, or, for what no lockfile names, the command itself once with `--no-offline`.
- `network-required`: the command does its work at the registry, such as `bell publish`, `bell search`, or `bell fetch`. The fix is to run it with `--no-offline` once there is a network.

## Connection errors

- `registry-unreachable` means a command without `--offline` could not reach the registry, even if the store holds all it needs. Check the registry address and your connection, or [choose offline mode](/docs/offline#bell-never-goes-offline-by-itself) if you already fetched the project. If the message names the clock on your machine, correct it so the system can check the dates of certificates.
- `rate-limited` asks the client to slow down. If the registry gives a time to retry, wait until then.

Where the system gives a cause, the message also tells a failed host lookup from a refused connection or a certificate the system cannot verify. For a network with its own certificate authority, ask the operator for its trusted PEM file and set `NODE_EXTRA_CA_CERTS` to that file before starting `bell`.

For a temporary connection failure or a status of 408, 429, 500, 502, 503 or 504, `bell` tries a registry read up to twice more, and the signed download of a [private package](/docs/security#private-packages) too. If the server asks it to wait more than five seconds, it stops and shows the refusal. The attempts together have 30 seconds to get a JSON answer or start a file download. A file can take longer to arrive. `bell` never repeats a write such as a publish.

If a download still gets a 429 (`rate-limited`) or the registry is temporarily unavailable (`registry-unreachable`), wait and try again with the same lockfile. A 404 or 410 for a tarball can mean the version is gone. Where the registry gives a more specific reason, `bell` shows it.

## Install errors

- `invalid-lockfile` means `bell` could not read the lockfile. Check its [format](/docs/lockfile#the-format) and look for [merge conflicts](/docs/lockfile#merge-conflicts). Restore a known good copy from version control if needed.
- `lockfile-frozen` stops an install that would have to write a lockfile. Run `bell install` locally with the intended manifest, review the changes and commit the lockfile before repeating the [frozen install](/docs/lockfile#frozen-lockfile).
- `resolution-gave-up` means the resolver reached its search limit. Use `bell info <name>` to check the versions available for a package in the message, then narrow one range or set an [override](/docs/dependencies#overrides). With [bell update --no-weaker-contracts](/docs/installing#take-no-weaker-contract) it means that the search reached the limit without the versions the option left out, so a set that fits together may still exist. The message names the versions held back, and nothing was changed. Run `bell update` without the option to take them.
- `resolution-conflict` means no versions fit together, such as where [ranges share no version](/docs/dependencies#overrides). With [bell update --no-weaker-contracts](/docs/installing#take-no-weaker-contract) it means that the packages fit together only with a version the option left out. The message names the versions held back, and nothing was changed. Run `bell update` without the option to take them.
- `version-yanked` identifies a [yanked version](/docs/unpublishing#yanking) that a new resolution cannot take. Choose a range that admits an available release. An existing lockfile can still install the version it locked.
- `not-in-graph` means the command could not find the package in the dependency graph. Check the name with [bell tree](/docs/dependencies#the-whole-tree), which includes indirect dependencies. If you just added the dependency to the manifest, run `bell install` first.

This code comes from each command that [runs the compiler](/docs/building#where-the-compiler-runs), which works with the installed packages:

- `not-installed`: the project does not hold what `rattlebell.lock` locks. The fix is `bell install` in the folder of the project, then the same command again. No command installs by itself. `bell run <name>` ends so before it looks for the name [in the dependencies](/docs/running#a-program-of-a-dependency), also for a name that nothing has. `bell docs` ends so only where it [builds the document](/docs/documenting#what-a-build-takes) of the project or of a package the project locks. The causes are:
  - The project has no `rattlebell.lock`. `bell tree`, `bell why`, `bell outdated`, and `bell audit` end with this cause too.
  - A locked package is not installed, or another one stands in its place, such as after a pull without `bell install`. A package of the registry is compared by its version and its integrity, also one far below a direct dependency. A path dependency is compared by its folder and not by its version, so you can change its version without an install.
  - The folder of an installed package holds no `rattlebell.json`.
  - A package depends on one that `rattlebell.lock` does not hold.
  - `rattlebell.lock` holds a package that nothing in the project depends on any more.
  - The `rattlebell.json` of an installed package gives it another name than `rattlebell.lock`. Only a `bell run <name>` that looks into the dependencies checks this.

For a package that is not the locked one, the message names what the lockfile locks and, in parentheses, what is installed. It lists five packages and counts the rest:

```text
error  not-installed
cause  rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0), shapes path ../shapes (installed: 0.4.0), units 2.0.0 (not installed).
fix    Run `bell install` in /work/app, then run `bell build` again.
```

## Toolchain errors

These codes come from [Toolchains](/docs/toolchains) and from how the [commands that run the toolchain](/docs/building#where-the-compiler-runs) find that of the project and the place to run it:

- `proof-kit-unavailable` gives the status returned by the host of the proof kit. Retry with the same lockfile once the download is available. If it keeps failing, report the release and target to the registry maintainers.
- `toolchain-not-pinned`: `rattlebell.json` names no `rattle`. The fix is `bell toolchain install`, which pins the newest toolchain.
- `toolchain-not-installed`: `rattlebell.lock` does not lock the toolchain `rattlebell.json` pins. The fix is `bell install`. With `--target aarch64-darwin` it also means that `rattlebell.lock` locks no [toolchain for a Mac](/docs/toolchains#toolchains-for-a-mac), and the fix is `bell toolchain install --target aarch64-darwin`. The code also stands for an installed toolchain that cannot answer, such as one whose files were changed. An install takes a folder that stands in the store as it is, so both folders of that toolchain have to go, the one of the build and the one with the proof kit; [The store](/docs/toolchains#the-store) says where they are and how to delete them. The next command that needs the toolchain downloads it again. For `bell run` with [the name of a program](/docs/running#a-program-by-its-name), which downloads nothing, the code also means that the store lacks the toolchain, and the fix is `bell toolchain install`. Beside a package `bell add`, `bell update`, or `bell audit --fix` [did not read](/docs/capabilities#not-read), it means that the store lacks the toolchain, or on Windows that Docker holds no copy of it yet, and the fix is `bell capabilities`.
- `toolchain-too-old`: `rattlebell.json` pins a toolchain that lacks what the command needs. [bell test](/docs/testing) and [bell strength](/docs/contract-strength) need 0.1.0-preview.4 or a newer one. Nothing was downloaded, and nothing ran. The fix is `bell toolchain install` with a version that has it.
- `toolchain-not-found`: the registry lists no toolchain of the pin that `bell` can install, or none at all yet. `bell install`, `bell add`, `bell update`, and `bell remove` end with it too, since they [lock the toolchain of the pin](/docs/installing#the-toolchain-in-the-lockfile). The fix names the newest one. With `--target aarch64-darwin`, also of [bell x](/docs/published-programs#build-it-for-a-mac), and for `bell add -g` and `bell update -g` on a Mac with Apple silicon, it means that the registry lists none [for a Mac](/docs/toolchains#toolchains-for-a-mac). Without `--target`, `bell x` runs the proved program in Docker there. For `bell diff` and `bell docs` of a published version it means that the registry lists no toolchain to read the version with, and the fix is to run the command again once `bell toolchain ls` lists one.
- `toolchain-unavailable`: the registry lists the toolchain, and an archive of it cannot be downloaded at the moment. Where the registry gave no reason of its own, the message names the address that refused and its status. The fix is to run the command again later, and to report the message to the maintainers of rattlebell when it keeps failing.
- `proof-kit-not-found`: a proof, `bell lint`, or `bell toolchain install --proof-kit` needs a [proof kit](/docs/toolchains#proof-kits), and the registry lists none for the toolchain, or `rattlebell.lock` locks none. The fix is `bell toolchain install` once `bell toolchain ls` shows a kit for the toolchain.
- `proof-kit-not-installed`: the folder of the toolchain in the store holds no proof kit although it should, such as after someone removed files there. The fix is to remove that folder and to install the toolchain again.
- `toolchain-busy` means that another command is using the release and target you want to [remove](/docs/toolchains#bell-toolchain-remove), or removing one you want to use. It can also mean that another command is copying the toolchain into its Docker volume [on Windows](/docs/building#on-windows). Wait for that command to finish and try again.
- `host-unsupported`: the machine runs the compiler neither directly nor in Docker: it is x86-64 Linux without AVX2, or Windows on ARM, or it has neither Python 3.11 or later nor a Docker that answers. In [Docker](/docs/building#build-in-docker) it also stands for [a fault of the x86-64 emulation](/docs/building#faults-of-the-emulation): Docker runs no x86-64 program, or the emulated processor lacks AVX2. For `bell run` and `bell x` it also stands for a program the system refuses to start, and for `bell run` for a [script](/docs/running#scripts) on a machine without `/bin/sh`, or [on Windows](/docs/running#scripts-on-windows) without a `sh.exe`, where the fix is to install Git for Windows. With `--target aarch64-darwin` it means that the machine is no Mac with Apple silicon, that a Node.js for Intel processors runs `bell` there, or that the Mac has no Python 3.11 or later; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac). For [bell x](/docs/published-programs#where-a-program-runs) it means that the machine runs no program the registry serves, neither itself nor in Docker: it is x86-64 Linux without AVX2, Windows on ARM, or another system. It cannot build the program either, so the fix names machines that run it. For `bell add -g` and `bell update -g`, whose commands [start without Docker](/docs/published-programs#kept-commands-need-no-docker), Linux on another processor, a Mac with an Intel processor, and Windows on x86-64 count too, and the fix names the call of `bell x` that runs the program in Docker. It also means that `--target` names the target of another machine, or that a Mac with Apple silicon, which builds the program, has no Python 3.11 or later.
- `docker-not-found`: the machine runs the compiler, or the program of [bell x](/docs/published-programs#in-docker), in Docker and finds no `docker` on the `PATH`. The fix is to install Docker Desktop, on Windows with its WSL2 engine, or Docker Engine on Linux. On Windows it also names [Linux in WSL2](/docs/windows#the-compiler-in-wsl2), which needs no Docker.
- `docker-not-running`: `docker version` reaches no engine. Start the engine your Docker client uses. [On a Mac](/docs/building#start-an-engine-on-a-mac) the fix can name the engine and its start command. On Linux, a user outside the group `docker` may lack the right to reach it. On Windows, the code also stands for an engine for Windows containers, and the fix names the switch to Linux containers.
- `docker-run-failed`: for `bell x`, and for each of these commands but `bell build`, `docker run` started no container, such as for an image it cannot download. What Docker printed stands before the error. The fix is to mend what it names. For `bell run` with [the name of a program](/docs/running#a-program-by-its-name), it also means that the image of the compiler is not on the machine, and the fix is `bell build`, which downloads it. Beside a package `bell add`, `bell update`, or `bell audit --fix` [did not read](/docs/capabilities#not-read), it can mean the same, and the fix is `bell capabilities`, which downloads it too. For [bell fetch](/docs/offline#bell-fetch), `docker pull` did not bring the image, and the message holds what Docker printed. On Windows, the code also stands for a folder Docker cannot share, such as one of a network share, where the fix is a folder on a drive of the machine. Every command that needs the compiler there, `bell build` too, ends with it when the copy of the toolchain [into its volume](/docs/building#on-windows) fails, such as on a full disk.
- `build-failed`: the compiler rejects the sources of the project, and the message names each error with its package and its place. For a [program of a dependency](/docs/running#a-program-of-a-dependency), it rejects the source of that package or of one below it, or with `--package` something below its `bins/` is broken. The fix is another version of the package the error names, or, for a path dependency, to mend its source. The same holds for [bell docs](/docs/documenting#what-a-build-takes) of a package the project locks. For any other published version [bell diff](/docs/comparing-contracts#where-the-contracts-come-from) or `bell docs` reads, it rejects the source of that version or of one below it, and the fix names the folder the source is unpacked in. For both commands it also means that the contracts take more than 4 MiB. For [bell test](/docs/testing#what-runs), it also rejects a test, or something in `tests/` is no test file, and the fix is to mend what the error names. The code also stands for a run that something outside the sources stopped, such as Ctrl-C or a full disk, for a container Docker did not start for `bell build`, and for a machine or a toolchain that refuses the [release build](/docs/building#development-and-release) alone, such as a machine that limits the address space. The message then names what the compiler asks for, and the fix is to meet it, or to build without `--release`. Beside a package that [bell capabilities](/docs/capabilities), `bell add`, `bell update`, or `bell audit --fix` did not read, the code means that the compiler rejects its source or that of a package below it, or that the reading was stopped, such as when [its time was over](/docs/capabilities#not-read). The command itself goes on, unless Ctrl-C ended the reading: then it fails with this code and writes no file of the project.

A package that is refused, undecided, or uncheckable is a result of `bell check`, not an error, and so are an open goal or a rejected source of `bell prove`, a lint of `bell lint`, a weaker contract of [bell diff](/docs/comparing-contracts#exit-status), and a failed test of `bell test`; see [Checking](/docs/checking#the-four-answers), [Proving](/docs/proving#exit-status), [Linting](/docs/linting#exit-status), and [Testing](/docs/testing#exit-status).

## Test report errors

- `diff-report-exists` means that [bell diff --sarif](/docs/comparing-contracts#save-a-sarif-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.
- `docs-report-exists` means that [bell docs --contract-coverage --sarif](/docs/documenting#save-a-sarif-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.
- `lint-report-exists` means that [bell lint --sarif](/docs/linting#save-a-sarif-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.
- `mutate-report-exists` means that [bell mutate --sarif](/docs/mutating#save-a-sarif-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.
- `strength-report-exists` means that [bell strength --sarif](/docs/contract-strength#save-a-sarif-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.
- `test-report-exists` means that [bell test --junit](/docs/testing#save-a-junit-report) found a file at the requested path. Choose another path or add `--overwrite` to replace that file.

## Mutation errors

[bell mutate](/docs/mutating) can end with either of these codes. [bell strength](/docs/contract-strength) also gives `function-not-found` when any name matches no public function the compiler can check.

- `function-not-found`: an argument names no function of the project, or a file in which none stands. The message names the argument. The fix names the closest one, where one is close, or a call without an argument, which takes every function. It ends the run before the first proof. For [bell docs](#documenting-errors) the code stands for a path.
- `project-not-proved`: the proof does not accept the project as it stands, so it could tell nothing of a changed version. The message names the package and the cause, and the fix is to work with [bell prove](/docs/proving) until no goal is open. The code also stands for a run whose time ended before that proof did, where the fix is a higher `--timeout`.

A change that survives, or that the proof cannot decide, is a result of `bell mutate`, not an error; see [Mutating](/docs/mutating#exit-status).

## Documenting errors

These codes come from [bell docs](/docs/documenting):

- `docs-exists`: a file stands where `--format` would write its own, and `bell docs` replaces none unasked. The message names the file. The fix is to delete or move it, or to run the command again with `--overwrite`.
- `function-not-found`: the [path](/docs/documenting#name-a-path) names no function, type, or module of the package. The message names the package, the path, and the closest path, where one is close. The fix quotes no path, since the author of the package chose it: it is to name the closest one, or to leave out the path, which shows all the package offers.
- `version-unsatisfied`: the registry lists no such version of the package, or its owner unpublished it. Without a version in the call, the package has none that is neither yanked nor unpublished. The fix is to name a version `bell info <name>` lists, where a yanked one will do.
- `version-not-accepted`: the registry holds no document of the version, and no check at the platform accepted it, because its check still runs or the platform refused it. So nothing says [how to build it](/docs/documenting#what-a-build-takes). The fix is another version.
- `resolution-conflict`: the registry holds no document of the version, and each set of versions the platform accepted it with has one that `bell` cannot take, such as one the registry no longer holds. The message names them. The fix is another version.
- `manifest-mismatch`: the source of a published version does not fit what the registry says of it, so `bell` does not build it. The message names the version and the difference. The fix is another version. [bell x](/docs/published-programs), `bell add -g`, and `bell update -g` end with this code too where they build a program from its source.

A [bell diff](/docs/comparing-contracts) of published versions can end with the last three as well, and a build of the document with the [toolchain errors](#toolchain-errors). A package that offers nothing is a result of `bell docs`, not an error.

## Bisect errors

This code comes from [bell bisect](/docs/finding-a-broken-update), which compares the project with an earlier `rattlebell.lock`:

- `earlier-lockfile-not-found`: `--good` leads to no earlier lockfile. Neither a file nor a commit has the name, the machine has no `git` on the `PATH`, the project is in no git repository, the commit holds no `rattlebell.lock` in the folder of the project, or `git` ended with a fault of its own, which the message quotes. The fix is to name another commit, or the path of a lockfile, which `--good` takes too and which needs no `git`.

An earlier lockfile that is damaged or has a format this `bell` does not read ends with `invalid-lockfile`, and the fix is to name another commit or file.

## Format errors

This code comes from [bell fmt](/docs/formatting):

- `format-failed`: with `--stdin`, the formatter refuses the text, such as one with a syntax error, or lacks an operator it needs to format it. The message names the place and the reason, and stdout stays empty. The fix is to mend the text, or to install the [proof kit](/docs/toolchains#proof-kits), which brings more operators. The code also stands for a pinned toolchain without the formatter, where the fix is a newer one, and for a formatter that something outside the sources stopped, such as Ctrl-C or a full disk. `bell fmt` then changes no file.

In a project, a file the formatter refuses is a result of `bell fmt`, not an error; see [Formatting](/docs/formatting#exit-status).

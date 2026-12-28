# Shape: the VS Code extension of rattlebell

Nothing of the work is on main yet: no `apps/vscode`, no `.vsix`, no page. The JSON Schema of `rattlebell.json` (pull request #130) is there and is reused as it stands.

One pull request, `feat(vscode): add an extension for rattlebell.json`, branch `feat/vscode-extension`, base `main`, about 5200 changed lines, of which about 1300 are the lockfile. Four parts; none reaches 1500 changed lines, so each joins directly.

## 1. Roles

**`apps/vscode`, new, the package `rattlebell-vscode`.** Owns what an editor shows of an open `rattlebell.json` and the three commands. No existing module can take it: `apps/cli` is the program of a terminal and is published to npm, and `packages/*` hold what two programs share. The name `rattlebell` is taken by `apps/cli`.

**`packages/resolver` gains the rules of what a range takes.** Two files, both pure:

- `version-refusals.ts` moves there whole from `apps/cli/src/resolve`. It decides whether one version is yanked, too young, or not accepted, and words the reason.
- `range-judgment.ts` is new there and decides over the versions of one package: the order in which `bell` tries its candidates, and what a range takes or why it takes nothing. Its rules stand in `resolve.ts` and `published-package.ts` of the CLI today and move out of both.

`bell` and the extension both need them. `packages/contract` cannot take them, because the refusals build on the type `MissingCombination` of the resolver, which imports the contract.

**`packages/contract` gains five small facts two programs share**: the text of strangers made safe, the words of a deprecation, the caret range, the origin of a registry, and a fetch with a deadline.

**`packages/release` bundles any app.** One core clears the folder, bundles, writes the notices, and reports. The entry point of the two Node.js programs stays on top of it, since both share its format, shebang, and shim.

**`packages/child-process` gains the registry of a spec** beside the loopback server it stands on.

## 2. What the codebase holds, and what happens to each home

| Concept | Home today | Planned |
| --- | --- | --- |
| Client of the registry | `packages/contract/src/client.ts` `createRegistryClient` | Reused as it stands, with `token: null`. No second client. |
| Request with a deadline | `apps/kit-publisher/src/deadline-fetch.ts` `createDeadlineFetch` | Moves unchanged to `packages/contract/src/deadline-fetch.ts`; the kit publisher and the extension import it. It still follows redirects, which the kit publisher needs. |
| Address of the registry | `apps/cli/src/lib/registry.ts` `parseRegistryUrl` | The rule becomes `findRegistryOrigin(text): string \| null` in `packages/contract/src/registry-origin.ts`. `parseRegistryUrl` stays in the CLI, calls it, and words its own error, which names `--registry`. |
| Is a version a candidate, and why not | `apps/cli/src/resolve/version-refusals.ts` | Moves whole to `packages/resolver/src/version-refusals.ts` with its spec. |
| The platform check of a version as a refusal, and its words | `findPlatformRefusal`, `formatVersionRefusal` of the same file; `formatCompilerText` of the contract for a compiler | Reused for the hover: `entry-judgment.ts` asks the first, `hover-text.ts` calls the other two. No second mapper of the states of a check. |
| Which candidate `bell` tries first | `apps/cli/src/resolve/resolve.ts` `platformTierRanks`, `getPlatformTierRank`, `orderCandidates` | Move to `packages/resolver/src/range-judgment.ts`. `resolve.ts` calls `orderCandidates` with its locked version, and `getPlatformTierRank` for the versions it passed over; the ranks themselves stay private. |
| What a range takes, and what holds it back | `apps/cli/src/resolve/published-package.ts` `loadNotTakenError`, `formatYanks`, `formatRefusals`, `findFirstReleaseAgeEnd` | `judgeRange(params: { context; name; document; range }): RangeJudgment` in `range-judgment.ts`, with `formatHeldBackVersions(heldBack)` and `findFirstReleaseAgeEnd`. `loadNotTakenError` calls `judgeRange`. The short text for the one version a person named stays in `published-package.ts`. `buildUnresolvableError` of `resolution-errors.ts` judges several requirements at once and stays as it is. |
| Which range counts under an override | `packages/contract/src/manifest.ts` `getEffectiveRange`, asked by the search and by the check of a lockfile | Reused. An entry is overridden exactly where it answers an `overriddenRange`. |
| Remaining time as text | `apps/cli/src/lib/format-remaining-time.ts`, used by the refusals alone | Moves beside them into `packages/resolver`. |
| The registry entry of a lockfile | `apps/cli/src/lib/locked-packages.ts` `findLockedRegistryPackage`, `LockedRegistryPackage` | Moves to `packages/contract/src/lockfile.ts`, since the refusals and the CLI read it. |
| Text of strangers | `apps/cli/src/resolve/foreign-text.ts` | Moves whole to `packages/contract/src/foreign-text.ts`, beside the expression it imports from there. |
| Words of a deprecation | `apps/cli/src/output/version-notice-text.ts` | Moves whole to `packages/contract/src/version-notice-text.ts`. |
| Caret range | written twice: `apps/cli/src/commands/add.ts:118`, `apps/cli/src/resolve/release-age-exclusion.ts:65` | `buildCaretRange(version): Range` in `packages/contract/src/versions.ts`, used in both and in the extension. |
| The listed toolchain of a pin | `apps/cli/src/resolve/toolchain-lock.ts`, inside `lockListedToolchain` | `isToolchainOfPin` and `findPinnedToolchain(toolchains, pin): ImportedToolchain \| null` move to `packages/contract/src/listed-toolchains.ts`; `lockListedToolchain` calls the second. |
| Spec builders of a package document | twice: `packages/contract/src/package-document.fixtures.ts` `buildSpecVersionEntry`, `apps/cli/src/testing/package-documents.ts` | One home, the fixtures of the contract: the builders of a version, a check, and a document move there, and `buildSpecPackageVersion` parses `buildSpecVersionEntry(version, fields)` with only the fields it sets otherwise. `specAcceptedElsewhereRefusal` alone names a type of the refusals and goes to `packages/resolver/src/version-refusals.fixtures.ts`. What needs `@rattlebell/archive` (`buildSpecIntegrity`, `buildSpecAgedPackageDocument`) stays in the CLI. |
| A registry on the loopback for a spec | `apps/cli/src/testing/published-programs.ts` `startSpecRegistry`, `answerJson`, on `startLoopbackServer` of `packages/child-process` | Both move to `packages/child-process/src/spec-registry.fixtures.ts`, beside `startLoopbackServer`; `published-programs.ts` and the start spec of the extension import them. |
| A temporary folder of a spec | `packages/child-process/src/temporary-folder.fixtures.ts` `createTemporaryFolder` | Reused for the unpacked `.vsix` and the data of VS Code. |
| Bundle with notices | `packages/release/src/bundle-node-app.ts` `bundleNodeApp`, `reportNodeAppBundleFailures`, and the same skeleton in `apps/cli/build.ts` and `apps/checker/build.ts` | `bundle-app.ts` holds `bundleApp(params): Promise<void>`: it clears the folder of the out file, bundles with the format, target, banner, external modules, and main fields it is given, writes the notices, and on a failure prints each one and sets the exit code. `bundle-node-app.ts` stays as the entry point of the two Node.js programs. `apps/vscode/build.ts`, the only caller of its form, passes its data to `bundleApp` itself. The outcome type and the exported report go. |
| Licence texts beside a package | `apps/cli/build.ts` | `copyLicenceTexts(folderPath)` in `packages/release`, called by `apps/cli` and `apps/vscode`. |
| JSON Schema | `packages/contract/schema/rattlebell.json` | Copied into `dist` by the build and named by `contributes.jsonValidation`. |
| Newest version a reader sees | `packages/contract/src/package-document.ts` `findNewestResolvableVersion`, the rule of the package page and `bell info` | Reused for the hover. |
| Package page, display name, manifest lists, search text | `web-paths.ts`, `names.ts`, `manifest.ts`, `package-search.ts` of the contract | Reused. |
| Quoting for a shell | `apps/cli/src/lib/shell-arguments.ts`, POSIX alone | Not used: the commands start `bell` with a list of arguments and no shell. |
| Edit of one value in place | none, `bell` rewrites the file whole | New in the extension, as a text edit of the span of the value. |
| JSON with positions | none | The library `jsonc-parser` 3.3.1. |

`MANIFEST_FILE_NAME` moves to a file of its own, `packages/contract/src/manifest-file-name.ts`, and `manifest.ts` exports it on, because the entry of the extension needs the name without loading zod.

The behaviour of `bell` stays the same with every move: the same texts, codes, and versions taken. Without a project nothing is waived, so every candidate is accepted, and the order of `orderCandidates` is newest first, which is the version `loadNotTakenError` picks now.

## 3. The extension

```text
apps/vscode/
  package.json          the manifest of the extension; `publisher` stands here alone
  build.ts              dist/extension.cjs, the schema, LICENSE, NOTICE, THIRD-PARTY-NOTICES
  README.md RELEASING.md
  vitest.config.ts      the specs of src; vitest.start.config.ts the one of e2e
  src/extension.ts      the entry: loads the rest at the first open rattlebell.json or command
  src/core/             pure: imports neither `vscode` nor `node:` nor an outer folder, reads no clock
    manifest-text.ts        text to a reading with spans; the cursor in a list
    entry-judgment.ts       which entries need a lookup; an entry and its document to its judgment
    completion-choices.ts   listings to names, a document to ranges
    hover-text.ts           a judgment to Markdown whose foreign text is escaped
    bell-arguments.ts       a command to the arguments of `bell`
  src/registry/package-lookup.ts   the client, a cache with an age, the toolchain list
  src/editor/           the shell over `vscode`
    settings.ts manifest-reading.ts marks.ts completion.ts hover.ts quick-fix.ts
    commands.ts rattle-recommendation.ts manifest-features.ts
  e2e/start.spec.ts     the outer half: starts VS Code; e2e/suite.ts the half inside it
```

**Surface.** Three commands, three settings, one JSON Schema. The rest is reached through the providers of VS Code. Modules inside expose one function each, but for `entry-judgment.ts`, whose two are the two steps of one decision.

**Start.** `activationEvents` are `onLanguage:json` and `onLanguage:jsonc`; commands activate by themselves. The entry imports no zod: it registers listeners for documents that match `**/rattlebell.json` on disk, and loads `manifest-features.ts` by a dynamic import at the first one. The bundle is one minified CommonJS file, about 530 kB, 120 kB compressed, zod being most of it.

**Lowest VS Code: 1.101**, the first on Node.js 22.15, which is also the lowest Node.js of `bell`, so the shared code runs on what CI already tests. The number stands in `engines.vscode` alone.

### What a range takes

The extension reads `rattlebell.json` and the registry, and no lockfile. So it judges what the range of an entry takes by the rule of `bell` itself, `judgeRange` of `packages/resolver`, with the pin, the waiving lists, and the release age of the open file. `RangeJudgment` is a union on `kind`:

- `unsatisfied`: no published version satisfies the range, such as `^9.0.0` of a package at 1.2.0. `judgeHeldBackVersions` is never asked about an empty list.
- `held-back`: published versions satisfy it and none is a candidate, with the `HeldBackVersions` that say why: all yanked, not accepted, or one that only has to come of age.
- `taken`: the first version in the order of `orderCandidates` that satisfies it. The platform tier stands before the version number there, so in `unsafeDependencies` an accepted 2.0.0 is taken before an unchecked 3.0.0.

It judges one package by itself. That a graph lets no combination stand is the business of `bell install`.

**The best version** of an entry is what `judgeRange` takes for `*`: never a prerelease, and never a version an install refuses by itself.

### The rules of a mark

- **takes nothing**: the range is `unsatisfied`, or `held-back` by yanks or by the platform check. The message says that no published version satisfies the range, or names the versions held back with the reason in the words of `bell`, by `formatHeldBackVersions`. Where one version only has to come of age, waiting is enough: no mark, and the hover says when, by `findFirstReleaseAgeEnd`.
- **deprecated**: the version the range takes is deprecated.
- **newer**: the best version is newer than the version the range takes. It is then outside the range, since the range would take it else.
- The **new range** of a quick fix is what `bell add <name>` writes: the caret range of the best version; in `failedProofDependencies` the exact version, the only form the list takes. There is no quick fix where the best version is missing, deprecated, already what the range takes, or older than it.
- An entry of `overrides` is judged like one of a dependency list, because its range is the one that counts.
- An entry of a dependency list for which `getEffectiveRange` answers an `overriddenRange` has no mark, and its hover names the override. An override of the same text replaces nothing, so both entries are judged.
- takes nothing and deprecated are diagnostics of severity Information, the second with the tag Deprecated; newer is a Hint. Each carries its reason as text.

### What the hover shows

For every entry the display name with the link to its page. For a judged one besides:

- the **description** and the **platform check** of the version the range takes, and of the newest version where it takes none. The check reads as proved with its compiler, or as the refusal in the words of `bell`.
- the **newest version** of the package by `findNewestResolvableVersion`, the one its page and `bell info` name, with the reason where `bell` would not take it, such as its release age.
- what the range takes, or why it takes nothing, the time a version comes of age among it, and the deprecation.

For an overridden one the range of the override. For one that was not judged, the reason.

### Completion of a range

The candidates in the order of `bell`, the best version first, then the versions held back, newest first, each with its reason beside it. Yanked and unpublished versions are left out. In `failedProofDependencies` each is an exact version.

### Types at the edges

- The text of the file is parsed into `ManifestReading`, each part by the schema of its key alone, so a half-typed file still reads:
  - `entries: ManifestEntry[]`, each with its list, its branded `PackageName`, the span of its key and of its value, and a value that is a union on `kind`: `range` with a branded `Range`, `path`, or `unreadable`.
  - `rules`: a union on `kind`. `readable` holds the `SearchRoot` that `judgeRange` takes, built from the entries that read, the release age settings, and the overrides, and the pin as a branded `CompilerPin` or null for a file without one. `unreadable` names the key that does not read: `rattle`, `minimumReleaseAgeHours`, `minimumReleaseAgeExclude`, or `overrides`. A half-typed pin therefore never counts as no pin.
- `ManifestCursor`: `name` or `range`, with the list, the typed text, and the span to replace; null elsewhere.
- `EntryPlan`, the answer of the first step of `entry-judgment.ts`, `planEntry(reading, entry)`, a union on `kind`:
  - `settled`: the judgment stands without a lookup, `overridden` or `unjudged`.
  - `lookup`: the name, the range, and the readable rules, which the second step needs.
- `LookupFailure`, a union on `kind`: `lookups-off`, `registry-failed` with the error of the client, `compiler-not-listed` with the pin. `EntryLookup`, what the shell learned for a plan of the kind `lookup`, is `answered` with the document and the compiler of the pin, or a `LookupFailure`.
- `EntryJudgment`, the answer of the second step, `judgeEntry(plan, lookup, now)`, a union on `kind`:
  - `judged`: the `RangeJudgment`; the described version, null for a package without a published version; the newest version with its refusal or null; `marks: EntryMark[]`; and `newRange: Range | null`. The described version holds its platform check as a union on `kind`: `proved` with the `CompilerIdentity` of the check that counts, or `refused` with the `VersionRefusalNotAccepted` that `findPlatformRefusal` answers.
  - `overridden`: the range of the override.
  - `unjudged`: a reason that is a `LookupFailure`, which passes through as it is, or one of the file itself: `path`, `unreadable-value`, or `unreadable-rules` with the key.
- `EntryMark` is a union on `kind`: `takes-nothing`, `deprecated`, `newer`, each with what its text needs.
- Every answer of the registry is parsed by the client. The address of the registry passes `findRegistryOrigin`.

`entry-judgment.ts` alone decides which entries are looked up and how each is judged. The shell looks up exactly the plans of the kind `lookup`. `marks.ts`, `quick-fix.ts`, and `hover-text.ts` read the judgment and decide nothing again.

### Core and shell

Each decision above is a pure function over the reading, the lookup, and the time. The shell loads the documents, reads the clock, calls the core, and draws. No port: the two steps of `entry-judgment.ts` stand before and after the lookup, so nothing in the core drives I/O.

## 4. Security

- `rattlebell.registry` and `rattlebell.registryLookups` have the scope `application`, `rattlebell.bellPath` the scope `machine`: VS Code takes none of them from a workspace. So no workspace can turn the lookups on again either.
- Lookups run only for an open document `rattlebell.json` of the scheme `file`. They send two things: the name of each entry whose plan is `lookup`, and the start of a name while it is typed in a list. So the names of a path dependency, of an unreadable entry, and of a file whose rules do not read stay on the machine. An overridden entry of a dependency list is not looked up either; its name leaves the machine through the entry of `overrides`, which is. Where the file pins a compiler, the list of toolchains is read too, a request that carries nothing of the file. The specs of the core hold which entries are looked up.
- The requests carry no token and follow no redirect: the fetch that `package-lookup.ts` hands to `createRegistryClient` sets `redirect: 'error'` around the deadline fetch, so no answer of the registry carries a name to another host. A spec holds it.
- Foreign text becomes one line by `toOneLine`, and in the hover each character that is no letter, digit, or space becomes a character reference, so it forms no Markdown, no link, and no image. The hover is not trusted and takes no HTML. Its one link is built from a branded name and the origin of the registry. Diagnostics and completion items are plain text by their type.
- `bell` starts only by a command of the user, as a task with `ProcessExecution`: a program and its arguments without a shell, in a terminal that opens and stays. The command is off in a workspace that is not trusted, by `enablement` and by a check when it runs, since another extension can call it. Its folder is that of the active file, else of the one the user picks; `bell` finds the project above it.
- No telemetry, and no log beyond an output channel on the machine.

## 5. Failures

- The registry does not answer, or answers with an error, such as an unknown package: `unjudged` with that error, so no marks and no completion of ours, and the hover says why; one line goes to the output channel, written by `package-lookup.ts`, which decides it. The next look after 30 seconds asks again; an answer stands for 5 minutes.
- A pinned compiler the registry does not list: `unjudged`, since no version can be judged for it.
- A pin, a release age, or an override that does not read yet: `unjudged` with the key, until it reads.
- An address that is no https origin: no lookups, and one warning that names the setting.
- `bell` is not found: VS Code says so in the terminal of the task.
- No local folder, or a workspace that is not trusted: a message that says what to do.
- A missing notice of a bundled package fails the build, as for the CLI.

## 6. Recommendation of the Rattle extension

The README and the docs page name `RattleFoundation.rattle`. Once per installation, at the first open `rattlebell.json` and only where it is absent, a message offers to show it. No `extensionPack` and no `extensionDependencies`, which would install it.

## 7. Package, CI, docs

- Script `package`: the build, then `vsce package --no-dependencies` into `dist/rattlebell-vscode.vsix`. `@vscode/vsce` 4.1.1, `@vscode/test-electron` 4.0.0, `@types/vscode` 1.101.0, and `jsonc-parser` 3.3.1 are pinned.
- **The start in a real VS Code** is a vitest spec, `e2e/start.spec.ts`, with a config and a script `test:start` of its own, outside what `pnpm run test` takes. It unpacks the `.vsix` into a temporary folder, starts the lowest VS Code that `engines.vscode` names, once trusted and once not, against `startSpecRegistry`, and runs `e2e/suite.ts` inside it. The requests the registry recorded prove that nothing but names left.
- CI gains the job `vscode`: it packs the `.vsix`, uploads it as an artifact, and runs `test:start` under xvfb. It holds no secret and names no version of VS Code.
- `apps/vscode/README.md` is the one home of what the extension shows and what it sends, and `package.json` of its settings, which VS Code shows from there. `docs/vscode.md`, in the group Projects after `manifest`, says how to try the `.vsix`, names `RattleFoundation.rattle`, says that `json.schemas` stays the way without an extension with a link to its section in `docs/manifest.md`, and links the README for the rest. `docs/manifest.md` links the page. `CONTRIBUTING.md` and `README.md` gain the part.
- `apps/vscode/RELEASING.md` says how a release would go: the open publisher and its one place, the trusted publishers of the Marketplace and of Open VSX, `vsce publish --oidc` and `ovsx publish --trusted-publishing`, whose flags are checked. No workflow publishes.
- `eslint.config.ts`: `apps/vscode/src/core/**` joins the pure files. `restrictedFolders` gains `apps/vscode/src/core/`, which refuses `vscode`, `../registry/`, `../editor/`, and `../extension.ts`, and `apps/vscode/src/registry/`, which refuses `vscode` and `../editor/`. So of `src`, only `src/editor/**` and `src/extension.ts` import `vscode`.

## 8. Parts

The session writes first: `package.json`, `tsconfig.json`, the lockfile, `pnpm-workspace.yaml`, the entries of `eslint.config.ts`, and the types of `src/core` that the parts share.

| Part | Owns | Builds on | Lines |
| --- | --- | --- | --- |
| A shared rules | the moves in `packages/contract`, `packages/resolver`, `packages/child-process`, `apps/cli/src`, `apps/kit-publisher` | nothing | 1100 |
| B core of the extension | `apps/vscode/src/core/**` with specs | A | 1300 |
| C shell of the extension | `apps/vscode/src/extension.ts`, `src/editor/**`, `src/registry/**`, `e2e/**`, its two vitest configs | A, the types of B | 1100 |
| D package and docs | `packages/release/**`, `apps/cli/build.ts`, `apps/checker/build.ts`, `apps/vscode/build.ts`, its README and RELEASING, `ci.yml`, `docs/**`, `CONTRIBUTING.md`, `README.md` | nothing | 600 |

A and D start first, B and C once A stands.

Not part of the work: a language server, a web extension, the lockfile in the editor, a workflow that publishes, an icon.
# Finding packages

This page explains how to find a package of the registry with `bell search`, `bell info`, and the website.

Both `bell search` and the website find a package by its name, its keywords, its owner, and its description.

## How a package matches

A package matches when each word you type is the start of a word in its name, its keywords, its owner, or its description. Upper and lower case are alike, and so are `my-json` and `my_json`. A word is read as a package name, so `@acme/` finds the packages of the scope `acme`. A search takes at most 8 words and 105 characters.

The closest match comes first: a name that is the word itself, then the start of a name, a word in a name, a keyword or the owner, and the description. Of two equal matches, the package with more weekly downloads comes first. A package the [platform check](/docs/platform-checks#the-states) refused, or one without a version to install, comes after the others of its kind of match.

When hardly any package matches, a few with similar names follow, so a typing mistake still finds its package.

## bell search

```sh
bell search file
bell search file --all
bell search http client
bell search @acme/
bell search --keyword parser
bell search file --keyword parser
bell search --sort newest
bell search --sort weekly-downloads --keyword parser --all
```

`bell search <word>...` lists the 20 closest matches and says when more packages match. Without a word, `bell search` lists every public package of the registry in the order of their names.

Use `bell search <word>... --all` to follow every page the registry offers, in the same order. It also works with `--keyword`. Each further page takes another request. A word search can reach at most 220 matches, so add another word to narrow a wider search. If a page fails, the command reports the error and gives no partial list.

`bell search --keyword <keyword>` lists every package that indexes the keyword, in the order of their names. The keyword is read in its normal form, so `--keyword "Machine Learning"` finds the packages of `machine-learning`; which keywords of a package the registry indexes is explained under [keywords](/docs/manifest#keywords). With a word as well, it lists the 20 closest matches among the packages of the keyword.

To browse the registry in a different order, use `bell search --sort <ranking>`. It lists the first 50 packages. Add `--all` for every page the registry offers, or `--keyword <keyword>` to rank only packages with that keyword. Ties go by package name.

- `stars` shows the most starred packages first.
- `score` shows the highest [scores](/docs/package-scores) first. Packages without a score come last.
- `newest` shows the most recently introduced packages first. It uses the UTC date of the first publication, so releasing another version keeps the package in its place.
- `weekly-downloads` shows the packages with the most [weekly downloads](/docs/downloads#the-numbers) first.

Word searches always put the closest matches first. Combining words with `--sort`, naming an unknown ranking, giving a keyword with no normal form, or writing too many words or characters fails with `invalid-request` before `bell` asks the registry.

Each line shows the name, the newest published version that is not yanked, and the description. When the registry supplies [scores](#the-score-of-a-package) or [star counts](#the-stars-of-a-package), they appear in their own columns. A dash means the figure is unavailable. A zero is a measured value.

```sh
$ bell search file
Package           Version  Score  Stars  Description
file_path         1.2.0    87.4   12     Paths of files, parsed and joined without surprises.
@acme/file_watch  0.3.1    -      0      Watches a folder for changed files.
```

A package whose every version was unpublished or [yanked](/docs/unpublishing#yanking) shows `no version to add` in place of its version. One whose proof the platform check refused shows `(the platform refused its proof)` behind its version. A score always belongs to the newest version the platform accepted, which can be older than the one listed. When no package matches, `bell search` says so.

With `--json`, the result holds the words as the registry read them in `query`, the keyword in its normal form or `null`, and each package with its name, owner, description, newest published version that is not yanked, the [state of the platform check](/docs/platform-checks#the-states) of that version, the [score](/docs/package-scores) of the package or `null`, the number of its [stars](#the-stars-of-a-package) or `null`, the time of its last change, and its weekly downloads. `hasMorePackages` says whether more packages match than `packages` holds, and `similarPackages` holds the packages with similar names; see [JSON output](/docs/json-output).

### Private packages in a search

When you may read [private packages](/docs/publishing#private-packages), `bell search` lists those that match in a section of their own, without stars and downloads. It matches them on your machine. When a word is the full name of a private package, `bell` sends no search to the registry. With `--sort`, it lists public packages alone, since the rankings are public.

## bell info

```sh
bell info @acme/file_path
```

If the registry has no package by that name, `bell info` asks the same registry for similar names and shows them in the error. It skips this search [offline](/docs/offline).

`bell info <name>` shows one package:

- the scope that owns it;
- its [weekly downloads](/docs/downloads#the-numbers);
- the repository and the keywords of its newest published version that is not yanked;
- where its owner [deprecated](/docs/deprecating) published versions, whether that is every one or how many, with the message and the package to use instead;
- each published and unpublished version, its state, the UTC time of publication, the publisher and the [state of its platform check](/docs/platform-checks#the-states) for a project without a pin.

The Publisher column identifies how each version reached the registry. A token shows the account's GitHub login and the kind of token, `cli` or `ci`. With [trusted publishing](/docs/trusted-publishing), it shows `GitHub Actions`. The repository, the workflow file and any environment of the job follow the platform check on the same row.

For a deprecated version the line also gives the date of deprecation. For a yanked version it gives the date and message of the yank. For a published version that is still too young and has no yank it says when the version reaches the [minimum release age](/docs/dependencies#minimum-release-age). Inside a project its `rattlebell.json` sets that age. Outside a project the age is 72 hours.

```text
$ bell info @acme/file_path --plain
@acme/file_path
Owner             acme
Newest            1.3.0
Repository        https://github.com/acme/file_path
Keywords          path, file
Weekly downloads  1,204
Version  State        Published                 Publisher             Platform check
1.1.0    published    2026-09-14T08:02:11.000Z  -                     accepted
1.1.1    unpublished  2026-09-15T10:40:57.000Z  octo-cat (cli token)  refused
1.2.0    published    2026-10-03T16:25:30.000Z  octo-cat (ci token)   accepted        yanked 2026-10-20T09:12:04.000Z: Breaks joins on Windows. Use 1.2.1.
1.2.1    published    2026-10-21T11:03:48.000Z  GitHub Actions        accepted        acme/file_path, publish.yml
1.3.0    published    2026-11-02T08:30:00.000Z  GitHub Actions        accepted        acme/file_path, publish.yml, environment production
```

The versions stand in the order of their numbers, the lowest first. A dash in the Publisher column means that the registry recorded no publisher for that version. A package without a published version that is not yanked shows no repository and no keywords. When the registry does not answer the weekly downloads, `bell info` shows the package without them. A name the registry does not hold fails with `not-found`, and so does a private package you may not read.

For a [private package](/docs/publishing#private-packages) you may read, a row says that it is private. It has no weekly downloads and no stars.

An unpublished version keeps its line, because its number stays taken; see [Unpublishing](/docs/unpublishing).

### Score and stars

```sh
bell info @acme/file_path --stats
bell info @acme/file_path@1.2.3 --stats --json
```

Add `--stats` to see the [contract score](/docs/package-scores) and how many accounts have starred the package. The score names the version it measures, even when you ask about a different version. The star count covers the whole package.

Only `--stats` makes the two extra requests. If one fails, you still see the other figure and the package. Both figures are unavailable [offline](/docs/offline). The [JSON result](/docs/json-output) includes the levels behind the score.

### Programs of a package

When the platform check for the version in the heading lists [programs](/docs/published-programs), `bell info` shows their names and targets. Ask for `bell info <name>@<version>` to see the programs of a different version. The table leaves out yanked and unpublished versions.

A **proved file** comes from the registry. A **local build** needs a toolchain on the target machine. A **withheld** file is unavailable from the registry, though a local build may be possible on another target. A **blocked** program cannot be run with `bell x`.

Where the check accepted several combinations of dependencies, the last column counts how many give that row. For example, `1 of 2` means the versions below the package can change which programs you get. This listing reads the package document without resolving dependencies or downloading any program.

### The check of one version

```sh
bell info @acme/file_path@1.2.3
```

Give an exact version to see its row and the latest run of the platform check for that row. For a refused proof, the report names the unproved goals the registry lists, with their functions and source locations. Weekly downloads still count the whole package.

The table gives the state used to decide whether to take the version. A later run can be queued or running while an earlier verdict still counts. With `--offline`, only the saved table is available. If the registry cannot supply the latest run, `bell` says so and keeps the table. A version missing from the package document ends the command with `version-unsatisfied`.

To see the functions a package offers, with their contracts, run `bell docs <name>`; see [Documenting](/docs/documenting).

## The website

The search stands in the header of every page and suggests packages while you type. Enter lists the closest matches on the page [/packages](/packages), 20 to a page, as described under [how a package matches](#how-a-package-matches).

Without a text, [/packages](/packages) lists every package in the order of their names, and `/packages?keyword=parser` those of the keyword `parser`. Each entry shows the name, the newest published version that is not yanked, the description, the owning scope, the number of [stars](#the-stars-of-a-package), and the weekly downloads, and links to the page of the package. A change of a package reaches the search within a few minutes.

The page of a package is `/packages/<name>`, by its crate name, such as `/packages/acme__file_path`. It has a sidebar and a main column. On a phone, the sidebar stands above the main column in a compact form.

The sidebar shows, in this order:

- the line that adds the package to a project, such as `bell add @acme/file_path`, with a button that copies it;
- the [score](/docs/package-scores);
- the number of its [stars](#the-stars-of-a-package), and the button that gives it yours;
- the weekly downloads, with a line of the last 52 weeks;
- the repository;
- the owning scope;
- the link to the files of the newest published version that is not yanked;
- the three newest versions, with a link to all of them.

The main column shows, in this order:

- the [README](#the-readme-of-a-package);
- the score, with a badge for each metric and the level of each dimension;
- the newest published version that is not yanked, in detail: its description, license, publisher, repository, keywords, targets, integrity, dependencies, the [state of its platform check](/docs/platform-checks#the-states), and the proof status its publisher declared, which the registry has not verified;
- the Markdown line of the download badge, for a README;
- every version, the newest first, with its state, the time it was published, its size, its weekly downloads, and, for a yanked version, the time and the message of its yank.

In the sidebar, the link `Browse <version>` under "Files" opens the files of the newest published version that is not yanked, so you can read its source before you depend on it. The files of a version are at `/packages/<name>/versions/<version>/files`, one folder at a time: folders first, each with the count and size of its files, then the files with their sizes, and the path of the folder above with a link to each folder of it. A file is at `/packages/<name>/versions/<version>/file/<path>` and shows as plain text, never rendered as HTML or Markdown. Each line number links to that line, such as `#L12`. A file larger than the registry shows, or one that is no UTF-8 text, shows its size instead; the tarball of the version holds it. Bidirectional control characters, which can make source read differently from what it compiles to, show as markers naming their code point, and a line above the text says the file holds them.

Each keyword the registry indexes links to the list of the packages of that keyword. A package without a published version that is not yanked shows no install line, no README, and no detail. The repository is a link only when it is an `https` or `http` URL; the link shows the address it opens. How the downloads are counted is explained in [Downloads](/docs/downloads).

### The README of a package

The page of a package shows the README of its newest published version that is not yanked: the Markdown file the package names as [readme](/docs/manifest#readme), or else the `README.md` at its root. A package with neither has no README. The file comes from the published package and never from its repository, so it is the text that belongs to that version.

- Raw HTML in the file is left out.
- A link to a file of the package leads to that file in the file browser.
- An image on another host loads through the registry, so no other host learns your IP address.

### The score of a package

The score says how much the contracts of a package tell you, from 0 to 100 with one decimal place; [Package scores](/docs/package-scores) explains it. The website shows it:

- on the home page, whose card "Highest score" names the packages with the highest ones;
- on [/trending](/trending), beside the packages with the most weekly downloads and the newest ones;
- on [/packages](/packages), which also sorts by score, the highest first and the packages without one last;
- on the page of a package, and in the preview image of a link to it;
- in the suggestions of the search.

`bell search` shows the score beside the package. In `bell search --json`, `score` holds the whole part and `scoreTenths` holds the score in tenths of a point. Use [bell info --stats](#score-and-stars) to see which version earned it.

### The stars of a package

With a star you show that you like a package. To give one, sign in and use the button on the page of the package; the same button takes your star back. An account gives a package one star at most.

The number of stars is public and covers all time, unlike the weekly downloads. Who gave a star is not public: nobody else sees that one is yours. Your own account shows you the list of the packages you starred.

The home page and [/trending](/trending) name the packages with the most stars, and [/packages](/packages) also sorts by stars, the most first. Stars do not change the order of a search; see [how a package matches](#how-a-package-matches).

`bell search` and [bell info --stats](#score-and-stars) show the number of stars. In `bell search --json`, each listing holds it in `starCount`.

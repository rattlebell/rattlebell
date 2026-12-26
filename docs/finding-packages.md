# Finding packages

This page explains how to find a package of the registry with `bell search`, `bell info`, and the website.

`bell search` finds a package by the start of its name, by a keyword, or by both. The search of the website also finds it by a word inside its name, by its owner, and by its description.

## bell search

```sh
bell search file
bell search @acme/
bell search --keyword parser
bell search file --keyword parser
```

`bell search <query>` lists every package whose name starts with the query, in the order of their names. The query is read as a package name: it is turned to lower case, `@scope/` becomes `scope__`, and each hyphen becomes an underscore, so `@acme/` lists every package of the scope `acme`. Without a query, `bell search` lists every package of the registry. It takes at most one query.

`bell search --keyword <keyword>` lists every package that indexes the keyword, in the order of their names. The keyword is read in its normal form, so `--keyword "Machine Learning"` finds the packages of `machine-learning`; which keywords of a package the registry indexes is explained under [keywords](/docs/manifest#keywords). With a query as well, it lists only the packages of the keyword whose name starts with the query. A keyword that has no normal form fails with `invalid-request` before `bell` asks the registry.

Each line shows the name, the newest published version that is not yanked, and the description:

```sh
$ bell search file
file_path 1.2.0: Paths of files, parsed and joined without surprises.
@acme/file_watch 0.3.1: Watches a folder for changed files.
```

A package whose every version was unpublished or [yanked](/docs/unpublishing#yanking) shows `(no version to add)` in place of its version. When no package matches, `bell search` says so.

With `--json`, the result holds the query as the registry read it, the keyword in its normal form or `null`, and each package with its name, owner, description, newest published version that is not yanked, the [state of the platform check](/docs/platform-checks#the-states) of that version, the time of its last change, and its weekly downloads; see [JSON output](/docs/json-output).

## bell info

```sh
bell info @acme/file_path
```

`bell info <name>` shows one package:

- the scope that owns it;
- its weekly downloads, which count the current UTC day and the six days before it;
- the repository and the keywords of its newest published version that is not yanked;
- every version, published or unpublished, with its state, the time it was published, in UTC, and its publisher: the GitHub login of the account that published it and the kind of token it used, `cli` or `ci`; then the [state of its platform check](/docs/platform-checks#the-states), as it reads for a project without a pin; a yanked version also with the time and the message of its yank.

```sh
$ bell info @acme/file_path
@acme/file_path, owned by acme
Weekly downloads: 1,204
Repository: https://github.com/acme/file_path
Keywords: path, file
Versions:
  1.1.0 published 2026-09-14T08:02:11.000Z, platform check: not-checked
  1.1.1 unpublished 2026-09-15T10:40:57.000Z by octo-cat with a cli token, platform check: refused
  1.2.0 published 2026-10-03T16:25:30.000Z by octo-cat with a ci token, platform check: accepted, yanked 2026-10-20T09:12:04.000Z: Breaks joins on Windows; use 1.2.1.
  1.2.1 published 2026-10-21T11:03:48.000Z by octo-cat with a ci token, platform check: accepted
```

The versions stand in the order of their numbers, the lowest first. A version published before the registry recorded publishers names none. A package without a published version that is not yanked shows no repository and no keywords. When the registry does not answer the weekly downloads, `bell info` shows the package without them. A name the registry does not hold fails with `not-found`.

An unpublished version keeps its line, because its number stays taken; see [Unpublishing](/docs/unpublishing).

## The website

The search stands in the header of every page and suggests packages while you type. Enter lists every match on the page [/packages](/packages), 20 to a page.

A package matches when each word you type is the start of a word in its name, its keywords, its owner, or its description. Upper and lower case are alike, and so are `my-json` and `my_json`. The closest match comes first: a name that is the word itself, then the start of a name, a word in a name, a keyword or the owner, and the description. Of two equal matches, the package with more weekly downloads comes first. A package the [platform check](/docs/platform-checks#the-states) refused, or one without a version to install, comes after the others of its kind of match. When hardly any package matches, the page shows a few with similar names below, so a typing mistake still finds its package.

Without a text, [/packages](/packages) lists every package in the order of their names, and `/packages?keyword=parser` those of the keyword `parser`. Each entry shows the name, the newest published version that is not yanked, the description, the owning scope, and the weekly downloads, and links to the page of the package. A change of a package reaches the search within a few minutes.

The page of a package is `/packages/<name>`, by its crate name, such as `/packages/acme__file_path`. It shows:

- the owning scope;
- the weekly downloads, with a line of the last 52 weeks;
- the line that adds the package to a project, such as `bell add @acme/file_path`;
- the newest published version that is not yanked, in detail: its description, license, publisher, repository, keywords, targets, integrity, dependencies, and the proof status its publisher declared, which the registry has not verified;
- the Markdown line of the download badge, for a README;
- every version, the newest first, with its state, the time it was published, its size, its weekly downloads, and, for a yanked version, the time and the message of its yank.

Below the detail of the newest published version that is not yanked, the link "Browse the files of <version>" opens the files of that version, so you can read its source before you depend on it. The files of a version are at `/packages/<name>/versions/<version>/files`, one folder at a time: folders first, each with the count and size of its files, then the files with their sizes, and the path of the folder above with a link to each folder of it. A file is at `/packages/<name>/versions/<version>/file/<path>` and shows as plain text, never rendered as HTML or Markdown. Each line number links to that line, such as `#L12`. A file larger than the registry shows, or one that is no UTF-8 text, shows its size instead; the tarball of the version holds it. Bidirectional control characters, which can make source read differently from what it compiles to, show as markers naming their code point, and a line above the text says the file holds them.

Each keyword the registry indexes links to the list of the packages of that keyword. A package without a published version that is not yanked shows no install line and no detail. The repository is a link only when it is an `https` or `http` URL; the link shows the address it opens. How the downloads are counted is explained in [Downloads](/docs/downloads).

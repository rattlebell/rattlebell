# Security advisories

This page explains what to do about a weakness in a published package: how to report it in private, when and how its owner files an advisory, and how the advisory is changed, withdrawn, and read.

## What an advisory is

An advisory says that some versions of one package have a known weakness, how bad it is, and which version fixes it. The registry gives it an id, such as `RATTLEBELL-2026-0001`. It is public at once, and it can be changed and withdrawn, but never deleted.

An advisory refuses no install: a version it reaches still installs, and the installs warn of it. [bell audit](/docs/installing#bell-audit) finds each locked version an advisory reaches and fails on it, and [bell audit --fix](/docs/installing#bell-audit---fix) moves the project off it.

## A weakness nobody knows yet

Keep it private until a fix is out, because everyone can read an advisory, also whoever wants to use the weakness.

In a package you own:

1. Fix it and [publish](/docs/publishing) the fixed version.
2. [File the advisory](#bell-advisory-file), with the fixed version as the end of its range.
3. [Yank](/docs/unpublishing#bell-yank) the affected versions, so new installs stay off them.

Once the advisory is filed and the platform accepted the fixed version, that version [skips the minimum release age](/docs/dependencies#the-fix-of-a-security-advisory) for everyone who has an affected one: `bell update` and `bell audit --fix` take it at once, also after the yank. Where the fix needs a new version of another package, both wait for the age of that one, 72 hours by default. Say in `--details` how to avoid the weakness for those who cannot move yet.

A new install takes the fix at once too, as long as it would take an affected version without it. Once every affected version is yanked, it would not. It then takes an older version no advisory reaches, or ends with `release-age-unmet` until the fix is old enough.

Your users see that the version skipped the age, how old it is, and the id, the severity, and the summary of the advisory. [Security](/docs/security#advisories) says what this exception costs.

In a package of someone else, report it to the owner in private, not in a public issue, so that the owner can publish a fix before the weakness is public. [bell info](/docs/finding-packages#bell-info) names the owner and the repository of a package.

For a weakness of `bell` or of the registry itself, [SECURITY.md](https://github.com/rattlebell/rattlebell/blob/main/SECURITY.md) of the repository says how to report it.

## A weakness that is public already

File the advisory at once, also without a fix, because waiting only keeps the users of the package from hearing of it. Leave the `<` out of [its range](#the-affected-versions), and say in `--details` how to avoid the weakness. Yank the affected versions too, if a new install should not take them. Once the fix is published, name it with [bell advisory change](#bell-advisory-change).

## Advisory, yank, or deprecation

- An **advisory** says what is wrong with a version that has a weakness, and which version fixes it. It warns the projects that lock the version, and fails their `bell audit`.
- A [yank](/docs/unpublishing#yanking) keeps new installs off a version that is broken or vulnerable.
- A [deprecation](/docs/deprecating) advises against a version that new installs may still take, such as one of a package that is no longer maintained.

A weakness often calls for an advisory and a yank of the affected versions together: the advisory says what is wrong, and the yank keeps new installs off.

## bell advisory file

```sh
bell advisory file @acme/file_path \
  --summary "A crafted path escapes the folder it is joined to." \
  --affected ">=1.0.0 <1.4.2" \
  --severity high
```

`bell advisory file <name> --summary <text> --affected <ranges> --severity <severity> [--details <text>] [--aliases <ids>] [--references <urls>] [--yes]` files an advisory for a package.

- `--summary` is required. It takes one line of at most 300 characters, without control characters and without characters that show nothing or reorder the text around them. About 120 characters read best in other tools.
- `--affected` is required and names [the affected versions](#the-affected-versions).
- `--severity` is required: `low`, `medium`, `high`, or `critical`.
- `--details` takes a text of at most 10000 characters, with line breaks, such as `--details "$(cat details.md)"`.
- `--aliases` takes at most 20 ids of the same weakness elsewhere, such as a CVE, separated by blanks: `--aliases "CVE-2026-12345"`.
- `--references` takes at most 20 `https` URLs without a user name, separated by blanks.

The command shows the advisory, how many versions it reaches, and the advisories the package has already. Then it asks, and files the advisory only on `y` or `yes`. `--yes` answers the question in a script. Without a person at a terminal and without `--yes`, the command ends with `confirmation-required` and files nothing.

It needs a login: a `bell login`, or a token of kind cli in `RATTLEBELL_TOKEN`; a CI token cannot file an advisory. Whoever may [yank](/docs/unpublishing#bell-yank) a version of the package may file, change, and withdraw its advisories. The operator of the registry can do so for any package.

## The affected versions

A range of `--affected` names the first affected version with `>=` and the first fixed one with `<`:

- `">=1.0.0 <1.4.2"`: from 1.0.0 on, fixed in 1.4.2.
- `"<1.4.2"`: from the first version of the package on, fixed in 1.4.2.
- `">=1.0.0"`: from 1.0.0 on, and no version fixes it yet.
- `"*"`: every version.
- `">=1.0.0 <1.4.2 || >=2.0.0 <2.1.0"`: two ranges, each with a fix of its own.

These rules hold:

- `||` joins at most 20 ranges. They stand in ascending order and neither overlap nor touch.
- A prerelease between the two bounds is affected, also `1.4.2-rc.1` with `<1.4.2`. The range of a [dependency](/docs/dependencies) treats prereleases differently.
- `^`, `~`, `<=`, and `x` are refused.
- A version published later that lies in a range is affected too. So once you publish a fix for a range without `<`, [change the advisory](#bell-advisory-change) to name it.
- When the ranges reach no version of the package, published or unpublished, the command fails with `version-unsatisfied` and changes nothing.

Put the ranges in quotes, because your shell reads `<`, `>`, `|`, `*`, and blanks itself.

## bell advisory change

```sh
bell advisory change RATTLEBELL-2026-0001 --affected ">=1.0.0 <1.4.3" --severity critical
```

`bell advisory change <id>` takes the options of [bell advisory file](#bell-advisory-file) but `--yes`, at least one of them. It needs the same login.

- An option you leave out leaves its field as it is.
- An option you give replaces the whole field, so `--affected` names every range again.
- An empty value clears the details, the aliases, or the references, such as `--details ""`.
- A withdrawn advisory can be changed too, for example so that its summary says why it was withdrawn.

## bell advisory withdraw

```sh
bell advisory withdraw RATTLEBELL-2026-0001
```

`bell advisory withdraw <id>` takes an advisory back for good, for example because the weakness turned out to be none. The advisory stays readable, marked as withdrawn, and reaches no version any more. The command needs the same login as `bell advisory file`. The version that fixed the weakness then [waits for the minimum release age](/docs/dependencies#the-fix-of-a-security-advisory) like any other.

## Reading advisories

```sh
bell advisory ls @acme/file_path
bell advisory info RATTLEBELL-2026-0001
```

`bell advisory ls <name>` lists every advisory of a package, the withdrawn ones included. `bell advisory info <id>` shows one advisory with its details. Both need no login. A [private package](#private-packages) has none. An id the registry does not hold fails with `advisory-not-found`.

The document of the package at the registry holds on each version the `advisories` that reach it, and `bell info --json` shows them. For the versions a project locks, [bell audit](/docs/installing#bell-audit) lists them, and [each install](/docs/installing#what-an-install-reports) warns of them.

[JSON output](/docs/json-output#security-advisories) names the fields of each result with `--json`.

## Private packages

A [private package](/docs/publishing#private-packages) has no advisories, because everyone can read an advisory. `bell advisory file` and `bell advisory ls` say so and end with `invalid-request`. To warn the readers of a weak version, [yank](/docs/unpublishing#bell-yank) it with a message that names the fixed one: their installs and their `bell audit` report the yank. Without an advisory, the fixed version waits for the [minimum release age](/docs/dependencies#minimum-release-age); [bell add --allow-young](/docs/dependencies#take-a-young-version-now) takes it sooner.

## The OSV form

The registry serves each advisory in the format [OSV](https://ossf.github.io/osv-schema/), for tools that read it, at `/api/v1/advisories/<id>/osv`:

```json
{
  "schema_version": "1.9.3",
  "id": "x_RATTLEBELL-2026-0001",
  "modified": "2026-12-02T10:00:00.000Z",
  "published": "2026-12-01T10:00:00.000Z",
  "aliases": ["CVE-2026-12345"],
  "summary": "A crafted path escapes the folder it is joined to.",
  "affected": [
    {
      "ranges": [{ "type": "SEMVER", "events": [{ "introduced": "1.0.0" }, { "fixed": "1.4.2" }] }],
      "database_specific": { "registry": "https://rattlebell.com", "package": "acme__file_path" }
    }
  ],
  "references": [{ "type": "WEB", "url": "https://github.com/acme/file_path/pull/12" }],
  "database_specific": { "severity": "high" }
}
```

OSV has a fixed list of ecosystems, and none of them is Rattle. So three things differ from what a tool may expect:

- The package and its registry stand in the `database_specific` of the entry in `affected`, not in a `package`.
- The id starts with `x_`, the mark of a database OSV does not list.
- The severity stands as a word in `database_specific.severity`.

`introduced` is `0` for a range from the first version on, and a range without a fix has no `fixed`. `details` stands there only when the advisory has some, and `withdrawn` holds the time of a withdrawal.

## A registry without advisories

Another registry, or an older one, may take no advisories. There, the commands of `bell advisory` end with `not-implemented`, and those that write change nothing.

The documents of its packages say nothing of advisories either, and neither does a document the store saved before its registry sent them, which a run with [--offline](/docs/offline) reads. `bell audit` then names the packages it has no word on. That is not the same as a registry that knows no advisory for them: one that reaches such a package would not show. It leaves the exit status as it is. No version of such a package skips the minimum release age.

A document that `bell` 0.14.0 saved is the exception: that version saved an empty list also where the registry sent none, so with `--offline` it reads as one without an advisory. The next run with a network loads the document again.

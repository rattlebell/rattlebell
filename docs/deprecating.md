# Deprecating

This page explains how the owner of a package marks it, or a range of its versions, as deprecated, what that changes, and where the message is shown.

## What a deprecation does

A deprecation tells everyone who uses a version that its owner advises against it, for example because the package is no longer maintained or because another one replaces it. It holds a message of one line and, where there is one, the successor: the package to use instead.

It only informs:

- A deprecated version still installs, and a new resolution still takes it. To keep new installs off a broken version, [yank](/docs/unpublishing#yanking) it.
- No command fails because of a deprecation, and none ends with another exit status.
- It has no window, and the owner can take it back at any time.
- A version can be deprecated and yanked at once, each with a message of its own.

## bell deprecate

```sh
bell deprecate @acme/http --message "No longer maintained." --successor @acme/fetch
bell deprecate "@acme/http@<2" --message "Version 1 gets no more fixes; move to 2."
```

`bell deprecate <name>[@<range>] --message <text> [--successor <name>]` deprecates a package or a range of its versions, and names the versions it marked.

- The message is required. It takes one line of at most 300 characters, without control characters and without characters that reorder the text around them.
- The successor is another package, never the deprecated one itself.
- A version that is deprecated already takes the new message and the new successor; a call without `--successor` leaves it none.
- It needs a login: a `bell login`, or a token of kind cli in `RATTLEBELL_TOKEN`; a CI token cannot deprecate. Whoever may [yank](/docs/unpublishing#bell-yank) a version of the package may deprecate it.

## The versions it marks

Without a range, it marks every published version, prereleases included.

With a range, it marks each published version that satisfies the range, by the rule the range of a [dependency](/docs/dependencies) follows. So a range holds a prerelease only where it names a prerelease of the same major, minor, and patch itself: `>=1.5.0-beta.1` holds `1.5.0-rc.1`, but `<2` and `*` do not. To mark one version alone, name it, such as `@acme/http@1.5.0-rc.1`.

Every other version stays as it is, deprecated or not, and a version published later is not deprecated. When the range holds no published version, the command fails with `version-unsatisfied` and changes nothing.

Put the argument in quotes when its range holds a character your shell reads, such as `<`, `>`, `*`, or a blank.

## bell undeprecate

```sh
bell undeprecate @acme/http
bell undeprecate "@acme/http@<2"
```

`bell undeprecate <name>[@<range>]` takes back the deprecation of the [same versions](#the-versions-it-marks): of every published one, or of those the range holds. A version that is not deprecated stays so. It needs the same login as `bell deprecate`.

## Where it is shown

`bell install`, `bell add`, `bell remove`, `bell update`, and `bell outdated` name each package whose locked version is deprecated once, below their other lines:

```text
▲ Deprecated: 1 package
  @acme/http 1.4.0, succeeded by @acme/fetch: No longer maintained.
  A deprecated version still installs as before
```

`bell outdated` names such a package also when it is on its newest version. [bell info](/docs/finding-packages#bell-info) says which versions of a package are deprecated.

With `--json`, the result of `bell install`, `bell update`, and `bell outdated` holds these packages as `deprecated`, and the result of `bell add` and of `bell remove` as `install.deprecated`:

```json
{
  "deprecated": [
    {
      "name": "acme__http",
      "version": "1.4.0",
      "deprecation": {
        "message": "No longer maintained.",
        "successor": "acme__fetch",
        "deprecatedAt": "2026-12-28T09:12:04.000Z"
      }
    }
  ]
}
```

`successor` is `null` when the owner named none. The document of the package at the registry holds the same `deprecation` on each version, and `null` on one that is not deprecated.

## A registry without deprecations

The registry at [rattlebell.com](https://rattlebell.com) does not take deprecations yet. Until it does, `bell deprecate` and `bell undeprecate` end with `not-implemented` and change nothing.

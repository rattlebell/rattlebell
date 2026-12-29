# Unpublishing

This page explains when a published version can be unpublished, what stays of it, and how a yank marks a version that new installs should no longer take.

## bell unpublish

```sh
bell unpublish file_path@1.2.0
```

`bell unpublish <name>@<version>` unpublishes one version of a package while its window is open.

## The window

A version can be unpublished within 72 hours of its publish, and only while no published version of its own owner depends on it; a version of another owner that depends on it does not hold it back. After that, the version is immutable.

## The number stays taken

The number of an unpublished version stays taken: it is never used again. To publish a fix, raise the version; see [Publishing](/docs/publishing).

## Yanking

A yank marks a published version as one that new installs should no longer take, for example because it is broken or vulnerable. The owner of the package yanks a version with a short message of one line, such as which version to use instead, and can take the yank back.

- A new resolution takes no yanked version: in `bell install` and `bell add`, a name the lockfile does not hold yet resolves to the newest version that satisfies its range and is not yanked. A name the lockfile holds keeps its locked version, also when that version is yanked.
- A publish takes no yanked version as the version that satisfies the range of a dependency.
- The version keeps its number and its tarball. A [lockfile](/docs/lockfile) that holds it keeps it and still installs it, also when a newer version exists; an install from a lockfile, frozen or not, never fails because of a yank.
- `bell install`, `bell add`, `bell remove`, and `bell update` report each package whose locked version is yanked, with the message of its yank, so the project learns what to move to. With `--json`, the result of `bell install` and of `bell update` holds the report as `yanks`, and the result of `bell add` and of `bell remove` holds it as `install.yanks`, inside [the result of their install](/docs/installing#what-an-install-reports).
- An exact version, such as `"1.2.0"`, is a range like any other: when it names a yanked version and no lockfile holds that version, the install fails with `version-yanked`. The install fails with the same error when every version that satisfies the ranges on a name is yanked; its message names each yanked version with the message of its yank. A range that no published version satisfies fails with `version-unsatisfied`, as before.
- The document of the package at the registry carries the message and the time of the yank, the package page shows them in its list of versions, and `bell info` shows them on the line of the version.
- The package list, the package page, `bell search`, and `bell info` name the newest version that is published and not yanked.
- A yank has no window and does not ask whether other versions depend on the version: both are the difference to an unpublish.
- A yank of a version that is yanked already replaces its message.
- Unpublishing a yanked version within its window removes the yank with the version.

The report names each such package with its locked version and the message of its yank. To read it, an install loads the document of each package of the registry in the lockfile, a frozen install too; with [--offline](/docs/offline) it reads the one the store loaded last, which knows no later yank. The report names a package of `unsafeDependencies` or `failedProofDependencies` whose document did not load as unchecked, since its yank is unknown; for every other package, see [Platform checks](/docs/platform-checks#what-an-install-takes). In the `--json` result, the report holds `yanked`, each entry with `name`, `version`, and `yank` with `message` and `yankedAt`, and `unchecked`, the packages of these two lists whose yank is unknown.

[bell audit](/docs/installing#bell-audit) lists the yanked and the unpublished versions of a lockfile without an install, each with the path that brings it in and how to move off it.

The resolution and the report are work of the client. A `bell` from before yanking was added still resolves to a yanked version and reports none; update `bell` to get the behavior this page describes.

To advise against a version that new installs may still take, such as one of a package that is no longer maintained, [deprecate](/docs/deprecating) it. When you yank a version because of a security weakness, file an [advisory](/docs/advisories) too, which says what is wrong and which version fixes it, and which [bell audit --fix](/docs/installing#bell-audit---fix) acts on.

## bell yank

```sh
bell yank file_path@1.2.0 --message "Breaks joins on Windows; use 1.2.1."
```

`bell yank <name>@<version> --message <message>` yanks one version of a package. The message is required and takes one line. It needs a login: a `bell login`, or a token of kind cli in `RATTLEBELL_TOKEN`; a CI token cannot yank.

## bell unyank

```sh
bell unyank file_path@1.2.0
```

`bell unyank <name>@<version>` takes back the yank of one version, so that a new resolution may take it again. It needs the same login as `bell yank`.

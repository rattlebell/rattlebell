# Downloads

This page explains how the registry counts the downloads of a package, how it tells the downloads of CI apart, and what the numbers on the website mean.

## What counts

A download is one GET of one of these paths that the CDN answered with status 200:

| Path                                            | Content                                                        |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `/registry/tarballs/<name>/<version>.tgz`       | The tarball of a version                                       |
| `/registry/ci/tarballs/<name>/<version>.tgz`    | The same tarball, for a [download of CI](#downloads-of-ci)     |
| `/registry/cargo-archives/<name>/<version>.zip` | The archive of a version for [cargo-rattle](/docs/cargo-index) |

A partial answer (206), a not-modified answer (304), and a HEAD request do not count. Bots are not filtered out: the number counts downloads, not users.

An install that `bell` serves from its [store](/docs/installing#the-store) downloads nothing, so it does not count.

## Downloads of CI

A CI run without a cache downloads every package of its lockfile again, every time. So the registry counts the downloads of CI apart. The weekly number of a package is without them, and so are the line of the last 52 weeks, the rankings, and the [badge](#badge). The page of a package and the lists show the weekly number with CI too, small beside the one without, and the home page shows a total with CI.

A download of CI is one from the path below `/registry/ci`. The path is the mark because the logs of the CDN keep the path of a request, but no query, no user agent, and no IP address. `bell` takes this path from version 0.16.0 on, when the environment sets [CI](/docs/environment-variables#variables-of-the-environment). Where a registry does not serve the path, `bell` takes the one without CI, so no install fails because of it.

The registry knows a download of CI by this path alone. These still count as downloads without CI:

- the downloads of a CI system that does not set the variable `CI`;
- the downloads of a `bell` before version 0.16.0;
- a download that `bell` had to repeat at the path without CI;
- every download by `cargo-rattle`, which has no such path.

### The days before the mark

The downloads of a day before `bell` marked them do not show which were of CI. What such a day adds to the numbers without CI depends on how many downloads the package had on it:

- **At most 3:** all of them count, in every number.
- **More than 3:** 3 of them count toward the number without CI on the home page. None counts toward the weekly number, the rankings, and the line of the last 52 weeks, because an estimate can add to a sum, but cannot carry a comparison.

3 is both the mean and the median of the downloads on such a day, over the packages that no CI of rattlebell itself installs.

The numbers with CI count every download of such a day. So the two weekly numbers of a package can lie far apart while the 7 days still hold one.

## The numbers

Days are UTC days. The weekly number counts the current UTC day and the six days before it.

- The page of a package shows the weekly number without CI, the one with CI small beside it, and a line of the last 52 weeks without CI. Each point is a week of 7 days, the last ending today.
- The version list on the page of a package shows the downloads of each version over the same 7 days, without CI and with it.
- The lists of packages show both weekly numbers of each package. A ranking by downloads goes by the one without CI.
- The home page shows the downloads of all packages without CI since the count began, and below them the total with CI. The downloads of a version that was unpublished later stay in both.

## How fresh they are

The numbers follow a download by minutes as a rule. A job counts every 5 minutes from the logs of the CDN, which the CDN delivers with a delay, rarely of up to a day.

The logs are best effort, so a number can run slightly short. The count never says how many people use a package.

## Badge

```text
https://rattlebell.com/packages/<name>/downloads.svg
```

This address answers an SVG image with the weekly number of a package without CI, for a README. `<name>` is the crate name, such as `serde` or `acme__file_path` for `@acme/file_path`; see [Package names](/docs/package-names). The page of each package shows the Markdown line that embeds the badge. The image is cached for 5 minutes.

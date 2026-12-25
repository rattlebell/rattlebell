# Downloads

This page explains how the registry counts the downloads of a package and what the numbers on the website mean.

## What counts

A download is one GET of the path of a tarball, `/registry/tarballs/<name>/<version>.tgz`, that the CDN answered with status 200. A partial answer (206), a not-modified answer (304), and a HEAD request do not count. Bots are not filtered out: the number counts downloads, not users.

An install that `bell` serves from its [store](/docs/installing#the-store) downloads nothing, so it does not count. A CI run without a cache downloads every time, and counts every time.

## The numbers

Days are UTC days. The weekly number counts the current UTC day and the six days before it.

- The page of a package shows the weekly number with a line of the last 52 weeks. Each point is a week of 7 days, the last ending today.
- The version list on the page of a package shows the downloads of each version over the same 7 days.
- The package list shows the weekly number of each package.
- The home page shows the total over all packages since the count began. The downloads of a version that was unpublished later stay in it.

## How fresh they are

The numbers follow a download by minutes as a rule. A job counts every 5 minutes from the logs of the CDN, which the CDN delivers with a delay, rarely of up to a day.

The logs are best effort, so a number can run slightly short. The count never says how many people use a package.

## Badge

```text
https://rattlebell.com/packages/<name>/downloads.svg
```

This address answers an SVG image with the weekly number of a package, for a README. `<name>` is the crate name, such as `serde` or `acme__file_path` for `@acme/file_path`; see [Package names](/docs/package-names). The page of each package shows the Markdown line that embeds the badge. The image is cached for 5 minutes.

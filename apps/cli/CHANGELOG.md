# Changelog

What changed for a user of `bell` in each release of the npm package `rattlebell`, the newest first. The releases up to 0.2.0 came without a changelog.

## 0.4.0

### Features

- add bell i as the alias of bell install (#23)
- hold back every version of a package the registry does not check (#24)

### Fixes

- keep concurrent replaces of one proof kit from failing each other (#29)
- fail a frozen install that cannot check a locked version (#32)

## 0.3.0

### Features

- show a notice of a newer bell once a day (#16)
- install the proof kit of a toolchain with bell toolchain install --proof-kit (#10)
- install only versions the platform accepted (#8)
- add bell check, the verified build of a project through bazel (#7)

## 0.2.1

### Features

- run bell build in docker where the compiler cannot run (#5)
- ship the licence notices of the bundled packages (#2)

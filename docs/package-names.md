# Package names

This page explains how package names and scopes are written, who owns them, and which names are refused.

## The form of a name

A package name is `[scope "__"] local`: an optional scope followed by two underscores, then the local name. Both parts are lower-case letters and digits in segments joined by single underscores, such as `file_path` or `acme__file_path`.

- A scope starts with a letter and is at most 39 characters long.
- A local name is at most 64 characters long.
- A flat name, one without a scope, starts with a letter.
- Upper and lower case are one name. The registry holds names in lower case only, and `bell` refuses a name with an upper-case letter.

## Scoped names

The package shown as `@scope/name` is the crate `scope__name`. The command line takes either form, so `bell add @acme/file_path` and `bell add acme__file_path` add the same package. `rattlebell.json` and `rattlebell.lock` always write the crate name, `acme__file_path`.

## Who owns a name

- Every account owns the scope of its GitHub login, in lower case with each hyphen as an underscore: the login `Jane-Doe` owns the scope `jane_doe`.
- An account can claim the scope of a GitHub organization it owns.
- A flat name belongs to the personal scope of the account that published it first.

## Collisions

Two names collide only when they are equal. `file_path` and `filepath` are two different names.

## Reserved names

A flat name cannot be a keyword of Rattle (`crate`, `self`, `super`, `extern`) or a library crate of Rattle (`core`, `os`, `access`, `heap`, `global`, `alloc`, `std`, `arena`, `bump`), since a package of such a name could never be linked beside them.

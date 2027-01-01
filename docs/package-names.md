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

## Names with three underscores

A name with three underscores in a row, such as `acme__http___codec`, is no package name. It is the crate in the folder `crates/codec` of the package `@acme/http`, which only that package can use; see [Internal crates](/docs/manifest#internal-crates).

## Who owns a name

- Every account owns the scope of its GitHub login, in lower case with each hyphen as an underscore: the login `Jane-Doe` owns the scope `jane_doe`.
- The scope of a GitHub organization belongs to every account that added the organization while GitHub confirmed it as an owner, until another owner removes that account.
- A flat name belongs to the personal scope of the account that published it first. When a [trusted publisher](/docs/trusted-publishing#who-may-add-a-trusted-publisher) published it first, it belongs to the scope of the owner of the repository.

A package with a flat name is always public. One with a scope can be a [private package](/docs/publishing#private-packages), which the owners of the scope and its readers read. A reader owns nothing: only an owner publishes.

## The scope of an organization

Add an organization on the page `/account/organizations`. GitHub names the organizations you own, and you pick from them. Its scope is the login of the organization, in lower case with each hyphen as an underscore.

- Every owner manages the packages and the trusted publishers of the scope together with the others and publishes under it.
- The owners see each other by their GitHub login, and each can remove another one. A removed owner no longer publishes under the scope. The registry also forgets the check at GitHub of that account, so GitHub has to confirm it as an owner anew before it adds the organization again.
- The trusted publishers a removed owner added to packages of the scope are removed with it. A trusted publisher added before the registry recorded who added it is removed at the first removal of an owner of its scope, whoever added it. A remaining owner adds again the ones the scope still needs; see [Trusted publishing](/docs/trusted-publishing#when-an-owner-is-removed).
- A check at GitHub stands for 24 hours. After that, the website leads you to GitHub and back before you add an organization or a trusted publisher, or remove another owner. Removing a trusted publisher needs a check that stands too.
- When a check at GitHub no longer names you as an owner, you no longer manage the scope on the website. Its trusted publishers keep working, and you can still publish under it with `bell publish` until another owner removes you. So remove an owner who left the organization.
- The scope belongs to the organization by its id at GitHub, not by its login. It stays with a renamed organization, and an organization that takes over the old login does not get it.
- A scope claimed before the registry kept that id has none until the account that claimed it checks with GitHub once. Until then, another owner may be refused with `name-taken`.

## Collisions

Two names collide only when they are equal. `file_path` and `filepath` are two different names.

## Reserved names

The compiler refuses the Windows device names `con`, `prn`, `aux`, `nul`, `com0` through `com9` and `lpt0` through `lpt9` as crate names on every system. `bell new`, `bell init` and the pack for a publication check the whole crate name. A scoped name such as `@acme/aux` gives the crate `acme__aux` and works.

A flat name cannot be a keyword of Rattle (`crate`, `self`, `super`, `extern`) or a library crate of Rattle (`core`, `os`, `access`, `heap`, `global`, `alloc`, `std`, `arena`, `bump`), since a package of such a name could never be linked beside them.

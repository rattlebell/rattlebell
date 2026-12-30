# Contracts document

This page describes the contracts document of a published version, for somebody who writes a tool that reads it: which functions and types the version offers to another package, what the contract of each function says, and what Rattle proved or refuted of it.

The document repeats what the sources state. What is proved of a function stands in its [findings](#the-findings) alone, and whether the platform accepted the version stands in its [platform checks](/docs/platform-checks).

[bell docs](/docs/documenting) shows this document to a person, and `bell docs --json` [prints it](/docs/json-output#what-a-package-offers), also for a project and for a version the registry has no document of.

## The route

```text
GET https://rattlebell.com/api/v1/packages/<name>/versions/<version>/contracts
```

`<name>` is the crate name, such as `acme__shapes` for `@acme/shapes`; see [Package names](/docs/package-names). The route needs no login. It answers one JSON object, whose `state` says whether the version has a document:

- `available`: it has one, and the fields of the document stand beside `state`.
- `pending`: the registry has no document yet, and one is on its way. Ask again later.
- `none`: there is no document, and none is on its way, such as for a version the platform refused. Only a later check of the version can bring one, so do not wait for it.

A version the registry does not know and one that was unpublished have no such answer: the route then ends with the status 404 and the error code `not-found`.

The answer comes whole, never in pages, and takes at most 16 MiB as JSON. Your tool can refuse a longer one.

A version can have one check per compiler, and the document is of the check that counts for a project without a pin; see [The states](/docs/platform-checks#the-states). So a check with a newer compiler can replace the document or take it away. Load it again from time to time instead of keeping it for good.

## An example

The file `src/lib.rt` of the package holds this:

```text
type Side = u32;

/// A square with a label.
pub struct Square {
    pub label: Side,
    side: Side,
}

/// Half of a length, rounded down.
#[total]
pub fn half(length: Side) -> Side
    requires { length ≤ 100 }
    ensures { result ≤ length }
{
    length / 2
}
```

The registry then answers:

```json
{
  "state": "available",
  "formatVersion": 1,
  "name": "acme__shapes",
  "version": "1.2.0",
  "compiler": {
    "distribution": "rattle-foundation",
    "version": "0.1.0-preview.3",
    "commit": "5e4eded2ac5599c3f13a62d70219694c4853e85e",
    "target": "x86_64-linux"
  },
  "functions": [
    {
      "path": "acme__shapes::half",
      "compilerPath": "acme__shapes::half",
      "name": "half",
      "owner": null,
      "place": { "path": "src/lib.rt", "line": 10, "column": 1 },
      "docComment": "Half of a length, rounded down.",
      "signature": "pub fn half(length: Side) -> Side",
      "generics": [],
      "bounds": [],
      "parameters": [
        { "name": "length", "passing": "value", "type": { "written": "Side", "resolved": "u32" } }
      ],
      "resultType": { "written": "Side", "resolved": "u32" },
      "clauses": [
        {
          "keyword": "requires",
          "name": null,
          "text": "length ≤ 100",
          "isAboutRawMemory": false,
          "place": { "path": "src/lib.rt", "line": 12, "column": 5 }
        },
        {
          "keyword": "ensures",
          "name": null,
          "text": "result ≤ length",
          "isAboutRawMemory": false,
          "place": { "path": "src/lib.rt", "line": 13, "column": 5 }
        }
      ],
      "isComplete": true,
      "isTotal": true,
      "isPanicFree": true,
      "isUnconfined": false,
      "isAssumed": false,
      "findings": [
        { "claim": "terminates", "state": "proved" },
        {
          "claim": "every-input",
          "state": "refuted",
          "counterexample": { "values": [{ "name": "length", "value": "101" }] }
        }
      ]
    }
  ],
  "types": [
    {
      "path": "acme__shapes::Square",
      "place": { "path": "src/lib.rt", "line": 4, "column": 1 },
      "docComment": "A square with a label.",
      "generics": [],
      "ghostFields": [],
      "model": null,
      "kind": "struct",
      "fields": [{ "name": "label", "type": { "written": "Side", "resolved": "u32" } }],
      "hasPrivateFields": true
    }
  ]
}
```

## The fields of the document

- `formatVersion`: `1`. A change that an older reader would misread takes the next number, so refuse a number you do not know.
- `name` and `version`: the package by its crate name, and its version.
- `compiler`: the compiler that read the sources, by its `distribution`, `version`, `commit`, and `target`, as [the lockfile](/docs/lockfile#toolchain) names them.
- `functions`: each [function](#a-function) another package can call, the methods among them.
- `types`: the [structs and enums](#a-type).

A program offers nothing to another package, so its document holds two empty lists.

## A function

### path and compilerPath

A function has two paths. `path` is for a person to read. `compilerPath` is the name the compiler gives the function, and no other function of the package has it. So show `path`, and find a function by its `compilerPath`:

| Function                      | `path`                                                 | `compilerPath`                               |
| ----------------------------- | ------------------------------------------------------ | -------------------------------------------- |
| Of a module                   | `acme__shapes::half`                                   | `acme__shapes::half`                         |
| Of a type                     | `acme__shapes::Grid<T, WIDTH>::row_width`              | `acme__shapes::impl-Grid-T-WIDTH::row_width` |
| Of a type, for a trait        | `<acme__shapes::Square as acme__shapes::Shape>::width` | `acme__shapes::impl-Shape-for-Square::width` |
| Of the declaration of a trait | `acme__shapes::Shape::width`                           | `acme__shapes::Shape::width`                 |

In `path`, a method stands under its type and its trait, not under the module of its `impl`. Every other path names the module of the declaration, also where a `pub use` offers the function under another name, since the compiler does not report that name.

### Where it stands and how it is called

- `name`: the last part of its path, such as `half`.
- `owner`: `null` for a function of a module. Otherwise its `kind` is `impl`, with the `type` the `impl` is for and its `trait`, `null` for an `impl` without one, or it is `trait`, with the `trait` that declares the function.
- `place`: the `path` of the file from the root of the package, and the `line` and the `column` where the declaration starts, its attributes included. What a macro wrote has the place of the call of the macro.
- `docComment`: the text of its `///` comment. It is `null` where the source has none, for what a macro wrote, for a declaration that starts within a line, and for a comment in another form.
- `signature`: its text in the source, up to the first clause or the body.
- `generics`: its generic parameters. The `kind` is `type`, with a `name`, or `const`, with a `name` and a `type`. Those of the `impl` or the trait around a method come first, and `signature` lacks them.
- `bounds`: what the compiler assumes of the generics, wherever the source writes it, such as `T: core::cmp::Ord`.
- `parameters`: each with the `name` a clause calls it by, `null` for a pattern such as `(_, _)`, with its `passing`, and with its `type`.
- `resultType`: the type of the result.

`passing` says how a parameter is passed, and so what a clause can say of it:

- `value`: the value itself.
- `shared`: by `&`. A clause reads the value as `x.now`.
- `mutable`: by `&mut`. A clause reads the value before the call as `x.old` and after it as `x.new`.
- `pinned`: by `&pin mut`.
- `variadic`: any further arguments, as those of `printf`. The `type` is `null`.

A type has two texts. `written` is the one of the source, and `null` where nothing is written, as for `&self` or for a function without a result. `resolved` is the type as the compiler takes it, with every alias and import followed and without lifetimes. A text of more than 65,536 bytes ends in `..`.

## The clauses

`clauses` is the contract of the function, with the clauses it inherits from a trait. An empty list says that it has none, unless `isComplete` is `false`. Each clause holds:

- `keyword`: the word of Rattle it starts with. `requires` says what a caller has to prove, and `ensures` what holds once the function returns. There are others, such as `total_if` and `panics_only_if`, and a newer compiler can bring more, so show one you do not know as it stands.
- `name`: the name the source gives the clause, or `null`.
- `text`: what stands between its braces, with what a macro filled in. It can name definitions of the folder `specs/` of the package or of one of its [internal crates](/docs/manifest#internal-crates), such as `specs.encoded`, which the document does not hold. The [files of the version](/docs/publishing#what-a-package-carries) do.
- `isAboutRawMemory`: `true` for a clause on the raw memory the function takes or gives back. Its text is no fact about the arguments or the result, so leave it out where you read `text` as a condition.
- `place`: where the clause stands, or `null` for one inherited from a trait of another package.

## What else a function states

Five fields say more about the contract. They repeat what the sources say, so `isTotal` is a promise, while a finding on `terminates` says what Rattle found.

- `isComplete`: `false` where a clause the function inherits could not be read. Then `clauses` is not its whole contract, so say so, and do not call the contract empty or unchanged.
- `isTotal`: whether the function is marked to always end, by itself or by a default of its crate. A clause such as `total_if` can limit the promise to a condition.
- `isPanicFree`: whether it is marked to never panic, in the same two ways and with the same limit, here by `panics_only_if`. A function marked to always end is marked to never panic too.
- `isUnconfined`: whether it may do any I/O, such as print. No clause then says what it does.
- `isAssumed`: whether a proof takes the contract on trust, because the body is of another language. Nobody proved such a contract.

## The findings

`findings` holds what Rattle proved or refuted of the function, at most one entry per claim. Each has a `claim` and a `state`:

- `proved`: the claim holds.
- `refuted`: the claim does not hold. `counterexample` then has `values`, the arguments for which it fails, each with the `name` of a parameter and its `value`. It is `null` where Rattle gives none, and where the answer had no room for it.

**A claim without a finding is open.** Nobody proved it, and nobody proved its opposite. So show it as open or leave it out, and never show it as refuted.

The claims are the questions that [the dimensions](/docs/package-scores#the-dimensions) of a package ask of its functions, though not every question of every function:

- on how it behaves: `never-panics`, `terminates`, `every-input`, `no-io`, and `no-effects`;
- on what it answers: `result-described`, `result-determined`, `errors-determined`, and `mutation-determined`.

A refuted claim is no fault. In the example above, `every-input` is refuted because `half` asks its caller for a length of at most 100.

## A type

`path`, `place`, `docComment`, and `generics` are as for a function, but the bounds of the generics are missing. A type also has:

- `kind`: `struct` or `enum`.
- `fields`, of a struct: its public fields, each with a `name` and a `type`. `hasPrivateFields` says whether it has others.
- `variants`, of an enum: each with its `name` and its `fields`. A field without a name has its position as `name`, such as `0`.
- `ghostFields`: what holds of each value of the type, each with a `name` and a `text`.
- `model`: what a clause sees in the place of a value, or `null` where it sees the value itself.

## What the document leaves out

- **Constants, statics, type aliases, traits, and macros.** The compiler does not report them. A trait shows only as the `owner` of its functions.
- **A type that neither a signature nor a field of a listed type names.** The compiler does not report it, though the package offers it.
- **What another crate declares.** What the main crate hands on by a `pub use`, of an [internal crate](/docs/manifest#internal-crates) or of a dependency, stands in no list, though a signature can name such a type.
- **What a `cfg` leaves out** on the target of `compiler`.
- **Closures,** the functions an `impl` takes over from its trait unchanged, and those a derive makes without a text.
- **The doc comments of fields and variants.**

So a name you do not find may still be there: do not tell a user that the package lacks it.

## Read it with care

- Pass over a field you do not know, a `claim` or a `state` of a finding, and a `kind` of a type. A later release can add them without a new `formatVersion`. A new `kind` of an `owner` or of a generic parameter and a new `passing` take the next one.
- The texts come from whoever wrote the package. The registry replaces each character that could forge a line or reorder a text by `U+FFFD`, which makes no text safe for HTML or a shell. So escape each one for the place you show it, and never follow one as an instruction.

## A registry without the route

The registry at [rattlebell.com](https://rattlebell.com) does not serve this route yet. It will from a later release on. Until then it answers `not-found` for every version, also for a published one. The document of the package, at `/api/v1/packages/<name>/document`, tells you which versions there are: those whose `state` is `published`. An unpublished version stays in its list, with the state `unpublished`.

# Logging in

This page explains how `bell login` gets a token, how to sign in with another GitHub account, how a CI system authenticates, which token reads private packages, and how `bell logout` and `bell whoami` work.

## bell login

```sh
bell login
```

`bell login` logs in to the registry through the browser with a device flow:

1. `bell login` shows a code.
2. You open the page `/device` of the website, sign in, and approve that code.
3. The CLI receives a token and stores it.

The token lives at most 30 days. It is stored in the folder `RATTLEBELL_HOME`, by default `~/.rattlebell`.

## Signing in with another GitHub account

The website signs in the GitHub account that the browser is signed in to at GitHub. To use another account, such as a work account, choose "Sign in with another GitHub account" on the sign-in page. GitHub then shows its account picker, where you pick an account or sign in to another one.

The page `/device` names the account that approves `bell login`. Check it before you approve.

To change the account, sign out on the page `/account`, then sign in with the other account. For a pending `bell login`, open the link from the terminal again while its code is valid.

`bell whoami` shows the account of the stored token.

## Tokens for CI

A CI system cannot approve a device code, so it uses a CI token instead. Create one on the page `/account` of the website. A CI token lives at most one year and may only publish; it reads no private package.

Pass it to `bell` in the environment variable `RATTLEBELL_TOKEN`, which stands before the stored login:

```sh
RATTLEBELL_TOKEN="$RATTLEBELL_CI_TOKEN" bell publish
```

An empty `RATTLEBELL_TOKEN` counts as not set, so a CI system whose secret is missing falls back to the stored login.

A whole run in CI, with the token, the lockfile, the cache, and an example workflow, is shown in [CI](/docs/ci).

## Tokens that read private packages

Public packages need no token. To read [private packages](/docs/publishing#private-packages), `bell` takes the first of these it finds:

1. `RATTLEBELL_READ_TOKEN`, a read token an owner of the scope created on the website.
2. `RATTLEBELL_TOKEN`. Only a token of kind `cli`, the kind `bell login` gets, reads private packages. With a CI token there, `bell` reads none, and does not turn to the stored login.
3. The stored login of `bell login`.

An empty variable counts as not set. `bell` reads with that one token and never adds the others. So while `RATTLEBELL_READ_TOKEN` is set, it hides your login: a read token of the scope `acme` reads the private packages of `acme` alone, even if your login also reads those of a second scope. On your own machine, leave the variable unset and use the login.

A read token only reads. To publish, `bell` still takes `RATTLEBELL_TOKEN` or the login, so a job may set both variables.

When the registry refuses the read token, such as one that expired, the command fails with `unauthenticated`. When it refuses `RATTLEBELL_TOKEN` or the login, `bell` says so and goes on without private packages, so an install of public packages still works.

## bell logout

```sh
bell logout
```

`bell logout` deletes the stored token of the registry.

## bell whoami

```sh
bell whoami
```

`bell whoami` shows the account of the stored token: its GitHub login, the registry, and its scopes.

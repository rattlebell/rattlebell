# Logging in

This page explains how `bell login` gets a token, how to sign in with another GitHub account, how a CI system authenticates, and how `bell logout` and `bell whoami` work.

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

A CI system cannot approve a device code, so it uses a CI token instead. Create one on the page `/account` of the website. A CI token lives at most one year and may only publish.

Pass it to `bell` in the environment variable `RATTLEBELL_TOKEN`, which stands before the stored login:

```sh
RATTLEBELL_TOKEN="$RATTLEBELL_CI_TOKEN" bell publish
```

An empty `RATTLEBELL_TOKEN` counts as not set, so a CI system whose secret is missing falls back to the stored login.

A whole run in CI, with the token, the lockfile, the cache, and an example workflow, is shown in [CI](/docs/ci).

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

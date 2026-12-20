# Trusted publishing

This page explains trusted publishing: how a workflow of GitHub Actions publishes a package without a stored token, who may add a trusted publisher, and what a job must match.

A trusted publisher of a package names a repository on GitHub, a workflow file in it, and optionally an environment of GitHub Actions. Any run of that workflow in that repository, in that environment when one is named, may publish new versions of the package. It may do nothing else: it cannot unpublish a version, publish another package, or act for your account in any other way.

Instead of a CI token kept as a secret, the job asks GitHub Actions for an OIDC token, a signed statement of the repository, the workflow, and the environment it runs in, and exchanges it with the registry for a token that publishes the one package and lives 15 minutes. The repository keeps no secret, and a run leaks nothing that lasts.

The workflow, and what `bell publish` does in it, is explained in [CI](/docs/ci#publishing-without-a-stored-token).

## Who may add a trusted publisher

A trusted publisher acts for a scope, and only an account that owns that scope adds, sees, and removes it:

- A package named `@scope/name` belongs to `scope`, published or not.
- A package with a flat name that was published belongs to the scope that owns it.
- A package with a flat name that nobody published yet takes the scope of the owner of the repository, so your account must own that scope: the scope of your GitHub login, or the scope of an organization you claimed on the page `/account/claim`.

So the first version of a package may already come from a workflow. Each account sees only the trusted publishers that act for a scope it owns.

## The repository must be public

The registry accepts a trusted publisher only for a public repository, and checks again at every exchange, so a repository that turned private gets no more tokens. To publish from a private repository, use a CI token; see [CI](/docs/ci).

## Add a trusted publisher

On the page `/account`, under Trusted publishers:

1. Enter the name of the package, as `@scope/name` or as its name, and show its trusted publishers.
2. Enter the repository as `owner/name`, or paste its address on GitHub.
3. Enter the file name of the workflow below `.github/workflows`, such as `publish.yml`, or paste the address of the file on GitHub.
4. Name an environment to accept only jobs that run in it, or leave the field empty to accept a job in any environment or in none.

Adding the same repository, workflow, and environment again refreshes the names of the trusted publisher; it stays one publisher.

The list shows each trusted publisher with the repository as GitHub spelled it when the publisher was added. Removing one asks once before it removes. A removed trusted publisher publishes nothing more, not even with a token it was issued before.

## What a job must match

The registry compares the OIDC token of a job with each trusted publisher of the package. A job matches when all of these agree:

- the id of the repository and the id of its owner on GitHub;
- the name of the repository and the login of its owner, without regard to case;
- the file name of the workflow, exactly;
- the environment, without regard to case, when the trusted publisher names one. A trusted publisher without an environment accepts a job in any environment or in none.

The ids make sure that a repository created again under a deleted name does not inherit the trust. The names make sure that a rename on GitHub breaks it. A job that matches no trusted publisher of the package is refused with `no-trusted-publisher`.

## After a rename

After you rename the repository or its owner on GitHub, or transfer the repository, its trusted publisher matches no job. Add it again with the same workflow and environment under the new `owner/name`: that refreshes the trusted publisher in place. The link of the repository in the list opens it on GitHub, which leads a renamed repository to its new name.

When the repository was deleted, remove its trusted publisher.

# Security

rattlebell is a package manager, so a flaw in it reaches every project that installs with it. A report of one is welcome.

## Report a vulnerability

Please do not open a public issue for a vulnerability. Report it in private through [Security → Report a vulnerability](https://github.com/rattlebell/rattlebell/security/advisories/new), the private vulnerability reporting of GitHub. Only the maintainers of the repository read the report.

A report helps most with:

- the output of `bell --version`;
- the steps that show the flaw;
- what an attacker gains by it.

## What it covers

- the CLI `bell` and the packages of this repository;
- the registry at [rattlebell.com](https://rattlebell.com) and its API.

## Report a breach of the code of conduct

[Security → Report a vulnerability](https://github.com/rattlebell/rattlebell/security/advisories/new) also takes a report under the [code of conduct](CODE_OF_CONDUCT.md), in private and to the same readers. The form asks for a vulnerability, so start the summary with `Code of conduct`, say in the details what happened, where, and who took part, and write `none` into every other field it requires.

## Fixes

A fix ships in a new release of the CLI. [rattlebell.com/docs/security](https://rattlebell.com/docs/security) describes the defaults of rattlebell and what they protect against.

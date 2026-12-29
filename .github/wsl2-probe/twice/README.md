# twice

A program in the language Rattle, whose functions are proved to keep their contracts.

## Work on it

[Install `bell`](https://rattlebell.com/docs/install-the-cli), the package manager of Rattle, then run in this folder:

```sh
bell prove   # show every open goal while you work
bell check   # prove everything and give the verdict
bell run     # build the program and start it
```

- `src/main.rt` is the root file of the program: `main` and the functions it calls, with their contracts.
- `proofs/Lib.antt` is the root of the proofs. It sets a tactic that tries every goal nothing else answers.

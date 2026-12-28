# Still valid

A pull request that changes a watched file of the platform checker and leaves `recipe.json` as it is adds a line here for each such file. The line says why a proof the checker accepted before the change still counts after it:

```text
<path from the root of the repository>: <why the results from before stay valid>
```

Where no such reason exists, the change gets a case of its own, which changes the recipe. `watched-files.ts` lists the watched files and the exempt ones.

## Lines

```text
apps/checker/src/prove-package.ts: it also prints to stderr why each package below the version is undecided; it starts the tool as before, and takes the same answer from it.
apps/checker/src/prove-package.ts: it hands the proof system its host as a function that answers the same host for every run, and asks for the proof alone; it starts the tool as before, and takes the same answer from it.
```

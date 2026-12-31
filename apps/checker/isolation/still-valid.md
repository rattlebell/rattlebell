# Still valid

A pull request that changes a watched file of the platform checker and leaves `recipe.json` as it is adds a line here for each such file. The line says why a proof the checker accepted before the change still counts after it:

```text
<path from the root of the repository>: <why the results from before stay valid>
```

Where no such reason exists, the change gets a case of its own, which changes the recipe. `watched-files.ts` lists the watched files and the exempt ones.

## Lines

```text
packages/child-process/src/child-process.ts: only gatherChildProcess with inputText opens a pipe for stdin. The checker supplies no input and its children still start with stdin ignored.
packages/child-process/src/interrupt.ts: the additional signals are noted only in scopes the CLI opens. The checker opens none and its children keep their existing signal handling.
apps/checker/src/prove-package.ts: it also prints to stderr why each package below the version is undecided; it starts the tool as before, and takes the same answer from it.
apps/checker/isolation/image-cases.ts: the case of the drop runs the same check and asserts the same; its folders now go with the run.
apps/checker/isolation/recipe.spec.ts: it holds the same recipe against the same file; only a hook that removed folders went.
apps/checker/isolation/runner-cases.spec.ts: it runs the same cases; only a hook that removed folders went.
apps/checker/isolation/tool-starts.ts: it records the same starts over the same samples, so the recipe is the same.
apps/checker/src/checked-packages.fixtures.ts: the image holds no fixture, and a package of a spec holds the same files as before.
apps/checker/src/proved-program.fixtures.ts: the image holds no fixture, and only the function that makes its folder changed.
apps/checker/src/run-platform-check.fixtures.ts: the image holds no fixture, and the check runs with the same values; its folders now go with the run.
apps/checker/isolation/tool-starts.ts: a start now names the folders of the toolchain and of the work beside its command, which holds both paths already, and the checker reads neither.
apps/checker/src/prove-package.ts: only the type of a parameter names less of the proof system, so a check runs the same code as before.
packages/child-process/src/child-process.ts: the change starts, signals, and stops a child in another way on Windows alone, and the checker runs on Linux, where each of them stays as it was.
apps/checker/src/prove-package.ts: it names no folder of a container, so the tool starts with the same command, the same paths, and the same variables as before.
packages/child-process/src/child-process.ts: a child starts, gets its signals, stops, and reports its lines as before; only a new function, which the checker does not call, also keeps the bytes of stdout.
packages/child-process/src/child-process.ts: a child gets another signal, or does not start, only in a scope of interrupt.ts, and the checker opens none, so each child starts, gets its signals, and is stopped by its timeout as before.
packages/child-process/src/interrupt.ts: the code that passes signals on and stops a child after its grace moved here from child-process.ts and does the same; the scopes are new, and the checker opens none.
apps/checker/isolation/watched-files.ts: it watches one more file, interrupt.ts, and still every file it watched before.
apps/checker/isolation/watched-files.spec.ts: it only gained a case for the file that is watched now.
apps/checker/isolation/recipe.ts: a shared function now hashes the content of the recipe; the text it hashes and the recipe stay the same.
apps/checker/src/checked-packages.fixtures.ts: the image holds no fixture, and the integrities of a spec only moved to another file with the same values.
apps/checker/src/prover-job.ts: shared functions now count the programs of a report and compare their names; the runner takes and refuses the same reports as before.
```

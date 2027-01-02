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
apps/checker/Dockerfile: the image holds one more file, take-crates.py, which root owns and which no check starts, since no job names a built crate.
apps/checker/src/prover-job.ts: a job also lists built crates, which the runner leaves empty, and a report the taken ones, which the runner does nothing with.
apps/checker/src/prove-package.ts: it hands the built crates of the job to the proof system. Without any, the tool starts with the same command, files, and variables as before.
apps/checker/src/prover-job.fixtures.ts: the image holds no fixture. It now also makes the packages of a job from samples, and a job names no built crate unless the spec does.
apps/checker/src/run-platform-check.fixtures.ts: the image holds no fixture, and the report of a spec only names the taken crates too, of which there are none.
apps/checker/isolation/tool-starts.ts: what makes a job of a sample moved to prover-job.fixtures.ts, and it records the same starts, so the recipe is the same.
apps/checker/isolation/watched-files.ts: it watches one more file, take-crates.py, and still every file it watched before.
apps/checker/isolation/watched-files.spec.ts: it only gained a case for one more file that is watched now.
packages/proof-system/src/cargo-rattle/take-crates.py: it is new, and no check starts it, since no job names a built crate.
apps/checker/isolation/image-cases.ts: the case of the files root runs also reads take-crates.py as the user of the checker, and asserts the same as before.
packages/child-process/src/child-process.ts: a caller can now bound the bytes it reads of a child. Within the bound a child starts, stops, and reports its lines as before, and past it the child runs on and only its output is dropped.
apps/checker/src/checker/user.ts: a stdout past its 16 MiB gave no verdict before and gives none now, only without the memory it took, and a shorter one is read as before. The bound of stderr shortens the log alone, from which no answer comes.
apps/checker/src/artifact-entry/handed-artifacts.ts: the caller now names the kinds of files it needs, and a check names those of a proof, so it takes and leaves out the same entries as before.
apps/checker/src/artifact-entry/load-handed-entries.ts: it hands the kinds of its caller on, and a check names those of a proof, so it loads the same files with the same hashes and the same room as before.
apps/checker/src/artifact-entry/plan-check-entry.ts: only the type of a parameter names less, so a check plans the same entries with the same keys as before.
apps/checker/src/check/prove-check.ts: it hands the loader of its assignment the parse and the name of the task, which the loader held before, so a check reads and refuses the same assignments with the same texts.
apps/checker/src/check/taken-entries.ts: it names the kinds of a proof, which the loader took on its own before.
apps/checker/src/run-platform-check.fixtures.ts: the image holds no fixture, and a plan of a spec only leaves out the version of bell, which was no part of it before.
```

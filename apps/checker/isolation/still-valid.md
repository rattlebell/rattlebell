# Still valid

A pull request that changes a watched file of the platform checker and leaves `recipe.json` as it is adds a line here for each such file. The line says why a proof the checker accepted before the change still counts after it:

```text
<path from the root of the repository>: <why the results from before stay valid>
```

Where no such reason exists, the change gets a case of its own, which changes the recipe. `watched-files.ts` lists the watched files and the exempt ones.

## Lines

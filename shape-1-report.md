Round 2 of the shape reviews: the spec review passed, and the other two raised three findings, all taken into this shape. None is left.

- Which entries are looked up is now decided once, in the core: `planEntry` settles an overridden, a path, or an unreadable entry before any lookup, and the shell looks up only the rest. Section 4 says by the same rule which names leave the machine (b0cb474e, 8e2fbb6f).
- One union `LookupFailure` serves the lookup and the reason of an unjudged entry, so a failure passes through as it is (8e2fbb6f).
- The described version carries the answer of `findPlatformRefusal`, so the hover words the platform check with the texts bell has and maps no state again (50efb446).
- The bundle is named dist/extension.cjs, because the package is an ES module and VS Code reads its main file by that ending.

No new decision was taken without you; the ten of the earlier reports stand.
# bell_example_greeting

An example library of rattlebell, with no dependency.

`greeting_volume()` returns `1`, the volume of a greeting. `bell_example_shout` builds on it.

Its contract `ensures { result ≡ 1 }` states that result, since a dependent crate knows of a function in another crate only what its contract says; `proofs/Lib.antt` proves it with the default tactic.

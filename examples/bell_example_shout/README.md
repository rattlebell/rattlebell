# bell_example_shout

An example library of rattlebell, which depends on `bell_example_greeting`.

`shout_volume()` returns ten times `greeting_volume()`, so `10`. `bell_example_app` builds on it.

Its contract `ensures { result ≡ 10 }` states that result for the app; `proofs/Lib.antt` proves it, and that the product fits in a `u8`, with the default tactic from the contract of `greeting_volume()`.

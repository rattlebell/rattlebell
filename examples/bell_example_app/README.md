# bell_example_app

An example program of rattlebell, with the root `src/main.rt`, which depends on `bell_example_shout` by the range `^0.1.0`.

`main` returns `shout_volume()` as the exit code of the program, so a run exits with `10`.

Its manifest excludes `bell_example_greeting` and `bell_example_shout` from the minimum release age, so `bell install` takes the versions published minutes before it in the round trip.

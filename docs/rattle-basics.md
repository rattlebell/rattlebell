# Rattle basics

Write a library with one function, `next`. You want `next(3)` to return `4`. Can a proof pass when the function returns `255` instead?

## Create a package

[Install the CLI](/docs/install-the-cli) and check [where the compiler runs](/docs/building#where-the-compiler-runs). You can do this whole exercise without a registry account.

```sh
bell new next_number
cd next_number
```

`bell new` creates a [library](/docs/starting-a-project#the-files). Its manifest, `rattlebell.json`, names the package and pins the compiler. You write the library in `src/lib.rt`. The file `proofs/Lib.antt` tells the prover how to try each proof automatically.

## Read the contract

Replace the contents of `src/lib.rt` with this function. Leave the `255` in place for the first check.

```text
pub fn next(number: u8) -> u8
    requires { number < 255 }
    ensures { result > number }
{
    255
}
```

`pub` lets other packages call `next`. The argument and the return value both have type `u8`, a whole number from 0 to 255. The two lines below the function name form its **contract**.

- `requires` says what the caller must supply. Here the largest allowed input is 254, which leaves room to add one.
- `ensures` says what the function promises when it returns. Here the result must be larger than the input.

Run the first check. If needed, `bell` downloads the compiler and its [proof kit](/docs/toolchains#proof-kits).

```sh
bell check
```

The package is **accepted**. The body always returns 255, which is larger than every allowed input. For `next(3)`, both 4 and 255 keep the promise.

A [test](/docs/testing) that expected 4 for that call would fail. A proof covers **every input the contract allows**, but only the properties you wrote down.

Try `bell strength next` before you change the contract. It reports [Loose](/docs/contract-strength#read-the-answers) and shows two possible results for one input.

## Ask for exactly one more

Change just the `ensures` line. The symbol `≡` means “is equal to”. You can copy it from here.

```text
ensures { result ≡ number + 1 }
```

```sh
bell check
```

This time the package is **refused**. The unproved goal points to the return value in `next`. For an input of 3 the contract now demands 4, and the body still returns 255.

## Fix the function and pack the library

Keep the stronger contract and change the body. Here is the complete `src/lib.rt` with that change.

```text
pub fn next(number: u8) -> u8
    requires { number < 255 }
    ensures { result ≡ number + 1 }
{
    number + 1
}
```

Run `bell check` once more. This time it accepts the package. At the upper limit, `next(254)` must return 255. A call to `next(255)` falls outside the contract.

Once the check passes, pack your library.

```sh
bell pack
```

[bell pack](/docs/publishing#pack-the-package-into-a-file) writes `next_number-0.1.0.tgz` in the current folder. The archive stays on your machine.

Run `bell strength next` again. **Fixed** means that each allowed input has at most one possible result. As you write more functions, use [bell prove](/docs/proving) to work on open goals and [bell check](/docs/checking) for a fresh verdict.

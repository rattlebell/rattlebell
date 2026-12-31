# Package scores

This page explains what the score of a package says, what each level behind it means, and how you raise the score of your own package.

[Accepted](/docs/platform-checks#the-states) says that the proofs of a package hold. It does not say how much they prove: a package whose contracts promise next to nothing is accepted as well. The score says how much its contracts tell you, as one number from 0 to 100, with one decimal place.

## What is scored

The registry scores the newest version the platform accepted. While a newer version waits for its check, or when the platform did not accept it, the score stays that of the older one.

The public functions count, since they are what another package calls. The methods you write by hand for a trait, such as `add` in `impl Add for Money`, count in four of [the dimensions](#the-dimensions), where they can lower the score and never raise it; what a derive writes does not count. A public law of the package, one that another package can use and that rests on no axiom, counts as part of what its contracts tell.

Two kinds of packages have no score, which is not the same as the score 0:

- a package without a public function, such as a program, since it has nothing to describe;
- a package without an accepted version, or whose accepted version the registry has not measured yet.

Behind the score stand four metrics and the dimensions. Of each you see a level, never a count.

## The levels

Contract coverage and each dimension take one of seven levels. The functions are the public ones the question concerns, and in four dimensions also the methods you write for a trait, where they lower the level:

| Level          | What it means                                            |
| -------------- | -------------------------------------------------------- |
| missing        | No function has it.                                      |
| undecided      | Rattle proved neither the claim nor its opposite.        |
| weak           | Few functions have it.                                   |
| partial        | A part of the functions has it, and many do not.         |
| good           | Most functions have it.                                  |
| almost perfect | Nearly every function has it, but at least one does not. |
| perfect        | Every function has it.                                   |

Undecided is no fault in the proofs: the package is still proved, and everything its contracts say holds. Rattle only found no answer to the question this level asks.

## The metrics

Four metrics count in the score, and each has a badge of its own on the page of the package. The levels Undecided, First version, and Not compared take nothing off, but the score then ends at 99.9: 100 says that nothing is left open.

### Contract coverage

How many of the public functions have a contract. It matters most: a function without a contract tells its caller nothing, however well the others are described.

To get better, give every public function a contract, the small ones too, or make a function private that nobody outside needs. Start here before you work on a dimension. Run [`bell docs --contract-coverage`](/docs/documenting#check-contract-coverage) to find functions without clauses in the public document.

### Trust base

What the proofs take on trust instead of proving it, such as the contract of a function of another language.

- **Nothing assumed**: everything the proofs rest on is proved.
- **Some assumptions**: a few things are taken on trust.
- **Many assumptions**: much is taken on trust.
- **Undecided**: the registry cannot tell what the proofs take on trust.

To get better, replace a call of another language with code Rattle can prove. Where you need the call, keep it in one place, behind a function of your own with a proved contract.

### Misleading contracts

Contracts that read like a promise and hold none, such as one that asks for an input that cannot exist, or one that says of the result what is true of every value.

- **None found**: no contract was found to be misleading.
- **A few**: single contracts are.
- **Many**: do not rely on the contracts of this package without reading them.
- **Undecided**: Rattle could not tell whether a contract is misleading.

To get better, call each function from a small program of your own and prove it: a contract whose demands no call can meet shows there. Then read what each contract says of the result, and ask which wrong result it rules out.

### Stability

Whether the contracts still promise what those of the version before promised. A contract is weaker when it promises less, or asks more of its caller.

- **Stable**: no contract became weaker.
- **Slightly weaker**: a few contracts did.
- **Weaker**: many contracts did, so read what changed before you update: [bell diff](/docs/comparing-contracts) shows it.
- **First version**: there is no older version to compare with.
- **Not compared**: there is an older version, and nothing in it can be compared with this one.

To get better, keep each promise you published. Add a new function beside an old one rather than weaken the contract of the old one.

## The dimensions

A dimension asks one question of each public function. Never panics, Terminates, Result described, and Result determined also ask it of each method you write for a trait. One that asks of no function of the package is left out, such as the one on errors when no function can fail. One that only methods of a trait are asked of shows while one of them leaves it open, which takes nothing off but keeps the score from 100.

### How a function behaves

- **Never panics**: no call that keeps to the contract ends in a panic. To get better, prove that each index, each division, and each sum stays in its bounds, or return an error in place of the panic.
- **Terminates**: every call comes to an end. To get better, prove for each loop and each recursion that something gets smaller with every step.
- **Every input**: the function takes every value its types allow, and asks nothing more of its caller. To get better, handle the special case inside the function, or take a type that cannot hold it.
- **No I/O**: the function reads and writes nothing outside the program, such as a file, the network, or the clock. To get better, take what you would read as a parameter, and leave the reading to the caller.

### What a function answers

- **Result described**: the contract says something about the result. To get better, state at least one fact about the result that a caller can build on.
- **Result determined**: the contract leaves one possible result for each input. A contract that says the result is above 40 describes it; `ensures { result ≡ 42 }` determines it. To get better, say what the result is, not only what it is like.
- **Errors determined**: the contract says for which inputs the function fails, and with which error. To get better, name the condition of each error, and that the function succeeds otherwise.
- **Mutation determined**: the contract says exactly what each value the function changes in place holds afterwards. To get better, state the new value from the old one, and also what stays as it was.

A dimension says what Rattle could prove from your contract, not what the code happens to do. A function that never panics, and whose contract and proofs do not show it, does not have the dimension.

## How to raise a score

1. Give every public function a contract.
2. Look for the dimensions that are missing or weak on the page of your package, and take the one that says most to your callers.
3. State the claim in the contract, and work with [bell prove](/docs/proving) until no goal is open.
4. Publish a new version. Its score shows once the platform accepted the version and the registry measured it. A first version has nothing to compare with, so the second one is the first that can reach 100.

A higher score is no proof that a package does what you need: it says how much the contracts tell, not whether they tell what you want. Read the contracts of a package before you rely on them.

## Where the score shows

[Finding packages](/docs/finding-packages#the-score-of-a-package) lists each place of the website that shows the score. Whoever may read a [private package](/docs/publishing#private-packages) sees its score with [bell info --stats](/docs/finding-packages#score-and-stars).

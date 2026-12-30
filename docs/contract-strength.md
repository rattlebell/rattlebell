# Contract strength

Can two calls with the same inputs return different results while both keep the contract? [bell check](/docs/checking) verifies that your code keeps its promises. `bell strength` asks how much those promises tell a caller.

## bell strength

```sh
bell strength
bell strength positive
bell strength Buffer::read size --timeout 120
```

Run it in a project after `bell install`. It needs compiler 0.1.0-preview.4 or newer and its [proof kit](/docs/toolchains#proof-kits). It downloads them if needed and [runs the compiler](/docs/building#where-the-compiler-runs) on Linux, directly or in Docker. To work [offline](/docs/offline), run `bell fetch` before you disconnect, then use `bell strength --offline`.

With no name the compiler checks the public functions it supports in your project, including [internal crates](/docs/manifest#internal-crates) and [programs](/docs/manifest#programs). It skips dependencies, private functions and methods of traits. Give one or more names to narrow the run. A method can be named by its last part or as `Type::method`. If any name has no match, the command ends with `function-not-found`.

Use `--timeout` with a positive whole number of seconds to limit the compiler run. By default there is no time limit. A timeout ends the command with an error and discards any partial answers.

## Try the default tactic

The compiler uses the proofs of each crate to check what a contract allows. If a question stays open, check whether that crate has a `proofs/Lib.antt` with a [default tactic](/docs/proving#--default-tactic).

```sh
bell strength positive --default-tactic
```

This writes a missing `proofs/Lib.antt` for the project and each internal crate under `crates/`, even when you name one function. It leaves existing files, links, dependencies and programs under `bins/` alone. The new files are part of your sources. They stay in place even if the check fails. Without the option, `bell strength` writes no proof files.

The tactic can help show that a contract fixes the outcome or check two different outcomes. A question can still stay open, for example when there is no result to compare.

## Read the answers

Consider a function that promises to return at least its input.

```text
pub fn positive(v: u8) -> u8
    ensures { result ≥ v }
{
    v
}
```

Run `bell strength positive`. For `v = 0`, the contract allows both `result = 0` and `result = 1`. The current body always returns `v`, but a caller relying on the contract alone cannot count on that. If callers need equality, promise `ensures { result ≡ v }` and run `bell check` again.

The compiler considers the return value and the final values of `&mut` arguments. It gives each function one of three answers.

- **Loose** means the compiler found two different outcomes that meet the contract for the same inputs. It shows the inputs and both outcomes.
- **Fixed** means the contract allows at most one outcome for each input. A fixed contract could still specify the wrong answer or be impossible to satisfy. Without a `total` mark, a function can still panic or run forever.
- **Open** means the compiler could not decide. Read its reason. For example, a function that returns nothing and changes no `&mut` argument has no outcome to compare.

A choice can be part of the design. Say why above the function to keep the finding visible and let it pass in CI.

```text
// strength: loose: either representation is valid
pub fn choice() -> bool { true }
```

Put the comment on its own line directly above the function. It applies to that function alone. If a second choice is intentional too, give that function its own comment, even when both reasons are the same.

To see which changes to the body also pass the proof, try [bell mutate](/docs/mutating).

In VS Code, [show loose and open contracts in Problems](/docs/vscode#contract-strength-in-problems) to jump to a public function.

## Save a SARIF report

```sh
bell strength --fail-on-loose --sarif reports/strength.sarif
```

The SARIF 2.1.0 report locates each unmarked loose contract and each open question in the project. The rule `loose-contract` shows the inputs and both outcomes. The rule `open-contract` gives the reason the question stayed open. Both are warnings by default and errors with `--fail-on-loose`. Fixed contracts and deliberate choices produce no findings.

The run's `properties.functions` counts all checked functions, including those without a finding. Read `properties.exitStatus` to distinguish a successful check from an incomplete one. With [`--json`](/docs/json-output#what-contract-strength-measures), `sarifFile` gives the absolute path of the report.

A relative path starts in the folder where you ran the command. A completed run creates missing parent folders and writes the file even at status `2` or `3`. Use a new path or add `--overwrite` to replace a previous report. A missing function, a compiler error or a timeout leaves any earlier report in place. Collect only the report from the current run.

## Exit status

| Status | Outcome                                                                                                                       |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `0`    | The run finished. With `--fail-on-loose`, at least one function was checked and each was fixed or deliberately loose.         |
| `1`    | The command failed, for example on a missing name, a compiler error or a timeout.                                             |
| `2`    | With `--fail-on-loose`, at least one loose contract has no mark.                                                              |
| `3`    | With `--fail-on-loose`, no unmarked loose contract was found, but a question stayed open or the compiler returned no answers. |

On GitHub Actions, `bell strength` marks each unmarked loose contract and each open question with a warning. Use `bell strength --fail-on-loose` for errors and the statuses above. Use [`--json`](/docs/json-output#what-contract-strength-measures) to read the answers without annotations.

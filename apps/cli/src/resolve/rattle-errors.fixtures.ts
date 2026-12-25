// The stderr of trials of the package spikes, as Rattle 3237c14 printed it.
export const SPEC_ERRORS_BAZEL_PACKAGE = 'spikes';

// Two functions whose contracts are false, under the default tactic.
export const specFalseContractsText = `error: \`max\` has goals that its tactic doesn't prove
 --> spikes/src/lib.rt:2:1
  |
2 | pub fn max(x: u8, y: u8) -> u8
  | ^
      this-call : ThisCall
      args : { x : ℕ; y : ℕ; }
      ranges : { x : args.x < (2 ^ 8); y : args.y < (2 ^ 8); }
      if-x-y : { value : ℕ; branch :
      | inl way
        if-x-y : { is : args.x < args.y; }
        value-is : if-x-y.value ≡ args.x
      | inr way
        if-x-y : { is : args.y ≤ args.x; }
        value-is : if-x-y.value ≡ args.y
      }
      ranges-if-x-y : { value : if-x-y.value < (2 ^ 8); }
    goal returns, line 5 : ⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value
      -- change the statement, or bring in a hypothesis that rules out the values shown — \`grind_qf\`: the goal does not follow.
      -- The hypotheses hold, and the goal fails, where it asks for \`Rattle.spikes.contracts.max-ensures-as-written {𝓁} record {} known.this-call known.args.x known.args.y known.if-x-y.value\`
      -- at \`Rattle.spikes.specs.larger known.args.x known.args.y\` = \`1\`, \`known.if-x-y.value\` = \`0\`, \`known.args.y\` = \`1\`, \`native.Bool.ltb known.args.x known.args.y\` = \`std.Bool.true\`, \`known.args.x\` = \`0\`
    if a goal is false, fix the code, its contract or an invariant
    otherwise answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.spikes.crate.needs use max-returns-goal
      pub max-returns {𝓁} : max-returns-goal {𝓁}
      -- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
      max-returns known = grind_qf

error: \`half_up\` has goals that its tactic doesn't prove
 --> spikes/src/lib.rt:8:1
  |
8 | pub fn half_up(a: u8) -> u8 {
  | ^
      this-call : ThisCall
      args : { a : ℕ; }
      ranges : { a : args.a < (2 ^ 8); }
    goal overflow_add-result, line 9 : (args.a + 1) < (2 ^ 8)
      -- change the statement, or bring in a hypothesis that rules out the values shown — \`grind_qf\`: the goal does not follow.
      -- The hypotheses hold, and the goal fails, where it asks for \`Prim.Native.Nat.◌<◌ (Prim.Native.Nat.◌+◌ known.args.a 1) (Prim.Native.Nat.◌^◌ 2 8)\`, at \`known.args.a\` = \`255\`
    if a goal is false, fix the code, its contract or an invariant
    otherwise answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.spikes.crate.needs use half_up-overflow_add-result-goal
      pub half_up-overflow_add-result {𝓁} : half_up-overflow_add-result-goal {𝓁}
      -- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
      half_up-overflow_add-result known = grind_qf

found 2 errors
`;

// A loop without a tactic and without an answer: what becomes known stands between its goals. Some of it is left out.
export const specUnansweredGoalsText = `error: \`count_above\` has goals that proofs/ doesn't answer
  --> spikes/src/lib.rt:13:1
   |
13 | pub fn count_above(readings: &[u32], limit: u32) -> usize
   | ^
    given loop-x : count_above-loop-x → Type κ
      this-call : ThisCall
      args : { readings : slice-RefSlice-Value ℕ; limit : ℕ; }
      target : Target
    goal loop-x-finite, line 17 : ((slice-iter-impl-Iterator-for-Iter-a-T-members ℕ).remaining.at_most into_iter.result) < endless
      -- if the iterator has no \`remaining\`, give the loop \`loop-x-measure\`
      borrow-next : { new : slice-iter-Iter-Value ℕ; }
      if-x-limit : { is : args.limit < in-Some.field-0.now; }
    goal overflow_add-count, line 19 : (loop-x.count + 1) < (address_space target)
      -- a \`usize\` may have 32 bits here, unless the crate has #![targets("x86_64-linux")]
      -- no longer known: if-x-limit
      drop-x-iterator : ⟦dropped self⟧ where self = borrow-next.new
    goal returns, line 22 : ⟦result ≡ specs.above limit readings.now⟧ where readings = args.readings, limit = args.limit, result = loop-x.count
    to have the default tactic try every goal, put this line in proofs/Lib.antt:
      pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
    or answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.spikes.crate.needs use count_above-loop-x-finite-goal
      pub count_above-loop-x-finite {𝓁} : count_above-loop-x-finite-goal {𝓁}
      -- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
      count_above-loop-x-finite known = grind_qf

found 1 error
`;

// A derived function Rattle calls false, which it says in a line that only looks like a goal.
export const specDerivedGoalText = `error: \`is_wall\` has goals that its tactic doesn't prove
  --> spikes/src/lib.rt:27:1
   |
27 | pub fn is_wall(it: Cell) -> bool { it == Cell::Wall }
   | ^
      this-call : ThisCall
      args : { it : Cell-Value; }
      target : Target
      target-width : address_space target ≡ 2 ^ usize_bits
    goal eq-allowed, line 27 : (Cell-impl-PartialEq-eq-panics_only_if this-call { now = args.it; } { now = Cell-make-Wall; }) → (is_wall-panics_only_if this-call args.it)
    the contract of the derived \`Cell::eq\` lets it panic
      so goal eq-allowed is false, unless that code is never reached
      to rule that out, mark \`Cell\` \`#[total]\`, or start the crate with \`#![total(derives)]\`
    to let \`is_wall\` do that too, remove its \`#[never_panics]\`

found 1 error
`;

// An empty hole and a probe of a term that does not fit, both in an answer.
export const specHolesText = `error: this hole needs \`known.if-x-y.value ≡ larger known.args.x known.args.y\`
 --> spikes/proofs/Lib.antt:8:21
  |
8 | max-returns known = ?
  |                     ^
    this_target : ThisTarget
    known : max-known-2 {𝓁}

error: this hole needs \`known.args.a / 2 + 1 < 256\`
  --> spikes/proofs/Lib.antt:11:37
   |
11 | half_up-overflow_add-result known = {! known.ranges.a !}
   |                                     ^^^^^^^^^^^^^^^^^^^^
    the term in it doesn't fit: expected type \`known.args.a / 2 + 1 < 2 ^ 8\`, but this has type \`known.args.a < 2 ^ 8\` — \`omega\` may prove what is wanted; \`omega h\` also reads a term \`h\`
    (to paste this, add: from RattleGenerated.Prelude use ◌+◌, ◌/◌, ◌<◌, ◌^◌)
    this_target : ThisTarget
    known : half_up-known-0 {𝓁}

found 2 errors
`;

// A hole whose type Rattle lays out over several lines, and one whose type it prints on one.
export const specWideHoleText = `error: this hole needs \`(first-number : ℕ) →
  --> spikes/proofs/Lib.antt:10:10
   |
10 | helper = ?
   |          ^
        Holds first-number →
        (second-number : ℕ) →
        Holds second-number →
        (third-number : ℕ) →
        Holds third-number →
        (fourth-number : ℕ) →
        Holds fourth-number →
          Holds first-number\`
    this_target : ThisTarget

error: this hole needs \`(second-number : ℕ) → Holds second-number → (third-number : ℕ) → Holds third-number → (fourth-number : ℕ) → Holds fourth-number → ℕ → Holds first-number\`
  --> spikes/proofs/Lib.antt:13:35
   |
13 | partial first-number held-first = ?
   |                                   ^
    this_target : ThisTarget
    first-number : ℕ
    held-first : Holds first-number

found 2 errors
`;

// A hole whose type Rattle lays out over several lines, with a note on it.
export const specWideHoleWithNoteText = `error: this hole needs \`(second-number : ℕ) →
  --> spikes/proofs/Lib.antt:10:21
   |
10 | helper held-first = ?
   |                     ^
        Holds second-number →
        (third-number : ℕ) →
        Holds third-number →
        (fourth-number : ℕ) →
        Holds fourth-number →
        (fifth-number : ℕ) →
        Holds fifth-number →
          Holds first-number
        (\`first-number\` is not in scope at this hole, so this text does not paste back. An implicit argument can be bound in the clause first)\`
    this_target : ThisTarget
    first-number : ℕ  (not in scope)
    held-first : Holds first-number

found 1 error
`;

// A misspelled name in specs/.
export const specUnknownNameText = `error: \`lbt\` is not in scope
 --> spikes/specs/Lib.antt:7:20
  |
7 | larger x y = cond (lbt x y) y x
  |                    ^^^

found 1 error
`;

export const specTypeErrorText = `error: expected \`u8\`, found \`bool\`
 --> spikes/src/lib.rt:9:13
  |
9 |     a / 2 + true
  |             ^^^^

found 1 error
`;

// A contract over two lines, whose first ends with a comment.
export const specGoalOfTwoLinesText = `error: \`max\` has goals that its tactic doesn't prove
 --> spikes/src/lib.rt:2:1
  |
2 | pub fn max(x: u8, y: u8) -> u8
  | ^
      this-call : ThisCall
      args : { x : ℕ; y : ℕ; }
      ranges : { x : args.x < (2 ^ 8); y : args.y < (2 ^ 8); }
      if-x-y : { value : ℕ; branch :
      | inl way
        if-x-y : { is : args.x < args.y; }
        value-is : if-x-y.value ≡ args.y
      | inr way
        if-x-y : { is : args.y ≤ args.x; }
        value-is : if-x-y.value ≡ args.x
      }
      ranges-if-x-y : { value : if-x-y.value < (2 ^ 8); }
    goal returns, line 8 : ⟦result ≡ specs.larger x y -- the larger one
     + 1⟧ where x = args.x, y = args.y, result = if-x-y.value
      -- change the statement, or bring in a hypothesis that rules out the values shown — \`grind_qf\`: the goal does not follow.
      -- The hypotheses hold, and the goal fails, where it asks for \`Rattle.spikes.contracts.max-ensures-as-written {𝓁} record {} known.this-call known.args.x known.args.y known.if-x-y.value\`
      -- at \`Rattle.spikes.specs.larger known.args.x known.args.y\` = \`1\`, \`known.if-x-y.value\` = \`1\`, \`known.args.y\` = \`1\`, \`native.Bool.ltb known.args.x known.args.y\` = \`std.Bool.true\`, \`known.args.x\` = \`0\`
    if a goal is false, fix the code, its contract or an invariant
    otherwise answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.spikes.crate.needs use max-returns-goal
      pub max-returns {𝓁} : max-returns-goal {𝓁}
      -- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
      max-returns known = grind_qf

found 1 error
`;

// A named hole in an invariant.
export const specInvariantHoleText = `error: this hole needs \`Type ?ℓ0\`
  --> spikes/proofs/Invariants.antt:12:102
   |
12 |   loop-x = λ now. (now.count + above now.limit now.x-iterator ≡ above now.limit now.readings.now) × (?offset);
   |                                                                                                      ^^^^^^^
    this_target : ThisTarget
    now : count_above-loop-x {𝓁}
    _ : now.count + above now.limit now.x-iterator ≡ above now.limit now.readings.now

found 1 error
`;

// A misspelled name in a clause of a contract.
export const specUnknownClauseNameText =
  `error: \`specs.lager\`: module \`Rattle.spikes.specs\` has no \`lager\` that can be named from here (did you mean \`larger\`?)
 --> spikes/src/lib.rt:3:24
  |
3 |     ensures { result ≡ specs.lager x y }
  |                        ^^^^^^^^^^^

found 1 error
`;

// A syntax error in proofs/.
export const specProofSyntaxErrorText = `error: expected an expression, found \`=\`
 --> spikes/proofs/Lib.antt:5:21
  |
5 | max-returns known = = grind
  |                     ^

found 1 error
`;

// A proof of another statement than the goal.
export const specWrongProofText =
  `error: expected type \`known.args.a / 2 + 1 < 2 ^ 8\`, but this has type \`known.args.a < 2 ^ 8\` — \`omega\` may prove what is wanted; \`omega h\` also reads a term \`h\`
  --> spikes/proofs/Lib.antt:11:37
   |
11 | half_up-overflow_add-result known = known.ranges.a
   |                                     ^^^^^^^^^^^^^^
      (to paste this, add: from RattleGenerated.Prelude use ◌+◌, ◌/◌, ◌<◌, ◌^◌)

found 1 error
`;

// A mod declaration whose file is missing, which Rattle names in the message alone.
export const specMissingModuleText = `error: can't read spikes/src/extra.rt: No such file or directory (os error 2)
`;

// The answer to --only with a prefix no function has.
export const specUnknownPrefixText = `error: no function's name starts with \`nothing\`

found 1 error
`;

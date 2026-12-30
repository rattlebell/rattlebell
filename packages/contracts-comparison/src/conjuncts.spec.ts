import { describe, expect, it } from 'vitest';

import { buildClaimsKey, parseConjuncts } from './conjuncts.ts';

const noPositions = new Map<string, string>();

// Each as `premise, premise ⊢ conclusion`; null where the text does not split.
const listClaims = (text: string): string[] | null =>
{
  const { conjuncts, hasSplit } = parseConjuncts(text, noPositions);
  const claims = conjuncts.map((conjunct) =>
  {
    return [conjunct.premises.join(', '), conjunct.conclusion].filter((part) => part !== '').join(' ⊢ ');
  });

  return hasSplit ? claims : null;
};

describe('parseConjuncts', () =>
{
  it.each([
    ['a ≡ b', ['a ≡ b']],
    ['P → (A × B)', ['P ⊢ A', 'P ⊢ B']],
    ['P → Q → A', ['P, Q ⊢ A']],
    ['P → (Q → A) × B', ['P, Q ⊢ A', 'P ⊢ B']],
    ['((A)) × f (B × C)', ['A', 'f ( B × C )']],
    // What binds weaker than × keeps its sides together.
    ['A × B ⊎ C', ['A × B ⊎ C']],
    // All behind a named part can use its name.
    ['A × (n : ℕ) × B', ['A', '( n : ℕ ) × B']],
    ['f λ x → A × B', ['f λ x → A × B']],
    // So does ∀, and the names behind it are a premise of what follows.
    ['A × ∀ n → B × C', ['A', '∀ n ⊢ B', '∀ n ⊢ C']],
    ['P → ∀ n → Q → A', ['P, Q, ∀ n ⊢ A']],
    // Only a word of its own parts a clause.
    ['a→b×c', ['a→b×c']],
    ['A × f ⦃ B × C ⦄', ['A', 'f ⦃ B × C ⦄']],
    // A bracket in a literal pairs with nothing.
    [`x ≡ b'(' × y ≡ "(" × z ≡ «a (b»`, [`x ≡ b'('`, 'y ≡ "("', 'z ≡ «a (b»']],
    ['A {- ( × -} × B -- ) × C', ['A', 'B']],
    ['A × [f ⦃(B × C)⦄ {D → E}] × F', ['A', '[ f ⦃ ( B × C ) ⦄ { D → E } ]', 'F']],
  ])('splits %j', (text, claims) =>
  {
    expect(listClaims(text)).toEqual(claims);
  });

  it.each(['(A × B', 'A) × B', '(A] × B', 'A ⦃ B', 'A × "b', 'A × «b', 'A × B {- c'])('does not split %j', (text) =>
  {
    expect(listClaims(text)).toBeNull();
    expect(parseConjuncts(text, noPositions).conjuncts).toMatchObject([{ premises: [], text: text }]);
  });

  it('keeps the whole clause and the names of its parameters after a mismatched bracket', () =>
  {
    const text = '([T)] {- × -} × f (T)';

    expect(parseConjuncts(text, new Map([['T', '#0']]))).toMatchObject({
      hasSplit: false,
      conjuncts: [{ text: text, premises: [], conclusion: '( [ #0 ) ] × f ( #0 )' }],
    });
  });

  it('gives each part with its premises as the source writes them', () =>
  {
    const { conjuncts } = parseConjuncts('(P  x) →\n (A × B)', noPositions);

    expect(conjuncts.map((conjunct) => conjunct.text)).toEqual(['(P  x) → A', '(P  x) → B']);
  });

  it.each([
    ['(n : ℕ) → P n × A', [['n : ℕ'], []]],
    ['{m n : ℕ} → Q n → A', [['{ m n : ℕ }']]],
    ['⦃ n : ℕ ⦄ (m : ℕ) → P m.now', [['⦃ n : ℕ ⦄ ( m : ℕ )']]],
    ['∀ m {n} (o : ℕ) → P o', [['∀ m { n } ( o : ℕ )']]],
    // Another name, a name of the premise alone, and one that says that there is none.
    ["(n : ℕ) → P n'", [[]]],
    ['(f (n : ℕ)) → P n', [[]]],
    ['(_ : A) → P _', [[]]],
  ])('knows which premises of %j bind a name that something uses', (text, usedBinders) =>
  {
    expect(parseConjuncts(text, noPositions).conjuncts.map((conjunct) => conjunct.usedBinders)).toEqual(usedBinders);
  });

  it('does not split a clause into more than 300 parts', () =>
  {
    expect(listClaims(Array(299).fill('a').join(' × '))).toHaveLength(299);
    expect(listClaims(Array(301).fill('a').join(' × '))).toBeNull();
    expect(listClaims(Array(500_000).fill('a').join(' × '))).toBeNull();
  });

  it('does not split a clause whose parts repeat a long premise too often', () =>
  {
    const longPremise = 'p'.repeat(3000);

    expect(listClaims(`${longPremise} → (A × B)`)).toHaveLength(2);
    expect(listClaims(`${longPremise} → (A × B × C × D × E × F)`)).toBeNull();
  });

  it('reads brackets of any depth', () =>
  {
    const depth = 200_000;

    expect(listClaims(`${'('.repeat(depth)}A${')'.repeat(depth)}`)).toEqual(['A']);
  });
});

describe('buildClaimsKey', () =>
{
  it.each([
    ['A × (B × C)', '(C × A) × B'],
    ['A × B', 'A -- the first\n  × B {- the second -}'],
    ['P → A × B', '(P → B) × (P → A)'],
    ['P → Q → A', 'Q → P → A'],
    ['f (a)', 'f(a)'],
  ])('is one for %j and %j', (left, right) =>
  {
    expect(buildClaimsKey(left, noPositions)).toBe(buildClaimsKey(right, noPositions));
  });

  it.each([
    ['A × B', 'A'],
    ['P → A', 'A → P'],
    ['a--b', 'a--c'],
    ['"a  b"', '"a b"'],
    ['A {- b', 'A {- c'],
  ])('tells %j from %j', (left, right) =>
  {
    expect(buildClaimsKey(left, noPositions)).not.toBe(buildClaimsKey(right, noPositions));
  });

  it('knows a parameter by its position, but not in a literal', () =>
  {
    const positionsBefore = new Map([['T', '#0']]);
    const positionsAfter = new Map([['U', '#0']]);

    expect(buildClaimsKey('P T × Q', positionsBefore)).toBe(buildClaimsKey('Q × P U', positionsAfter));
    expect(buildClaimsKey('P "T"', positionsBefore)).not.toBe(buildClaimsKey('P "U"', positionsAfter));
  });
});

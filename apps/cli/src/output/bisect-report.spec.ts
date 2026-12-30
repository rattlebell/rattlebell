import { describe, expect, it } from 'vitest';

import type { BisectOutcome, BisectResult } from '../resolve/bisect/bisect-result.ts';
import type { Restore } from '../resolve/bisect/restore.ts';

import { buildTimedOutAnswer } from '@rattlebell/contract/reported-text';

import {
  buildSpecBisectResult,
  buildSpecCulprit,
  buildSpecCulpritPackage,
  buildSpecFoundOutcome,
  buildSpecLeftOut,
  buildSpecProvedState,
  buildSpecReplacedStart,
  buildSpecUnprovedState,
  specWideRestore,
} from '../resolve/bisect/bisect-result.fixtures.ts';
import { listSpecPackagesAtVersions, toSpecName } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specAcceptedAnswer, specRefusedAnswer } from '../testing/proof-system.ts';
import { listBisectBlocks } from './bisect-report.ts';

const drawSpecBisect = (result: BisectResult, isVerbose = false): { person: string; plain: string; } =>
{
  return drawSpecResult({ blocks: listBisectBlocks }, result, { isVerbose: isVerbose });
};

const geometryVersions = { name: 'geometry', lastGoodVersion: '2.0.0', firstBadVersion: '2.1.0' };
const geometry = buildSpecCulpritPackage(geometryVersions);
const uncomparedGeometry = buildSpecCulpritPackage({
  ...geometryVersions,
  notComparedReason: 'The run was interrupted.',
});
const uncomparedHttp = buildSpecCulpritPackage({
  name: 'acme__http',
  lastGoodVersion: '2.0.0',
  firstBadVersion: '3.0.0',
  notComparedReason: 'The run was interrupted.',
});

const refusedState = buildSpecProvedState({ geometry: '2.1.0', yaml: '1.4.0' }, specRefusedAnswer);
const acceptedState = buildSpecProvedState({ geometry: '2.0.0', yaml: '1.3.0' }, specAcceptedAnswer);
const timedOutState = buildSpecProvedState({ geometry: '2.0.0', yaml: '1.4.0' }, buildTimedOutAnswer(60));
const graphlessState = buildSpecUnprovedState({ geometry: '2.0.0', yaml: '1.3.0' }, 'No versions fit together.');

const GEOMETRY_GOAL_PLAIN = `Not proved with geometry 2.1.0:
  app 1.0.0: refused, with 1 unproved goal:
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x`;

const GEOMETRY_GOAL_PERSON = `  Not proved with geometry 2.1.0
    ✗ app 1.0.0   refused, with 1 unproved goal
      src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x`;

const GEOMETRY_UNCOMPARED_PLAIN = `What changed from geometry 2.0.0 to 2.1.0:
  Not compared: The run was interrupted.
  \`bell diff geometry@2.0.0 geometry@2.1.0\` repeats the comparison`;

const GEOMETRY_UNCOMPARED_PERSON = `  What changed from geometry 2.0.0 to 2.1.0
    Not compared: The run was interrupted.
    b diff geometry@2.0.0 geometry@2.1.0 repeats the comparison`;

const HTTP_UNCOMPARED_PLAIN = `What changed from @acme/http 2.0.0 to 3.0.0:
  Not compared: The run was interrupted.
  \`bell diff @acme/http@2.0.0 @acme/http@3.0.0\` repeats the comparison`;

const HTTP_UNCOMPARED_PERSON = `  What changed from @acme/http 2.0.0 to 3.0.0
    Not compared: The run was interrupted.
    b diff @acme/http@2.0.0 @acme/http@3.0.0 repeats the comparison`;

const RESTORE_LINE = 'Run `bell add geometry@=2.0.0` to go back to the last version that proves; bell does not run it';

const REST_PLAIN =
  'The search stopped here and did not judge every other update: if `bell check` still refuses the project after the way back, one more `bell bisect` finds the next';

const REST_PERSON = `  The search stopped here and did not judge every other update: if b check still refuses the
  project after the way back, one more b bisect finds the next`;

const NEXT_PERSON = '  Next   b add geometry@=2.0.0   go back to the last version that proves';

describe('the package that broke the proof', () =>
{
  const onePackage = buildSpecBisectResult(buildSpecFoundOutcome([buildSpecCulprit([geometry])]), {
    states: [refusedState, acceptedState],
  });

  it('stands with its open goals, what changed in it, and the way back', () =>
  {
    expect(drawSpecBisect(onePackage)).toEqual({
      plain: `geometry 2.1.0 breaks the proof
  The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PLAIN}

What changed from geometry 2.0.0 to 2.1.0:
  Promises less, or asks for more: 1 change
    geometry::scale: clause ensures gone
      was: result ≡ x + x
  geometry 2.1.0 promises less than 2.0.0, or asks for more
    Unchanged: 12 functions, 1 type
  This compares texts and proves nothing: whether a new clause implies the old one stays unknown
  Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: accepted

The way back:
  ${RESTORE_LINE}

${REST_PLAIN}
`,
      person: `
  ✗ geometry 2.1.0 breaks the proof
    The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PERSON}

  What changed from geometry 2.0.0 to 2.1.0
    ✗ Promises less, or asks for more: 1 change
      geometry::scale: clause ensures gone
        was: result ≡ x + x

    ✗ geometry 2.1.0 promises less than 2.0.0, or asks for more
      Unchanged: 12 functions, 1 type

    This compares texts and proves nothing: whether a new clause implies the old one stays unknown
    Not compared: constants, statics, type aliases, traits, macros, what another crate declares,
    and the definitions a clause names

${REST_PERSON}

${NEXT_PERSON}
`,
    });
  });

  it('comes with every state that was tried for a person who asks for it', () =>
  {
    expect(drawSpecBisect(onePackage, true).person).toContain(`
  Versions tried
    ✗ geometry 2.1.0, yaml 1.4.0: refused
    ✓ geometry 2.0.0, yaml 1.3.0: accepted
`);
  });

  it('can be several that no proof told apart', () =>
  {
    const result = buildSpecBisectResult(
      buildSpecFoundOutcome([buildSpecCulprit([uncomparedGeometry, uncomparedHttp])]),
    );

    expect(drawSpecBisect(result)).toEqual({
      plain: `geometry 2.1.0 and @acme/http 3.0.0 break the proof
  The last versions a proof accepted are geometry 2.0.0 and @acme/http 2.0.0
  No proof told these packages apart, so nothing tells which of them is at fault

Not proved with geometry 2.1.0 and @acme/http 3.0.0:
  app 1.0.0: refused, with 1 unproved goal:
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x

${GEOMETRY_UNCOMPARED_PLAIN}

${HTTP_UNCOMPARED_PLAIN}

The way back:
  ${RESTORE_LINE}

${REST_PLAIN}
`,
      person: `
  ✗ geometry 2.1.0 and @acme/http 3.0.0 break the proof
    The last versions a proof accepted are geometry 2.0.0 and @acme/http 2.0.0
    No proof told these packages apart, so nothing tells which of them is at fault

  Not proved with geometry 2.1.0 and @acme/http 3.0.0
    ✗ app 1.0.0   refused, with 1 unproved goal
      src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x

${GEOMETRY_UNCOMPARED_PERSON}

${HTTP_UNCOMPARED_PERSON}

${REST_PERSON}

${NEXT_PERSON}
`,
    });
  });

  it('can be several that fail only together', () =>
  {
    const result = buildSpecBisectResult(
      buildSpecFoundOutcome([buildSpecCulprit([uncomparedGeometry]), buildSpecCulprit([uncomparedHttp])]),
    );

    expect(drawSpecBisect(result)).toEqual({
      plain: `geometry and @acme/http break the proof only together
  First without a proof: geometry 2.1.0, last with one: geometry 2.0.0
  First without a proof: @acme/http 3.0.0, last with one: @acme/http 2.0.0
  Each was tried beside the others at their current versions, so it is enough when one of them goes back

${GEOMETRY_GOAL_PLAIN}

Not proved with @acme/http 3.0.0:
  app 1.0.0: refused, with 1 unproved goal:
    src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x

${GEOMETRY_UNCOMPARED_PLAIN}

${HTTP_UNCOMPARED_PLAIN}

The way back:
  ${RESTORE_LINE}

${REST_PLAIN}
`,
      person: `
  ✗ geometry and @acme/http break the proof only together
    First without a proof: geometry 2.1.0, last with one: geometry 2.0.0
    First without a proof: @acme/http 3.0.0, last with one: @acme/http 2.0.0
    Each was tried beside the others at their current versions, so it is enough when one of them
    goes back

${GEOMETRY_GOAL_PERSON}

  Not proved with @acme/http 3.0.0
    ✗ app 1.0.0   refused, with 1 unproved goal
      src/lib.rt:3:7 in scale: returns : ⟦result ≡ x + x + 1⟧ where x = args.x

${GEOMETRY_UNCOMPARED_PERSON}

${HTTP_UNCOMPARED_PERSON}

${REST_PERSON}

${NEXT_PERSON}
`,
    });
  });

  it('stands with each package that came into the project with it', () =>
  {
    const bringing = buildSpecCulprit([uncomparedGeometry], {
      broughtAlong: listSpecPackagesAtVersions({ yaml: '1.4.0' }),
    });
    const single = buildSpecBisectResult(buildSpecFoundOutcome([bringing]));
    const several = buildSpecBisectResult(
      buildSpecFoundOutcome([bringing, buildSpecCulprit([uncomparedHttp])]),
    );

    expect(drawSpecBisect(single).plain).toContain(`geometry 2.1.0 breaks the proof
  The last version that proves is geometry 2.0.0
  yaml 1.4.0 came into the project with geometry 2.1.0, so it can be at fault as well
`);
    expect(drawSpecBisect(several).plain).toContain(`geometry and @acme/http break the proof only together
  First without a proof: geometry 2.1.0, last with one: geometry 2.0.0
  yaml 1.4.0 came into the project with geometry 2.1.0, so it can be at fault as well
  First without a proof: @acme/http 3.0.0, last with one: @acme/http 2.0.0
`);
  });

  it('stands with what stays open: a version left out, a partner, and a state without an answer', () =>
  {
    const culprit = buildSpecCulprit([uncomparedGeometry], {
      leftOut: [
        buildSpecLeftOut('geometry', '2.0.1', { kind: 'yanked' }),
        buildSpecLeftOut('geometry', '2.0.2', { kind: 'unanswered', text: 'The download failed.' }),
        buildSpecLeftOut('geometry', '2.0.3', { kind: 'passed-over' }),
        buildSpecLeftOut('geometry', '2.0.4', { kind: 'not-held' }),
      ],
    });
    const result = buildSpecBisectResult(
      buildSpecFoundOutcome([culprit], {
        openPartners: [toSpecName('yaml'), toSpecName('acme__http')],
        restore: specWideRestore,
      }),
      { states: [refusedState, acceptedState, timedOutState] },
    );

    expect(drawSpecBisect(result)).toEqual({
      plain: `geometry 2.1.0, or a version left out before it, breaks the proof
  The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PLAIN}

${GEOMETRY_UNCOMPARED_PLAIN}

warning  Left out: 4 versions between the last that proves and the first that does not
  geometry 2.0.1: yanked
  geometry 2.0.2: no answer. The download failed.
  geometry 2.0.3: not tried, since no versions of the other packages were found that fit beside it
  geometry 2.0.4: not tried, since the last set of versions that proves does not hold the package
  The first version that breaks the proof can be one of them
warning  One more package may belong to it
  It can be one of these: yaml, @acme/http
  The proofs that would tell gave no answer

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: accepted
  warning  geometry 2.0.0, yaml 1.4.0: no answer
    app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

The timeout stopped a proof. A higher \`--timeout\` may answer it

The way back:
  ${RESTORE_LINE}
  geometry becomes a direct dependency, which the project does not list yet

  What moves along with it:
    @acme/http  3.0.0 → 2.0.0, an older version
    yaml        removed 1.0.0, which no package needs any more

${REST_PLAIN}
`,
      person: `
  ✗ geometry 2.1.0, or a version left out before it, breaks the proof
    The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PERSON}

${GEOMETRY_UNCOMPARED_PERSON}

  ▲ Left out: 4 versions between the last that proves and the first that does not
    geometry 2.0.1: yanked
    geometry 2.0.2: no answer. The download failed.
    geometry 2.0.3: not tried, since no versions of the other packages were found that fit beside
    it
    geometry 2.0.4: not tried, since the last set of versions that proves does not hold the package
    The first version that breaks the proof can be one of them

  ▲ One more package may belong to it
    It can be one of these: yaml, @acme/http
    The proofs that would tell gave no answer

  Versions tried
    ▲ geometry 2.0.0, yaml 1.4.0: no answer
      app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

  The timeout stopped a proof. A higher --timeout may answer it

  The way back
    geometry becomes a direct dependency, which the project does not list yet

    What moves along with it
      @acme/http   3.0.0 → 2.0.0, an older version
      yaml         removed 1.0.0, which no package needs any more

${REST_PERSON}

${NEXT_PERSON}
`,
    });
  });

  it.each<{ title: string; restore: Restore; plain: string; person: string; }>([
    {
      title: 'a refused version',
      restore: { kind: 'none', refusal: { kind: 'yanked' } },
      plain: `  bell found no call of \`bell add\` that brings the project back
  The last version that proves is held back: yanked`,
      person: `    bell found no call of b add that brings the project back
    The last version that proves is held back: yanked`,
    },
    {
      title: 'no graph',
      restore: { kind: 'none', refusal: { kind: 'no-graph' } },
      plain: `  bell found no call of \`bell add\` that brings the project back
  No call it tried leads to versions that fit together and that a proof accepted`,
      person: `    bell found no call of b add that brings the project back
    No call it tried leads to versions that fit together and that a proof accepted`,
    },
    {
      title: 'a search that gave up',
      restore: { kind: 'none', refusal: { kind: 'gave-up' } },
      plain: `  bell found no call of \`bell add\` that brings the project back
  The search for versions that fit together with the last one that proves gave up; it found none, and it did not prove that there are none`,
      person: `    bell found no call of b add that brings the project back
    The search for versions that fit together with the last one that proves gave up; it found none,
    and it did not prove that there are none`,
    },
    {
      title: 'an error before it was known',
      restore: { kind: 'unsettled', reason: 'The registry did not answer.' },
      plain: `  Whether a call of \`bell add\` brings the project back is not known
  The registry did not answer.`,
      person: `    Whether a call of b add brings the project back is not known
    The registry did not answer.`,
    },
  ])('says why no call goes back: $title', ({ restore, plain, person }) =>
  {
    const result = buildSpecBisectResult(
      buildSpecFoundOutcome([buildSpecCulprit([uncomparedGeometry])], { restore: restore }),
    );

    expect(drawSpecBisect(result)).toEqual({
      plain: `geometry 2.1.0 breaks the proof
  The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PLAIN}

${GEOMETRY_UNCOMPARED_PLAIN}

The way back:
${plain}

${REST_PLAIN}
`,
      person: `
  ✗ geometry 2.1.0 breaks the proof
    The last version that proves is geometry 2.0.0

${GEOMETRY_GOAL_PERSON}

${GEOMETRY_UNCOMPARED_PERSON}

  The way back
${person}

${REST_PERSON}
`,
    });
  });
});

describe('a bisect that found no package', () =>
{
  it.each<{ outcome: BisectOutcome; states: BisectResult['states']; plain: string; person: string; }>([
    {
      outcome: { kind: 'nothing-broken' },
      states: [acceptedState],
      plain: `Nothing is broken
  The project proves as it stands

Versions tried:
  geometry 2.0.0, yaml 1.3.0: accepted
`,
      person: `
  ◆ Nothing is broken
    The project proves as it stands
\x07`,
    },
    {
      outcome: { kind: 'project', hasMovedPackages: true },
      states: [refusedState, { ...refusedState, versions: acceptedState.versions }],
      plain: `The change lies in the project itself
  The project is refused with the earlier versions too, so no update is at fault

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: refused
`,
      person: `
  ✗ The change lies in the project itself
    The project is refused with the earlier versions too, so no update is at fault

  Versions tried
    ✗ geometry 2.0.0, yaml 1.3.0: refused
`,
    },
    {
      outcome: { kind: 'project', hasMovedPackages: false },
      states: [{ ...refusedState, versions: [] }],
      plain: `The change lies in the project itself
  No package moved since the earlier lockfile, so no update is at fault

Versions tried:
  The project as it stands: refused
`,
      person: `
  ✗ The change lies in the project itself
    No package moved since the earlier lockfile, so no update is at fault

  Versions tried
    ✗ The project as it stands: refused
`,
    },
    {
      outcome: { kind: 'current-unanswered' },
      states: [timedOutState],
      plain: `warning  No answer: nothing tells whether the project proves as it stands
  So nothing tells either whether an update broke it

Versions tried:
  warning  geometry 2.0.0, yaml 1.4.0: no answer
    app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

The timeout stopped a proof. A higher \`--timeout\` may answer it
`,
      person: `
  ▲ No answer: nothing tells whether the project proves as it stands
    So nothing tells either whether an update broke it

  Versions tried
    ▲ geometry 2.0.0, yaml 1.4.0: no answer
      app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

  The timeout stopped a proof. A higher --timeout may answer it
`,
    },
    {
      outcome: { kind: 'earlier-unanswered' },
      states: [refusedState, graphlessState],
      plain: `warning  No answer: nothing tells whether the project proves with the earlier versions
  The cause can be an update or the project itself

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  warning  geometry 2.0.0, yaml 1.3.0: no answer
    No versions fit together.
`,
      person: `
  ▲ No answer: nothing tells whether the project proves with the earlier versions
    The cause can be an update or the project itself

  Versions tried
    ▲ geometry 2.0.0, yaml 1.3.0: no answer
      No versions fit together.
`,
    },
    {
      outcome: {
        kind: 'packages-unanswered',
        names: [toSpecName('geometry'), toSpecName('yaml')],
      },
      states: [refusedState, acceptedState, timedOutState],
      plain: `warning  No answer: the proofs that would name the package gave none
  It can still be one of these: geometry, yaml

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: accepted
  warning  geometry 2.0.0, yaml 1.4.0: no answer
    app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

The timeout stopped a proof. A higher \`--timeout\` may answer it
`,
      person: `
  ▲ No answer: the proofs that would name the package gave none
    It can still be one of these: geometry, yaml

  Versions tried
    ✗ geometry 2.1.0, yaml 1.4.0: refused
    ✓ geometry 2.0.0, yaml 1.3.0: accepted
    ▲ geometry 2.0.0, yaml 1.4.0: no answer
      app 1.0.0: undecided, since the timeout of 60 seconds stopped the proof

  The timeout stopped a proof. A higher --timeout may answer it
`,
    },
    {
      outcome: { kind: 'interrupted' },
      states: [refusedState, acceptedState],
      plain: `warning  No answer: the run was interrupted
  It had tried 2 sets of versions

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: accepted
`,
      person: `
  ▲ No answer: the run was interrupted
    It had tried 2 sets of versions

  Versions tried
    ✗ geometry 2.1.0, yaml 1.4.0: refused
    ✓ geometry 2.0.0, yaml 1.3.0: accepted
`,
    },
  ])('says so for $outcome.kind', ({ outcome, states, plain, person }) =>
  {
    expect(drawSpecBisect(buildSpecBisectResult(outcome, { states: states }))).toEqual({
      plain: plain,
      person: person,
    });
  });

  it('names each package that could not start at its earlier version, with the reason', () =>
  {
    const result = buildSpecBisectResult({ kind: 'earlier-unreachable' }, {
      states: [refusedState, { ...refusedState, versions: acceptedState.versions }],
      replacedStarts: [
        buildSpecReplacedStart({ name: 'geometry', earlierVersion: '1.9.0', startVersion: '2.0.0', refusal: null }),
        buildSpecReplacedStart({
          name: 'yaml',
          earlierVersion: '1.2.0',
          startVersion: '1.3.0',
          refusal: { kind: 'yanked' },
        }),
      ],
    });

    expect(drawSpecBisect(result)).toEqual({
      plain: `warning  No answer: the project could not be tried with all of its earlier versions
  It is refused with the versions it could take instead, which does not say how it stood with the earlier ones
warning  Not tried at the earlier version: 2 packages
  geometry 2.0.0 instead of 1.9.0: the ranges of the packages, or what the platform accepted them with, keep it out
  yaml 1.3.0 instead of 1.2.0: yanked

Versions tried:
  geometry 2.1.0, yaml 1.4.0: refused
  geometry 2.0.0, yaml 1.3.0: refused
`,
      person: `
  ▲ No answer: the project could not be tried with all of its earlier versions
    It is refused with the versions it could take instead, which does not say how it stood with the
    earlier ones

  ▲ Not tried at the earlier version: 2 packages
    geometry 2.0.0 instead of 1.9.0: the ranges of the packages, or what the platform accepted them
    with, keep it out
    yaml 1.3.0 instead of 1.2.0: yanked

  Versions tried
    ✗ geometry 2.0.0, yaml 1.3.0: refused
`,
    });
  });
});

describe('a text from outside', () =>
{
  const FOREIGN_TEXT = 'It \u001b[2Jfailed\nhere.';

  it('brings no control character and no line of its own into the report', () =>
  {
    const culprit = buildSpecCulprit(
      [buildSpecCulpritPackage({ ...geometryVersions, notComparedReason: FOREIGN_TEXT })],
      { leftOut: [buildSpecLeftOut('geometry', '2.0.1', { kind: 'unanswered', text: FOREIGN_TEXT })] },
    );
    const result = buildSpecBisectResult(
      buildSpecFoundOutcome([culprit], { restore: { kind: 'unsettled', reason: FOREIGN_TEXT } }),
      { states: [buildSpecUnprovedState({ geometry: '2.0.1' }, FOREIGN_TEXT)] },
    );
    const drawn = drawSpecBisect(result);

    for (const text of [drawn.plain, drawn.person])
    {
      expect(text).not.toContain('\u001b');
      expect(text.match(/It \[2Jfailed here\./gu)).toHaveLength(4);
    }
  });
});

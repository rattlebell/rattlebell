import { describe, expect, it } from 'vitest';

import type { DeclaredExternItems } from './open-assumptions.ts';

import { BODIES_FILE_MAX_BYTES } from '@rattlebell/contract/limits';
import { packageNameSchema } from '@rattlebell/contract/names';

import {
  buildSpecBodiesFile,
  DECOY_BODIES,
  FORMS_BODIES,
  GIVES_LIB_BODIES,
  GLOBAL_BODIES,
  HOLE_LIB_BODIES,
  IDLE_LIB_BODIES,
  LENGTHS_BODIES,
  RUSTY_BODIES,
} from './open-assumptions.fixtures.ts';
import { findDeclaredExternItems, findVerdictAssumptions } from './open-assumptions.ts';

const SPEC_CRATE_NAMES = ['hole_lib', 'ccall_lib', 'probe_app'].map((name) => packageNameSchema.parse(name));

const UNREADABLE: DeclaredExternItems = { kind: 'unreadable' };
const NOTHING_DECLARED: DeclaredExternItems = { kind: 'read', items: [] };

describe('findVerdictAssumptions', () =>
{
  it('names every item of an extern "Rattle" block as the source spells it', () =>
  {
    // The text of a recorded run, with a second item in a module behind it.
    const text =
      `error: the program uses \`hole_lib::extern-claimed_two\`, which is declared in an \`extern "Rattle"\` block and which no crate defines

error: the program uses \`hole_lib::deep::extern-r#match\`, which is declared in an \`extern "Rattle"\` block and which no crate defines

found 2 errors
`;

    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([
      { kind: 'extern-item', name: 'hole_lib::claimed_two' },
      { kind: 'extern-item', name: 'hole_lib::deep::r#match' },
    ]);
  });

  it('names an item of a crate of the check as foreign, and one of the library of Rattle as unproved', () =>
  {
    // The text of a recorded run, with an item of the library of Rattle behind it.
    const text =
      `error: the program needs \`ccall_lib::getpid\`, which is foreign or which its crate's theorem leaves out

    \`ccall_lib\` uses it, and isn't sliced, so all of it counts

error: the program needs \`std::process::exit\`, which is foreign or which its crate's theorem leaves out

    \`ccall_lib\` uses it, and isn't sliced, so all of it counts

found 2 errors
`;

    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([
      { kind: 'foreign', name: 'ccall_lib::getpid' },
      { kind: 'unproved-module', name: 'std::process::exit' },
    ]);
  });

  it.each([
    '',
    'the linker gave up\n',
    'error: the program needs a foreign function hole_lib leaves open\n',
    "note: error: the program needs `ccall_lib::getpid`, which is foreign or which its crate's theorem leaves out\n",
  ])('names nothing for the text %j', (text) =>
  {
    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([]);
  });
});

describe('findDeclaredExternItems on files of Rattle', () =>
{
  it('finds an item of an extern "Rattle" block the crate uses, and one that nothing uses', () =>
  {
    expect(findDeclaredExternItems({ bodies: HOLE_LIB_BODIES, crateName: 'hole_lib' })).toEqual({
      kind: 'read',
      items: [{ kind: 'extern-item', name: 'hole_lib::claimed_two' }],
    });
    expect(findDeclaredExternItems({ bodies: IDLE_LIB_BODIES, crateName: 'idle_lib' })).toEqual({
      kind: 'read',
      items: [{ kind: 'extern-item', name: 'idle_lib::claimed_three' }],
    });
  });

  it('finds none in a crate that defines the item of another crate', () =>
  {
    expect(findDeclaredExternItems({ bodies: GIVES_LIB_BODIES, crateName: 'gives_lib' })).toEqual(NOTHING_DECLARED);
  });

  it('finds the functions of C, also in a module, under another link name, and from a macro', () =>
  {
    expect(findDeclaredExternItems({ bodies: FORMS_BODIES, crateName: 'forms' })).toEqual({
      kind: 'read',
      items: [
        { kind: 'foreign', name: 'forms::getpid' },
        { kind: 'foreign', name: 'forms::parent' },
        { kind: 'foreign', name: 'forms::deep::getuid' },
        { kind: 'foreign', name: 'forms::getgid' },
      ],
    });
  });

  it('finds the functions of Rust, also a method of an impl', () =>
  {
    expect(findDeclaredExternItems({ bodies: RUSTY_BODIES, crateName: 'rusty' })).toEqual({
      kind: 'read',
      items: [
        { kind: 'foreign', name: 'rusty::text::empty' },
        { kind: 'foreign', name: 'rusty::text::impl-Drop-for-Text::drop' },
      ],
    });
  });

  it('takes no function of the source named adapter for a foreign one', () =>
  {
    expect(findDeclaredExternItems({ bodies: DECOY_BODIES, crateName: 'decoy' })).toEqual(NOTHING_DECLARED);
  });

  it('finds a path at each side of the length Rattle writes in one byte, and behind a link symbol past it', () =>
  {
    expect(findDeclaredExternItems({ bodies: LENGTHS_BODIES, crateName: 'lengths' })).toEqual({
      kind: 'read',
      items: [
        { kind: 'foreign', name: 'lengths::long_symbol' },
        { kind: 'extern-item', name: `lengths::n128_${'q'.repeat(107)}` },
        { kind: 'extern-item', name: `lengths::n254_${'q'.repeat(233)}` },
        { kind: 'extern-item', name: `lengths::n255_${'q'.repeat(234)}` },
      ],
    });
  });

  it('finds the declarations of the allocator in the library of Rattle', () =>
  {
    expect(findDeclaredExternItems({ bodies: GLOBAL_BODIES, crateName: 'global' })).toEqual({
      kind: 'read',
      items: ['Held', 'allocate', 'deallocate', 'allocate_zeroed', 'reallocate'].map((name) =>
      {
        return { kind: 'extern-item', name: `global::${name}` };
      }),
    });
  });
});

describe('findDeclaredExternItems on a file Rattle does not write so', () =>
{
  it.each([
    { title: 'an empty file', bodies: new Uint8Array() },
    { title: 'a file that ends in its header', bodies: HOLE_LIB_BODIES.subarray(0, 45) },
    { title: 'a file without the header', bodies: HOLE_LIB_BODIES.subarray(1) },
    { title: 'the file of another crate', bodies: IDLE_LIB_BODIES },
  ])('cannot read $title', (testCase) =>
  {
    expect(findDeclaredExternItems({ bodies: testCase.bodies, crateName: 'hole_lib' })).toEqual(UNREADABLE);
  });

  it('cannot read a file whose crate name only begins with the name of the crate', () =>
  {
    expect(findDeclaredExternItems({ bodies: buildSpecBodiesFile('hole_lib', []), crateName: 'hole' })).toEqual(
      UNREADABLE,
    );
  });

  it('cannot read a file that reaches the limit, whose end may be cut off', () =>
  {
    const bodies = new Uint8Array(BODIES_FILE_MAX_BYTES);

    bodies.set(GIVES_LIB_BODIES);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'gives_lib' })).toEqual(UNREADABLE);
    expect(findDeclaredExternItems({ bodies: bodies.subarray(1), crateName: 'gives_lib' })).toEqual(UNREADABLE);
    expect(findDeclaredExternItems({ bodies: bodies.subarray(0, -1), crateName: 'gives_lib' })).toEqual(
      NOTHING_DECLARED,
    );
  });

  it.each([
    { title: 'a length past its end', parts: [40, 'lib::extern-area', 0] },
    { title: 'a length of zero', parts: [0, 'lib::extern-area', 0] },
    { title: 'a wide length past its end', parts: [0xff, 0xff, 0xff, 0xff, 0xff, 'lib::extern-area', 0] },
    { title: 'a length that ends before the marker', parts: [4, 'lib::extern-area', 0] },
  ])('cannot read a file that spells a declaration behind $title', (testCase) =>
  {
    const bodies = buildSpecBodiesFile('lib', testCase.parts);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual(UNREADABLE);
  });

  it('cannot read a file whose string literal spells a declaration of the crate', () =>
  {
    // A literal stands behind 32 bits of length.
    const bodies = buildSpecBodiesFile('lib', [16, 0, 0, 0, 'lib::extern-area', 0]);
    const inSentence = buildSpecBodiesFile('lib', [25, 0, 0, 0, 'see lib::extern-area here', 0]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual(UNREADABLE);
    expect(findDeclaredExternItems({ bodies: inSentence, crateName: 'lib' })).toEqual(UNREADABLE);
  });

  it('counts a literal that spells the length as well, and still finds the declaration behind it', () =>
  {
    const literalText = `${String.fromCodePoint(16)}lib::extern-fake`;
    const bodies = buildSpecBodiesFile('lib', [17, 0, 0, 0, literalText, 0, 16, 'lib::extern-area', 1]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual({
      kind: 'read',
      items: [{ kind: 'extern-item', name: 'lib::fake' }, { kind: 'extern-item', name: 'lib::area' }],
    });
  });

  it('finds a declaration whose neighboring bytes read as bytes of a path', () =>
  {
    // 58 is the byte of a colon, so the length of this path reads as the end of a longer one.
    const longName = 'a'.repeat(58 - 'lib::extern-'.length);
    const bodies = buildSpecBodiesFile('lib', ['x', 58, `lib::extern-${longName}`, 'lib::extern-b']);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual({
      kind: 'read',
      items: [{ kind: 'extern-item', name: `lib::${longName}` }],
    });
  });

  it('passes over a declaration of a crate whose name ends with the name of the crate', () =>
  {
    const bodies = buildSpecBodiesFile('lib', [21, 'hole_lib::extern-area', 1]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual(NOTHING_DECLARED);
  });

  it('answers a name with bytes that are no UTF-8, instead of hiding it', () =>
  {
    const bodies = buildSpecBodiesFile('lib', [14, 'lib::extern-', 0xc3, 0x80, 1, 13, 'lib::extern-', 0xc3, 1]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toMatchObject({
      kind: 'read',
      items: [{ kind: 'extern-item' }, { kind: 'extern-item', name: `lib::${String.fromCodePoint(0xfffd)}` }],
    });
  });

  it.each([
    { title: 'the name of the crate over and over', unit: 'lib::' },
    { title: 'one path without an end', unit: 'a' },
    {
      title: 'a foreign pair over and over',
      unit: `${String.fromCodePoint(1)}s${String.fromCodePoint(15)}lib::f::adapter`,
    },
    { title: 'a pair whose symbol run never ends', unit: 'slib::f::adapter' },
  ])('reads a file of several megabytes in time that grows with its length: $title', (testCase) =>
  {
    const head = buildSpecBodiesFile('lib', [0, 'lib::']);
    const body = new TextEncoder().encode(testCase.unit.repeat(Math.ceil(4_000_000 / testCase.unit.length)));
    const bodies = new Uint8Array(head.length + body.length);

    bodies.set(head);
    bodies.set(body, head.length);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' }).kind).toBe('read');
    // A second pass per path would take hours, so the timeout is wide enough for a slow machine.
  }, 10_000);
});

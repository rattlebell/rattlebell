import { describe, expect, it } from 'vitest';

import type { OpenAssumption } from '@rattlebell/contract/platform-checks';

import {
  buildSpecBodiesFile,
  buildSpecItemParts,
  DECOY_BODIES,
  FORMS_BODIES,
  GIVES_LIB_BODIES,
  GLOBAL_BODIES,
  HOLE_LIB_BODIES,
  IDLE_LIB_BODIES,
  LENGTHS_BODIES,
  RUSTY_BODIES,
} from './bodies-file.fixtures.ts';
import {
  BODIES_FILE_MAX_BYTES,
  findDeclaredExternItems,
  getCrateDeclarations,
  listCheckBodiesFiles,
} from './bodies-file.ts';
import { buildSpecCheckCrate } from './check-plan.fixtures.ts';

const SPEC_GLOBAL_BODIES_FILE_NAME = 'external/rattle+/library/global/global.rtb';

describe('listCheckBodiesFiles', () =>
{
  it('lists the file of global first, then that of each library, and none of a program', () =>
  {
    const crates = [
      buildSpecCheckCrate({ name: 'acme__base' }),
      buildSpecCheckCrate({ name: 'app', kind: 'program', dependencyNames: ['acme__base'] }),
    ];

    expect(listCheckBodiesFiles(crates)).toEqual([
      { name: SPEC_GLOBAL_BODIES_FILE_NAME, crateName: 'global' },
      { name: 'acme__base/acme__base.rtb', crateName: 'acme__base' },
    ]);
  });
});

describe('getCrateDeclarations', () =>
{
  const lib = buildSpecCheckCrate({ name: 'lib' });
  const globalDeclarations: OpenAssumption[] = [{ kind: 'extern-item', name: 'global::allocate' }];

  it('answers what the file of the library declares', () =>
  {
    const declared: OpenAssumption[] = [{ kind: 'extern-item', name: 'lib::area' }];
    const declarations = { [SPEC_GLOBAL_BODIES_FILE_NAME]: globalDeclarations, 'lib/lib.rtb': declared };

    expect(getCrateDeclarations({ crate: lib, declarations: declarations })).toEqual(declared);
  });

  it('answers none for a program, whose file is not read', () =>
  {
    const app = buildSpecCheckCrate({ name: 'app', kind: 'program' });

    expect(getCrateDeclarations({ crate: app, declarations: {} })).toEqual([]);
  });

  it.each<{ title: string; declarations: Record<string, OpenAssumption[] | null>; }>([
    { title: 'its file has no entry', declarations: { [SPEC_GLOBAL_BODIES_FILE_NAME]: globalDeclarations } },
    {
      title: 'its file is unreadable',
      declarations: { [SPEC_GLOBAL_BODIES_FILE_NAME]: globalDeclarations, 'lib/lib.rtb': null },
    },
    { title: 'the file of global has no entry', declarations: { 'lib/lib.rtb': [] } },
    {
      title: 'the file of global is unreadable',
      declarations: { [SPEC_GLOBAL_BODIES_FILE_NAME]: null, 'lib/lib.rtb': [] },
    },
    {
      title: 'the file of global names no declaration',
      declarations: { [SPEC_GLOBAL_BODIES_FILE_NAME]: [], 'lib/lib.rtb': [] },
    },
  ])('answers null for a library where $title', (testCase) =>
  {
    expect(getCrateDeclarations({ crate: lib, declarations: testCase.declarations })).toBeNull();
  });
});

describe('findDeclaredExternItems on files of Rattle', () =>
{
  it('finds an item of an extern "Rattle" block the crate uses, and one that nothing uses', () =>
  {
    expect(findDeclaredExternItems({ bodies: HOLE_LIB_BODIES, crateName: 'hole_lib' })).toEqual([
      { kind: 'extern-item', name: 'hole_lib::claimed_two' },
    ]);
    expect(findDeclaredExternItems({ bodies: IDLE_LIB_BODIES, crateName: 'idle_lib' })).toEqual([
      { kind: 'extern-item', name: 'idle_lib::claimed_three' },
    ]);
  });

  it('finds none in a crate that defines the item of another crate', () =>
  {
    expect(findDeclaredExternItems({ bodies: GIVES_LIB_BODIES, crateName: 'gives_lib' })).toEqual([]);
  });

  it('finds the functions of C, also in a module, under another link name, and from a macro', () =>
  {
    expect(findDeclaredExternItems({ bodies: FORMS_BODIES, crateName: 'forms' })).toEqual([
      { kind: 'foreign', name: 'forms::getpid' },
      { kind: 'foreign', name: 'forms::parent' },
      { kind: 'foreign', name: 'forms::deep::getuid' },
      { kind: 'foreign', name: 'forms::getgid' },
    ]);
  });

  it('finds the functions of Rust, also a method of an impl', () =>
  {
    expect(findDeclaredExternItems({ bodies: RUSTY_BODIES, crateName: 'rusty' })).toEqual([
      { kind: 'foreign', name: 'rusty::text::empty' },
      { kind: 'foreign', name: 'rusty::text::impl-Drop-for-Text::drop' },
    ]);
  });

  it('takes no function of the source named adapter for a foreign one', () =>
  {
    expect(findDeclaredExternItems({ bodies: DECOY_BODIES, crateName: 'decoy' })).toEqual([]);
  });

  it('finds a path at each side of the length Rattle writes in one byte, and behind a link symbol past it', () =>
  {
    expect(findDeclaredExternItems({ bodies: LENGTHS_BODIES, crateName: 'lengths' })).toEqual([
      { kind: 'foreign', name: 'lengths::long_symbol' },
      { kind: 'extern-item', name: `lengths::n128_${'q'.repeat(107)}` },
      { kind: 'extern-item', name: `lengths::n254_${'q'.repeat(233)}` },
      { kind: 'extern-item', name: `lengths::n255_${'q'.repeat(234)}` },
    ]);
  });

  it('finds the declarations of the allocator in the library of Rattle', () =>
  {
    expect(findDeclaredExternItems({ bodies: GLOBAL_BODIES, crateName: 'global' })).toEqual([
      { kind: 'extern-item', name: 'global::Held' },
      { kind: 'extern-item', name: 'global::allocate' },
      { kind: 'extern-item', name: 'global::deallocate' },
      { kind: 'extern-item', name: 'global::allocate_zeroed' },
      { kind: 'extern-item', name: 'global::reallocate' },
    ]);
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
    expect(findDeclaredExternItems({ bodies: testCase.bodies, crateName: 'hole_lib' })).toBeNull();
  });

  it('cannot read a file whose crate name only begins with the name of the crate', () =>
  {
    expect(findDeclaredExternItems({ bodies: buildSpecBodiesFile('hole_lib', []), crateName: 'hole' })).toBeNull();
  });

  it('cannot read a file that reaches the limit, whose end may be cut off', () =>
  {
    const bodies = new Uint8Array(BODIES_FILE_MAX_BYTES);

    bodies.set(GIVES_LIB_BODIES);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'gives_lib' })).toBeNull();
    expect(findDeclaredExternItems({ bodies: bodies.subarray(0, -1), crateName: 'gives_lib' })).toEqual([]);
  });

  it.each([
    { title: 'a length past its end', parts: [40, 'lib::extern-area', 0] },
    { title: 'a length of zero', parts: [0, 'lib::extern-area', 0] },
    { title: 'a wide length past its end', parts: [0xff, 0xff, 0xff, 0xff, 0xff, 'lib::extern-area', 0] },
    { title: 'a length that ends before the marker', parts: [4, 'lib::extern-area', 0] },
  ])('cannot read a file that spells a declaration behind $title', (testCase) =>
  {
    const bodies = buildSpecBodiesFile('lib', testCase.parts);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toBeNull();
  });

  it('cannot read a file whose string literal spells a declaration of the crate', () =>
  {
    // A literal stands behind 32 bits of length.
    const bodies = buildSpecBodiesFile('lib', [16, 0, 0, 0, 'lib::extern-area', 0]);
    const inSentence = buildSpecBodiesFile('lib', [25, 0, 0, 0, 'see lib::extern-area here', 0]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toBeNull();
    expect(findDeclaredExternItems({ bodies: inSentence, crateName: 'lib' })).toBeNull();
  });

  it('cannot read a file whose literal spells the length as well', () =>
  {
    const literalText = `${String.fromCodePoint(16)}lib::extern-fake`;
    const bodies = buildSpecBodiesFile('lib', [17, 0, 0, 0, literalText, 0, ...buildSpecItemParts('lib::extern-area')]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toBeNull();
  });

  it('finds a declaration whose length reads as a byte of a path', () =>
  {
    // 58 is the byte of a colon, so the length of this path reads as the end of a longer one.
    const longName = 'a'.repeat(58 - 'lib::extern-'.length);
    const bodies = buildSpecBodiesFile('lib', [...buildSpecItemParts(`lib::extern-${longName}`), 'lib::extern-b']);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual([
      { kind: 'extern-item', name: `lib::${longName}` },
    ]);
  });

  it('takes a function named adapter for its own where the end of its id reads as a link symbol', () =>
  {
    const id = [0xbb, 0x39, 0x4b, 0xe2, 0x3c, 0x76, 0x01, 0x4a];
    const bodies = buildSpecBodiesFile('driver', [...id, 22, 'driver::audio::adapter', 1]);

    expect(buildSpecItemParts('driver::audio::adapter').slice(0, 8)).toEqual(id);
    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'driver' })).toEqual([]);
  });

  // The byte before the inner path, of a colon or an underscore, spells the length of that path in each of them.
  it.each([
    { crateName: 'clock', path: 'platform::clock::monotonic::extern-read_nanoseconds_since_system_boot' },
    { crateName: 'lib', path: `hole_lib::extern-${'a'.repeat(83)}` },
  ])('passes over a declaration of another crate whose path holds one below $crateName', (testCase) =>
  {
    const bodies = buildSpecBodiesFile(testCase.crateName, [testCase.path.length, testCase.path, 1]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: testCase.crateName })).toEqual([]);
  });

  it('answers a name with bytes that are no UTF-8, instead of hiding it', () =>
  {
    const id = [0x84, 0x55, 0x80, 0xb8, 0x8b, 0x72, 0xb1, 0x89];
    const bodies = buildSpecBodiesFile('lib', [...id, 13, 'lib::extern-', 0xc3, 1]);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).toEqual([
      { kind: 'extern-item', name: `lib::${String.fromCodePoint(0xfffd)}` },
    ]);
  });

  it.each([
    { title: 'the name of the crate over and over', start: 'lib::', unit: 'lib::' },
    { title: 'one path without an end', start: 'lib::', unit: 'a' },
    {
      title: 'a foreign function over and over',
      start: '',
      unit: `${String.fromCodePoint(1)}s${String.fromCodePoint(15)}lib::f::adapter`,
    },
    // The byte of an a, 97, ends each path of that length inside a segment with the marker, so each is hashed.
    { title: 'overlapping paths that all ask for their id', start: 'other::', unit: 'lib::extern-aa' },
  ])('reads a file of several megabytes in time that grows with its length: $title', (testCase) =>
  {
    const head = buildSpecBodiesFile('lib', [0, testCase.start]);
    const body = new TextEncoder().encode(testCase.unit.repeat(Math.ceil(4_000_000 / testCase.unit.length)));
    const bodies = new Uint8Array(head.length + body.length);

    bodies.set(head);
    bodies.set(body, head.length);

    expect(findDeclaredExternItems({ bodies: bodies, crateName: 'lib' })).not.toBeNull();
    // A second pass per path would take hours, so the timeout is wide enough for a slow machine.
  }, 10_000);
});

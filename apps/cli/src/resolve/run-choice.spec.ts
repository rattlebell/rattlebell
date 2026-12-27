import { describe, expect, it } from 'vitest';

import type { RunCallRest } from './run-choice.ts';

import { programNameSchema, scriptNameSchema } from '@rattlebell/contract/names';

import { buildNameBesideProgramError, buildUnknownNameError, findScriptOptionError } from './run-choice.ts';

const plainCall: RunCallRest = {
  variant: { mode: 'development', target: 'x86_64-linux' },
  registryOptionWords: [],
  hasProgramArguments: false,
};

const fullCall: RunCallRest = {
  variant: { mode: 'release', target: 'aarch64-darwin' },
  registryOptionWords: ['--registry', 'https://registry.example.com'],
  hasProgramArguments: true,
};

const dev = scriptNameSchema.parse('dev');
const serve = programNameSchema.parse('serve');

describe('buildNameBesideProgramError', () =>
{
  it('shows both readings of the call', () =>
  {
    expect(buildNameBesideProgramError({ name: 'foo', programText: 'serve', call: plainCall })).toEqual({
      code: 'invalid-request',
      message: 'bell run takes either a name or --bin, and got both: the name "foo" and the program "serve".',
      fix:
        'Run `bell run --bin serve -- foo` to hand "foo" to the program, or `bell run foo` to start the script or the program of that name.',
    });
  });

  it('keeps the options in both readings, and says that the arguments stay', () =>
  {
    expect(buildNameBesideProgramError({ name: 'foo', programText: 'serve', call: fullCall }).fix).toBe(
      'Run `bell run --release --target aarch64-darwin --registry https://registry.example.com --bin serve -- foo` to hand "foo" to the program, or `bell run --release --target aarch64-darwin --registry https://registry.example.com foo` to start the script or the program of that name, each with the same arguments behind it.',
    );
  });
});

describe('findScriptOptionError', () =>
{
  it('lets a script start without an option of a build', () =>
  {
    expect(findScriptOptionError({ name: dev, options: { release: false, target: null }, call: plainCall })).toBeNull();
  });

  it.each([
    { options: { release: true, target: null }, text: 'no --release.' },
    { options: { release: false, target: 'x86_64-linux' }, text: 'no --target.' },
    { options: { release: true, target: 'aarch64-darwin' }, text: 'no --release and no --target.' },
  ])('says that a script takes $text', ({ options, text }) =>
  {
    const error = findScriptOptionError({ name: dev, options: options, call: plainCall });

    expect(error).toMatchObject({
      code: 'invalid-request',
      message: `dev is a script of rattlebell.json, and a script takes ${text}`,
    });
  });

  it.each([
    {
      title: 'without arguments',
      hasProgramArguments: false,
      fix:
        'Run `bell run dev` to run the script. Where the project has a program of that name too, `bell run --release --target aarch64-darwin --bin dev` runs the program.',
    },
    {
      title: 'with arguments, which stay',
      hasProgramArguments: true,
      fix:
        'Run `bell run dev` with the same arguments to run the script. Where the project has a program of that name too, `bell run --release --target aarch64-darwin --bin dev --` with the same arguments runs the program.',
    },
  ])('leaves the options out for the script and keeps them for the program of that name, $title', (testCase) =>
  {
    const error = findScriptOptionError({
      name: dev,
      options: { release: true, target: 'aarch64-darwin' },
      call: { ...fullCall, registryOptionWords: [], hasProgramArguments: testCase.hasProgramArguments },
    });

    expect(error?.fix).toBe(testCase.fix);
  });
});

describe('buildUnknownNameError', () =>
{
  it('lists every name there is and leads to the closest one, then to a published package', () =>
  {
    expect(buildUnknownNameError({
      wantedName: 'servr',
      call: { ...plainCall, variant: fullCall.variant },
      scriptNames: ['dev'],
      programNames: [serve],
      publishedCallText: 'bell x servr',
    })).toEqual({
      code: 'program-not-found',
      message: 'The project has no script and no program "servr". Its scripts are dev. Its programs are serve.',
      fix:
        'Run `bell run --release --target aarch64-darwin serve`, the closest name. For a published package, run `bell x servr`.',
    });
  });

  it('names a script without the options it does not take', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'devv',
        call: { ...plainCall, variant: fullCall.variant },
        scriptNames: ['dev'],
        programNames: [serve],
        publishedCallText: null,
      }).fix,
    ).toBe('Run `bell run dev`, the closest name.');
  });

  it('keeps the registry in the call of the closest name, and says that the arguments stay', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'relase',
        call: fullCall,
        scriptNames: ['release'],
        programNames: [serve],
        publishedCallText: null,
      }).fix,
    ).toBe(
      'Run `bell run --registry https://registry.example.com release`, the closest name, with the same arguments.',
    );
  });

  it('keeps the registry alone in the example where no name is close', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'migrate',
        call: fullCall,
        scriptNames: ['dev'],
        programNames: [serve],
        publishedCallText: null,
      }).fix,
    ).toBe('Name one of them, such as `bell run --registry https://registry.example.com dev`.');
  });

  it('names an example where no name is close', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'migrate',
        call: plainCall,
        scriptNames: [],
        programNames: [serve],
        publishedCallText: null,
      }),
    ).toMatchObject({
      message: 'The project has no script and no program "migrate". It has no scripts. Its programs are serve.',
      fix: 'Name one of them, such as `bell run serve`.',
    });
  });

  it('says where a script goes in a project that has nothing to run', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'dev',
        call: plainCall,
        scriptNames: [],
        programNames: [],
        publishedCallText: 'bell x dev',
      }).fix,
    ).toBe(
      'Add a script to `scripts` in rattlebell.json, which `bell run` then starts by its name. For a published package, run `bell x dev`.',
    );
  });
});

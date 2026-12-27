import { describe, expect, it } from 'vitest';

import type { RunCallRest } from './run-choice.ts';

import { programNameSchema, scriptNameSchema } from '@rattlebell/contract/names';

import { buildNameBesideProgramError, buildUnknownNameError, findScriptOptionError } from './run-choice.ts';

const plainCall: RunCallRest = {
  variant: { mode: 'development', target: 'x86_64-linux' },
  registryOptionWords: [],
  programArguments: [],
};

const fullCall: RunCallRest = {
  variant: { mode: 'release', target: 'aarch64-darwin' },
  registryOptionWords: ['--registry', 'https://registry.example.com'],
  programArguments: ['a b', '--port', '1'],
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

  it('keeps every other word of the call in both readings', () =>
  {
    const { fix } = buildNameBesideProgramError({ name: 'foo', programText: 'serve', call: fullCall });

    expect(fix).toContain(
      `\`bell run --release --target aarch64-darwin --registry https://registry.example.com --bin serve -- foo 'a b' --port 1\``,
    );
    expect(fix).toContain(
      `\`bell run --release --target aarch64-darwin --registry https://registry.example.com foo 'a b' --port 1\``,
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

  it('leaves the options out for the script, and keeps them for the program of that name', () =>
  {
    const error = findScriptOptionError({
      name: dev,
      options: { release: true, target: 'aarch64-darwin' },
      call: { ...fullCall, registryOptionWords: [] },
    });

    expect(error?.fix).toBe(
      `Run \`bell run dev 'a b' --port 1\` to run the script. Where the project has a program of that name too, \`bell run --release --target aarch64-darwin --bin dev -- 'a b' --port 1\` runs the program.`,
    );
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

  it('keeps the registry and the arguments in the call of the closest name', () =>
  {
    expect(
      buildUnknownNameError({
        wantedName: 'relase',
        call: { ...fullCall, programArguments: ['--dry-run'] },
        scriptNames: ['release'],
        programNames: [serve],
        publishedCallText: null,
      }).fix,
    ).toBe('Run `bell run --registry https://registry.example.com release --dry-run`, the closest name.');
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

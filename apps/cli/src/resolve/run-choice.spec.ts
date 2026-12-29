import { describe, expect, it } from 'vitest';

import type { RunCallRest } from './run-choice.ts';

import { packageNameSchema, programNameSchema, scriptNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  buildNameBesideProgramError,
  buildPackageWithoutNameError,
  buildUnknownNameError,
  findScriptOptionError,
} from './run-choice.ts';

const plainCall: RunCallRest = {
  variant: { mode: 'development', target: 'x86_64-linux', compilerFolderPath: null },
  registry: null,
  hasProgramArguments: false,
};

const fullCall: RunCallRest = {
  variant: { mode: 'release', target: 'aarch64-darwin', compilerFolderPath: null },
  registry: 'https://registry.example.com',
  hasProgramArguments: true,
};

const dev = scriptNameSchema.parse('dev');
const serve = programNameSchema.parse('serve');

describe('buildNameBesideProgramError', () =>
{
  it('shows both readings of the call', () =>
  {
    expect(
      buildNameBesideProgramError({ name: 'foo', programText: 'serve', packageText: null, call: plainCall }),
    ).toEqual({
      code: 'invalid-request',
      message: 'bell run takes either a name or --bin, and got both: the name "foo" and the program "serve".',
      fix:
        'Run `bell run --bin serve -- foo` to hand "foo" to the program, or `bell run foo` to start the script or the program of that name.',
    });
  });

  it('keeps the options in both readings, and says that the arguments stay', () =>
  {
    expect(
      buildNameBesideProgramError({ name: 'foo', programText: 'serve', packageText: null, call: fullCall }).fix,
    ).toBe(
      'Run `bell run --release --target aarch64-darwin --registry https://registry.example.com --bin serve -- foo` to hand "foo" to the program, or `bell run --release --target aarch64-darwin --registry https://registry.example.com foo` to start the script or the program of that name, each with the same arguments.',
    );
  });

  it('keeps --package in the reading that takes the name', () =>
  {
    expect(
      buildNameBesideProgramError({ name: 'foo', programText: 'serve', packageText: '@acme/http', call: plainCall })
        .fix,
    ).toBe(
      'Run `bell run --bin serve -- foo` to hand "foo" to the program, or `bell run --package @acme/http foo` to start the program of that name of the dependency.',
    );
  });
});

describe('buildPackageWithoutNameError', () =>
{
  it('shows the call with a name', () =>
  {
    expect(buildPackageWithoutNameError({ packageText: '@acme/http', programText: null, call: plainCall })).toEqual({
      code: 'invalid-request',
      message: '--package says which dependency a program comes from, and the call names no program of "@acme/http".',
      fix:
        'Name the program behind the options, such as `bell run --package @acme/http serve`. To run a program of the project itself, leave out `--package`.',
    });
  });

  it('takes the name of --bin, keeps the options, and says that the arguments stay', () =>
  {
    expect(
      buildPackageWithoutNameError({ packageText: '@acme/http', programText: 'migrate', call: fullCall }).fix,
    ).toContain(
      '`bell run --release --target aarch64-darwin --registry https://registry.example.com --package @acme/http migrate`, with the same arguments. To run',
    );
  });
});

describe('findScriptOptionError', () =>
{
  it('lets a script start without an option of a build', () =>
  {
    expect(
      findScriptOptionError({ name: dev, options: { release: false, target: null, compiler: null }, call: plainCall }),
    ).toBeNull();
  });

  it.each([
    { options: { release: true, target: null, compiler: null }, text: 'no --release.' },
    { options: { release: false, target: 'x86_64-linux', compiler: null }, text: 'no --target.' },
    { options: { release: false, target: null, compiler: '/rattle' }, text: 'no --compiler.' },
    { options: { release: true, target: 'aarch64-darwin', compiler: null }, text: 'no --release and no --target.' },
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
        'To run the script, run `bell run dev`. To run a program of that name, which the project may have too, run `bell run --release --target aarch64-darwin --bin dev`.',
    },
    {
      title: 'with arguments, which stay',
      hasProgramArguments: true,
      fix:
        'To run the script, run `bell run dev`, with the same arguments. To run a program of that name, which the project may have too, run `bell run --release --target aarch64-darwin --bin dev --`, with the same arguments.',
    },
  ])('leaves the options out for the script and keeps them for the program of that name, $title', (testCase) =>
  {
    const error = findScriptOptionError({
      name: dev,
      options: { release: true, target: 'aarch64-darwin', compiler: null },
      call: { ...fullCall, registry: null, hasProgramArguments: testCase.hasProgramArguments },
    });

    expect(error?.fix).toBe(testCase.fix);
  });
});

describe('buildUnknownNameError', () =>
{
  it('names the programs of the dependencies with their package, and what is broken in them', () =>
  {
    expect(buildUnknownNameError({
      wantedName: 'migrat',
      call: fullCall,
      scriptNames: ['dev'],
      programNames: [serve],
      dependencies: [
        {
          name: packageNameSchema.parse('acme__files'),
          version: versionSchema.parse('2.0.0'),
          programs: {
            found: [serve, programNameSchema.parse('migrate')].map((name) =>
            {
              return { name: name, folderPath: `bins/${name}`, rootFilePath: 'src/main.rt' };
            }),
            faults: [],
          },
        },
        {
          name: packageNameSchema.parse('acme__http'),
          version: versionSchema.parse('1.2.0'),
          programs: { found: [], faults: ['bins/a is a link', 'bins/b is a link'] },
        },
      ],
      publishedCallText: null,
    })).toEqual({
      code: 'program-not-found',
      message:
        'The project has no script and no program "migrat". Its scripts are dev. Its programs are serve. The programs of its dependencies are serve of @acme/files, migrate of @acme/files. In @acme/http 1.2.0, bins/a is a link; bins/b is a link.',
      fix:
        'Run `bell run --release --target aarch64-darwin --registry https://registry.example.com --package @acme/files migrate`, the closest name, with the same arguments.',
    });
  });

  it('lists every name there is and leads to the closest one, then to a published package', () =>
  {
    expect(buildUnknownNameError({
      wantedName: 'servr',
      call: { ...plainCall, variant: fullCall.variant },
      scriptNames: ['dev'],
      programNames: [serve],
      dependencies: [],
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
        dependencies: [],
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
        dependencies: [],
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
        dependencies: [],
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
        dependencies: [],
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
        dependencies: [],
        publishedCallText: 'bell x dev',
      }).fix,
    ).toBe(
      'Add a script to `scripts` in rattlebell.json, which `bell run` then starts by its name. For a published package, run `bell x dev`.',
    );
  });
});

import type { CommandContext } from '../command.ts';
import type { SpecProofSystem } from './proof-system.ts';
import type { SpecProgramFile, SpecPublishedPackage } from './published-programs.ts';

import { answerBytes } from '@rattlebell/child-process/spec-registry.fixtures';
import { buildCompilerArchivePath, buildTarballPath } from '@rattlebell/contract/registry-layout';

import { createPackageStore } from '../lib/store.ts';
import { SPEC_MAC_HOST } from './command-context.ts';
import { specListedMacBuild, specLockedMacBuild, specMacBuildBytes } from './compiler-release.ts';
import { buildSpecCrateManifest } from './project-crates.ts';
import { buildSpecPrograms, createSpecProofSystem } from './proof-system.ts';
import { setUpSpecPublishedPackage } from './published-programs.ts';
import { buildSpecTarball } from './tarballs.ts';
import { createTemporaryCompilerStore } from './temporary-compiler-store.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

export type SpecMacPackage = {
  published: SpecPublishedPackage;
  // On a Mac with Apple silicon and a compiler for it.
  context: CommandContext;
  proofSystem: SpecProofSystem;
};

// @acme/http 1.2.0, whose program http a Mac builds from its source as the text.
export const setUpSpecMacPackage = async (params: {
  // For x86-64 Linux.
  file: SpecProgramFile;
  builtText: string;
}): Promise<SpecMacPackage> =>
{
  const tarball = buildSpecTarball({
    manifest: buildSpecCrateManifest({ name: 'acme__http', version: '1.2.0', root: 'src/main.rt' }),
    files: { 'src/main.rt': 'fn main() {}\n' },
  });
  const toolchainPath = buildCompilerArchivePath({
    compiler: specLockedMacBuild.compiler,
    kind: 'build',
    integrity: specLockedMacBuild.buildIntegrity,
  });
  const published = await setUpSpecPublishedPackage({
    files: [params.file],
    host: SPEC_MAC_HOST,
    toolchains: [specListedMacBuild],
    tarballIntegrity: tarball.version.integrity,
    answers: {
      [buildTarballPath(tarball.version.name, tarball.version.version)]: answerBytes(tarball.bytes),
      [toolchainPath]: answerBytes(specMacBuildBytes),
    },
  });
  const proofSystem = createSpecProofSystem({
    buildProject: (run) => buildSpecPrograms(run, { http: params.builtText }),
  });
  const context = {
    ...published.context,
    store: createPackageStore(await createTemporaryFolder()),
    compilers: await createTemporaryCompilerStore(),
    buildProofSystem: proofSystem.buildProofSystem,
  };

  return { published: published, context: context, proofSystem: proofSystem };
};

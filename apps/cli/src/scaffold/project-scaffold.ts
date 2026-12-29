import type { PackageName } from '@rattlebell/contract/names';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

import { buildAgentsGuideText } from './agents-guide.ts';
import { buildReadmeText } from './readme.ts';
import { buildRootFile } from './root-file.ts';
import { WORKFLOW_TEXT } from './workflow.ts';

export type ScaffoldFile = {
  // Relative to the folder of the project, with forward slashes.
  path: string;
  content: string;
};

export type ProjectScaffold = {
  rootFilePath: string;
  // The root file last: a run that ended before it finds no sources in the folder, so the next one writes the rest.
  files: ScaffoldFile[];
};

export const GITIGNORE_PATH = '.gitignore';

// The folder of bell in a project, and the tarballs of bell pack.
const GITIGNORE_TEXT = `.rattlebell/
/*.tgz
`;

const GITATTRIBUTES_TEXT =
  `# Git for Windows would else check texts out with CRLF, which the prover refuses in an AnTT file.
* text=auto eol=lf
`;

// What a new project holds beside its manifest and its lockfile.
export const buildProjectScaffold = (params: {
  name: PackageName;
  kind: ProofCrate['kind'];
}): ProjectScaffold =>
{
  const rootFile = buildRootFile(params.kind);
  const readmeText = buildReadmeText({ name: params.name, kind: params.kind, rootFilePath: rootFile.path });

  return {
    rootFilePath: rootFile.path,
    files: [
      { path: GITIGNORE_PATH, content: GITIGNORE_TEXT },
      { path: '.gitattributes', content: GITATTRIBUTES_TEXT },
      { path: 'README.md', content: readmeText },
      { path: 'AGENTS.md', content: buildAgentsGuideText(params.kind) },
      { path: '.github/workflows/package.yml', content: WORKFLOW_TEXT },
      { path: PROOFS_ROOT_PATH, content: DEFAULT_TACTIC_PROOFS_TEXT },
      rootFile,
    ],
  };
};

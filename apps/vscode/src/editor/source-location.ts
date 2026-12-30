import type { SourcePlace } from '@rattlebell/contract/checks';
import type { WorkspaceFolder } from 'vscode';

import { Location, Position, Uri, workspace } from 'vscode';

import { createCharacterReader } from '../core/source-position.ts';

export type ReadSourceLocation = (place: SourcePlace) => Promise<Location>;

// Read the saved file, including for a finding in a file the editor has never opened.
export const createSourceLocationReader = (folder: WorkspaceFolder): ReadSourceLocation =>
{
  const uriOf = (path: string) => Uri.joinPath(folder.uri, path);
  const readCharacter = createCharacterReader(async (path) =>
  {
    return new TextDecoder().decode(await workspace.fs.readFile(uriOf(path)));
  });

  return async (place) =>
  {
    const character = await readCharacter(place);

    return new Location(uriOf(place.path), new Position(place.line - 1, character));
  };
};

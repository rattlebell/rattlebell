import type { Disposable, Memento } from 'vscode';

import { commands, extensions, window, workspace } from 'vscode';

import { isManifestDocument } from './manifest-document.ts';

const RATTLE_EXTENSION_ID = 'RattleFoundation.rattle';
const RECOMMENDED_STATE_KEY = 'rattleRecommended';
const SHOW_EXTENSION_TEXT = 'Show the extension';

// Offers the extension of the language once per installation, at the first open rattlebell.json.
export const startRattleRecommendation = (globalState: Memento): Disposable =>
{
  const recommendRattle = async (): Promise<void> =>
  {
    if (
      globalState.get<boolean>(RECOMMENDED_STATE_KEY) === true
      || extensions.getExtension(RATTLE_EXTENSION_ID) !== undefined
      || !workspace.textDocuments.some(isManifestDocument)
    )
    {
      return;
    }

    // Before the message, which can stay open for as long as the window.
    await globalState.update(RECOMMENDED_STATE_KEY, true);

    const choice = await window.showInformationMessage(
      `For the sources of the language Rattle, there is the extension ${RATTLE_EXTENSION_ID}.`,
      SHOW_EXTENSION_TEXT,
    );

    if (choice === SHOW_EXTENSION_TEXT)
    {
      await commands.executeCommand('workbench.extensions.search', RATTLE_EXTENSION_ID);
    }
  };

  void recommendRattle();

  return workspace.onDidOpenTextDocument(() =>
  {
    void recommendRattle();
  });
};

import type { CancellationToken, CompletionItemProvider, Position, TextDocument } from 'vscode';

import { setTimeout } from 'node:timers/promises';

import { CompletionItem, CompletionItemKind, CompletionList, Range, SnippetString } from 'vscode';

import type { ManifestCursorName, ManifestCursorRange } from '../core/manifest-text.ts';
import type { RegistryLookups } from '../registry/package-lookup.ts';

import { listNameChoices, listRangeChoices } from '../core/completion-choices.ts';
import { planNameSearch, planRangeCompletion } from '../core/lookup-plan.ts';
import { findManifestCursor } from '../core/manifest-text.ts';
import { readManifestDocument, toEditorRange } from './manifest-reading.ts';

const NAME_SEARCH_DELAY_MS = 150;

// VS Code sorts by text, so each place takes the same number of digits.
const toSortText = (index: number): string =>
{
  return String(index).padStart(6, '0');
};

const completeName = async (params: {
  lookups: RegistryLookups;
  document: TextDocument;
  position: Position;
  token: CancellationToken;
  cursor: ManifestCursorName;
}): Promise<CompletionItem[]> =>
{
  const searchText = planNameSearch(params.cursor);

  if (searchText === null)
  {
    return [];
  }

  await setTimeout(NAME_SEARCH_DELAY_MS);

  if (params.token.isCancellationRequested)
  {
    return [];
  }

  const { entries } = readManifestDocument(params.document);
  const listings = await params.lookups.searchNames(searchText);

  if (listings === null)
  {
    return [];
  }

  const range = toEditorRange(params.document, params.cursor.span);
  // The registry matches more than the start of a name, such as a keyword, and VS Code drops what its filter does not
  // find in the typed text.
  const filterText = params.document.getText(new Range(range.start, params.position));

  return listNameChoices({ listings: listings, entries: entries, cursor: params.cursor }).map((choice, index) =>
  {
    const item = new CompletionItem(choice.name, CompletionItemKind.Module);
    const key = JSON.stringify(choice.name);

    item.detail = choice.displayName;
    item.documentation = choice.description;
    item.range = range;
    item.filterText = filterText;
    item.sortText = toSortText(index);

    if (params.cursor.hasValue)
    {
      item.insertText = key;
    }
    else
    {
      item.insertText = new SnippetString().appendText(`${key}: "`).appendTabstop(0).appendText('"');
      item.command = { title: 'Complete the range', command: 'editor.action.triggerSuggest' };
    }

    return item;
  });
};

const completeRange = async (params: {
  lookups: RegistryLookups;
  document: TextDocument;
  cursor: ManifestCursorRange;
}): Promise<CompletionItem[]> =>
{
  const range = toEditorRange(params.document, params.cursor.span);
  const lookup = planRangeCompletion(readManifestDocument(params.document), params.cursor);

  if (lookup === null)
  {
    return [];
  }

  const answer = await params.lookups.lookUpEntry(lookup);

  if (answer.kind !== 'answered')
  {
    return [];
  }

  const choices = listRangeChoices({ cursor: params.cursor, lookup: lookup, answer: answer, now: new Date() });

  return choices.map((choice, index) =>
  {
    const item = new CompletionItem(choice.rangeText, CompletionItemKind.Value);
    const value = JSON.stringify(choice.rangeText);

    item.range = range;
    item.insertText = value;
    item.filterText = value;
    item.sortText = toSortText(index);

    if (choice.refusalText !== null)
    {
      item.detail = choice.refusalText;
    }

    return item;
  });
};

export const createCompletionProvider = (lookups: RegistryLookups): CompletionItemProvider =>
{
  return {
    provideCompletionItems: async (document, position, token) =>
    {
      const cursor = findManifestCursor(document.getText(), document.offsetAt(position));

      if (cursor === null)
      {
        return null;
      }

      switch (cursor.kind)
      {
        case 'name':
        {
          const items = await completeName({
            lookups: lookups,
            document: document,
            position: position,
            token: token,
            cursor: cursor,
          });

          // Incomplete also without an item, so VS Code asks again as the text grows.
          return new CompletionList(items, true);
        }
        case 'range':
          return new CompletionList(
            await completeRange({ lookups: lookups, document: document, cursor: cursor }),
            false,
          );
      }
    },
  };
};

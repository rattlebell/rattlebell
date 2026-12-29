import type { HoverProvider } from 'vscode';

import { Hover, MarkdownString, Range } from 'vscode';

import type { RegistryLookups } from '../registry/package-lookup.ts';

import { formatEntryHover } from '../core/hover-text.ts';
import { judgeEntries } from '../registry/judge-entries.ts';
import { listEntriesAt, readManifestDocument } from './manifest-reading.ts';

export const createHoverProvider = (lookups: RegistryLookups, registryOrigin: string | null): HoverProvider =>
{
  return {
    provideHover: async (document, position, token) =>
    {
      const reading = readManifestDocument(document);
      const judged = await judgeEntries({
        lookups: lookups,
        reading: reading,
        // A key and its value never touch, so one entry at most stands here.
        entries: listEntriesAt({
          document: document,
          reading: reading,
          range: new Range(position, position),
        }).slice(0, 1),
        isCanceled: () => token.isCancellationRequested,
      });
      const hovered = judged?.[0];

      if (hovered === undefined)
      {
        return null;
      }

      const markdown = new MarkdownString(formatEntryHover({
        name: hovered.entry.name,
        judgment: hovered.judgment,
        registryOrigin: registryOrigin,
      }));

      markdown.isTrusted = false;
      markdown.supportHtml = false;
      markdown.supportThemeIcons = false;

      return new Hover(markdown);
    },
  };
};

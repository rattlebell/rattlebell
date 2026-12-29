import type { DocsPage } from '../../resolve/docs/page.ts';
import type { Block } from '../blocks.ts';

export const listDocsBlocks = (page: DocsPage): Block[] =>
{
  throw new Error(`Nothing draws ${page.title} yet.`);
};

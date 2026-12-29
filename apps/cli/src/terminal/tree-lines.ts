import type { TreeNode } from '../output/blocks.ts';

type Level = {
  nodes: TreeNode[];
  next: number;
  prefix: string | null;
};

// Visit parents before their children, in display order. Each node gives its children the prefix to put before
// their text. A root gets null, so the first branch can have the empty prefix. Keep one level per open branch.
export const visitTree = (
  roots: TreeNode[],
  visit: (node: TreeNode, prefix: string | null, isLast: boolean) => string,
): void =>
{
  const levels: Level[] = [{ nodes: roots, next: 0, prefix: null }];

  for (let level = levels.at(-1); level !== undefined; level = levels.at(-1))
  {
    const node = level.nodes[level.next];

    if (node === undefined)
    {
      levels.pop();
      continue;
    }

    level.next += 1;
    const prefix = visit(node, level.prefix, level.next === level.nodes.length);

    if (node.children.length > 0)
    {
      levels.push({ nodes: node.children, next: 0, prefix: prefix });
    }
  }
};

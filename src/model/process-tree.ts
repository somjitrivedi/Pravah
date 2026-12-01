export type Operator = 'seq' | 'xor' | 'and' | 'loop';

export interface ActivityNode {
  type: 'activity';
  label: string;
}

export interface TauNode {
  type: 'tau';
}

export interface OperatorNode {
  type: Operator;
  children: ProcessTree[];
  weights?: number[];
  repeat?: number;
}

export type ProcessTree = ActivityNode | TauNode | OperatorNode;

export const act = (label: string): ActivityNode => ({ type: 'activity', label });
export const tau = (): TauNode => ({ type: 'tau' });
export const seq = (...children: ProcessTree[]): OperatorNode => ({ type: 'seq', children });
export const and = (...children: ProcessTree[]): OperatorNode => ({ type: 'and', children });

export function xor(...children: Array<ProcessTree | [ProcessTree, number]>): OperatorNode {
  const plain = children.map((c) => (Array.isArray(c) ? c[0] : c));
  const weights = children.map((c) => (Array.isArray(c) ? c[1] : 1));
  return weights.every((w) => w === 1) ? { type: 'xor', children: plain } : { type: 'xor', children: plain, weights };
}

export function loop(body: ProcessTree, redo: ProcessTree, repeat?: number): OperatorNode {
  return repeat === undefined ? { type: 'loop', children: [body, redo] } : { type: 'loop', children: [body, redo], repeat };
}

const SYMBOL: Record<Operator, string> = { seq: '->', xor: 'X', and: '+', loop: '*' };

export function formatTree(tree: ProcessTree): string {
  switch (tree.type) {
    case 'activity':
      return `'${tree.label}'`;
    case 'tau':
      return 'tau';
    default:
      return `${SYMBOL[tree.type]}( ${tree.children.map(formatTree).join(', ')} )`;
  }
}

export function treeActivities(tree: ProcessTree, out: Set<string> = new Set()): Set<string> {
  if (tree.type === 'activity') out.add(tree.label);
  else if (tree.type !== 'tau') for (const c of tree.children) treeActivities(c, out);
  return out;
}

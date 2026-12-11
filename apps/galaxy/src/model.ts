import { Color } from 'three';
import type { GraphLink, GraphNode, VaultGraph } from '@neural/vault-graph';

/** Cluster hues, biggest cluster first. Warm and cool alternate so neighbours read apart. */
const PALETTE = [
  '#ffab3d', '#5fdcff', '#ffe45c', '#b48cff', '#6dffa8', '#ff7d6b', '#6f9dff', '#ff8fd6',
  '#3ff2cf', '#ffc98a', '#c9f55a', '#8f86ff', '#ff9a52', '#7fe9ff', '#f5a3ff', '#a8ffd0',
  '#ffd166', '#9db4ff',
];

export interface MNode {
  i: number;
  data: GraphNode;
  /** Sprite diameter in world units. */
  size: number;
  /** 0..1 position in the vault's history. */
  birth: number;
  color: Color;
  /** The note this node belongs to (itself for notes), or -1. */
  note: number;
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

export interface MLink {
  source: number;
  target: number;
  kind: GraphLink['kind'];
  weight: number;
}

export interface MCluster {
  id: number;
  name: string;
  notes: number;
  color: Color;
  css: string;
  members: number[];
}

export interface Model {
  graph: VaultGraph;
  nodes: MNode[];
  links: MLink[];
  clusters: MCluster[];
  byId: Map<string, number>;
  /** Neighbour node indices, per node. */
  adj: number[][];
  /** Dates in birth order, for the timeline read-out. */
  timeline: string[];
}

export function buildModel(graph: VaultGraph): Model {
  const byId = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const links: MLink[] = [];
  const adj: number[][] = graph.nodes.map(() => []);
  const strong = new Array<number>(graph.nodes.length).fill(0);
  for (const l of graph.links) {
    const source = byId.get(l.source);
    const target = byId.get(l.target);
    if (source === undefined || target === undefined) continue;
    links.push({ source, target, kind: l.kind, weight: l.weight });
    adj[source]!.push(target);
    adj[target]!.push(source);
    if (l.kind !== 'section') {
      strong[source]! += 1;
      strong[target]! += 1;
    }
  }

  const clusters: MCluster[] = graph.clusters.map((c) => {
    const css = PALETTE[c.id % PALETTE.length]!;
    return { id: c.id, name: c.name, notes: c.notes, color: new Color(css), css, members: [] };
  });

  // Birth order: by date, keeping a note's sections right behind it.
  const order = graph.nodes.map((_, i) => i).sort((a, b) => {
    const da = graph.nodes[a]!.date;
    const db = graph.nodes[b]!.date;
    return da < db ? -1 : da > db ? 1 : a - b;
  });
  const birth = new Array<number>(graph.nodes.length).fill(0);
  const timeline: string[] = [];
  order.forEach((i, rank) => {
    birth[i] = rank / Math.max(1, order.length - 1);
    timeline.push(graph.nodes[i]!.date);
  });

  const white = new Color('#ffffff');
  const nodes: MNode[] = graph.nodes.map((data, i) => {
    const cluster = clusters[data.cluster]!;
    cluster.members.push(i);
    const color = cluster.color.clone();
    let size: number;
    switch (data.kind) {
      case 'note':
        size = Math.min(54, 17 + 5.5 * Math.sqrt(strong[i]!) + 3 * Math.log10(data.words + 10));
        break;
      case 'section':
        size = (data.level === 3 ? 5.5 : 7.5) + Math.min(3, Math.log10(data.words + 1));
        color.multiplyScalar(0.62);
        break;
      case 'person':
        size = 14 + 3 * Math.sqrt(strong[i]!);
        color.lerp(white, 0.55);
        break;
      case 'tag':
        size = 10 + 2 * Math.sqrt(strong[i]!);
        color.lerp(white, 0.3);
        break;
      default:
        size = 9;
        color.lerp(new Color('#8090b0'), 0.7);
    }
    return { i, data, size, birth: birth[i]!, color, note: -1, x: 0, y: 0, z: 0 };
  });

  for (const node of nodes) {
    if (node.data.kind === 'note') node.note = node.i;
    else if (node.data.kind === 'section' && node.data.path) {
      node.note = byId.get(`n:${node.data.path.replace(/\.md$/i, '')}`) ?? -1;
    }
  }

  return { graph, nodes, links, clusters, byId, adj, timeline };
}

export const kindName: Record<GraphNode['kind'], string> = {
  note: 'Note',
  section: 'Section',
  person: 'Person',
  tag: 'Tag',
  ghost: 'Unwritten',
};

import { forceLink, forceManyBody, forceSimulation, type Simulation } from 'd3-force-3d';
import type { MLink, MNode, Model } from './model.ts';

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

interface SimLink {
  source: number | MNode;
  target: number | MNode;
  link: MLink;
}

/** Deterministic pseudo-random in [0, 1), so the galaxy has the same shape on every load. */
function rand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export interface Layout {
  sim: Simulation<MNode>;
  centers: { x: number; y: number; z: number }[];
}

/**
 * Clusters sit on a golden-angle spiral in a thick disc, biggest in the middle.
 * Nodes start packed near the core and the simulation blows them out into place.
 */
export function createLayout(model: Model, seed?: Map<string, [number, number, number]>): Layout {
  const centers = model.clusters.map((_, i) => {
    const r = 330 * Math.sqrt(i);
    const a = i * GOLDEN + 0.6;
    return { x: Math.cos(a) * r, y: (rand(i + 3) - 0.5) * 520 * Math.min(1, i / 2), z: Math.sin(a) * r };
  });

  for (const node of model.nodes) {
    const known = seed?.get(node.data.id);
    if (known) {
      [node.x, node.y, node.z] = known;
    } else {
      const c = centers[node.data.cluster]!;
      const j = 60;
      node.x = c.x * 0.12 + (rand(node.i * 3 + 1) - 0.5) * j;
      node.y = c.y * 0.12 + (rand(node.i * 3 + 2) - 0.5) * j;
      node.z = c.z * 0.12 + (rand(node.i * 3 + 3) - 0.5) * j;
    }
    node.vx = node.vy = node.vz = 0;
  }

  const simLinks: SimLink[] = model.links.map((link) => ({ source: link.source, target: link.target, link }));
  const distance: Record<MLink['kind'], number> = { section: 20, link: 95, mention: 150, person: 80, tag: 70 };
  const strength: Record<MLink['kind'], number> = { section: 0.95, link: 0.2, mention: 0.05, person: 0.12, tag: 0.1 };
  // Links across topics pull gently, so topics stay distinct constellations joined by long filaments.
  const pull = (link: MLink) =>
    strength[link.kind] *
    (model.nodes[link.source]!.data.cluster === model.nodes[link.target]!.data.cluster ? 1 : 0.14);

  const cluster = (alpha: number) => {
    for (const node of model.nodes) {
      const c = centers[node.data.cluster]!;
      const k = (node.data.kind === 'section' ? 0.02 : 0.16) * alpha;
      node.vx! += (c.x - node.x) * k;
      node.vy! += (c.y - node.y) * k;
      node.vz! += (c.z - node.z) * k;
    }
  };

  const sim = forceSimulation(model.nodes, 3)
    .force(
      'link',
      forceLink<MNode, SimLink>(simLinks)
        .distance((l) => distance[l.link.kind] + (l.link.kind === 'section' ? (l.source as MNode).size * 0.55 : 0))
        .strength((l) => pull(l.link)),
    )
    .force(
      'charge',
      forceManyBody<MNode>()
        .strength((n) => (n.data.kind === 'note' ? -260 : n.data.kind === 'section' ? -22 : -90))
        .theta(0.9)
        .distanceMax(700),
    )
    .force('cluster', cluster)
    .velocityDecay(0.42)
    .alphaDecay(0.012)
    .alphaMin(0.004)
    .stop();

  if (seed) sim.alpha(0.25);
  return { sim, centers };
}

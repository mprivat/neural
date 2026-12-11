declare module 'd3-force-3d' {
  export interface SimNode {
    index?: number;
    x: number;
    y: number;
    z: number;
    vx?: number;
    vy?: number;
    vz?: number;
  }
  export interface Force<N> {
    (alpha: number): void;
    initialize?(nodes: N[], ...rest: unknown[]): void;
  }
  export interface Simulation<N> {
    force(name: string, force: Force<N> | null): this;
    alpha(): number;
    alpha(value: number): this;
    alphaMin(value: number): this;
    alphaDecay(value: number): this;
    alphaTarget(value: number): this;
    velocityDecay(value: number): this;
    stop(): this;
    tick(iterations?: number): this;
  }
  export interface LinkForce<N, L> extends Force<N> {
    distance(value: number | ((link: L) => number)): this;
    strength(value: number | ((link: L) => number)): this;
  }
  export interface ManyBodyForce<N> extends Force<N> {
    strength(value: number | ((node: N) => number)): this;
    theta(value: number): this;
    distanceMax(value: number): this;
  }
  export function forceSimulation<N extends SimNode>(nodes: N[], dimensions?: 1 | 2 | 3): Simulation<N>;
  export function forceLink<N extends SimNode, L extends { source: number | N; target: number | N }>(
    links: L[],
  ): LinkForce<N, L>;
  export function forceManyBody<N extends SimNode>(): ManyBodyForce<N>;
}

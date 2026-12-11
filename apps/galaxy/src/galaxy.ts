import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { createLayout, type Layout } from './layout.ts';
import type { Model } from './model.ts';
import {
  edgeFragment,
  edgeVertex,
  nodeFragment,
  nodeVertex,
  pulseFragment,
  pulseVertex,
  skyFragment,
  skyVertex,
  starFragment,
  starVertex,
} from './shaders.ts';

export interface ScreenPoint {
  x: number;
  y: number;
  /** Sprite radius in CSS pixels. */
  r: number;
  visible: boolean;
}

export interface GalaxyEvents {
  hover(node: number, x: number, y: number): void;
  pick(node: number): void;
  frame(): void;
  timeline(now: number, playing: boolean): void;
}

interface Tween {
  /** Keep aiming at the home pose while the galaxy is still taking shape. */
  home?: boolean;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

const FOV = 50;
const NEVER = 1e9;
const DIM = 0.06;
const EDGE_ALPHA = { link: 0.26, section: 0.1, mention: 0.07, person: 0.2, tag: 0.12 } as const;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function rand(seed: number): number {
  const x = Math.sin(seed * 91.7 + 47.3) * 24634.6345;
  return x - Math.floor(x);
}

function additive(vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
}

export class Galaxy {
  readonly model: Model;
  private container: HTMLElement;
  private events: GalaxyEvents;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 1, 40000);
  private controls: OrbitControls;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private layout: Layout;
  private timer = new THREE.Timer();
  private raf = 0;
  private resizer: ResizeObserver;
  private disposed = false;

  private uTime = { value: 0 };
  private uNow = { value: 2 };
  private uScale = { value: 1 };
  private uDpr = { value: 1 };

  private nodeGeo = new THREE.BufferGeometry();
  private edgeGeo = new THREE.BufferGeometry();
  private pulseGeo = new THREE.BufferGeometry();
  private pulseLink: Int32Array;
  private pulseFlip: Uint8Array;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private haze: THREE.Sprite[] = [];
  private hazeTexture: THREE.Texture;

  private level: Float32Array;
  private levelTarget: Float32Array;
  private edgeLevel: Float32Array;
  private edgeLevelTarget: Float32Array;
  readonly clusterInfo: { center: THREE.Vector3; radius: number }[];

  private selected = -1;
  private hovered = -1;
  private highlight: Set<number> | null = null;
  private focus = new Set<number>();
  private tween: Tween | null = null;
  private growth: { start: number; duration: number } | null = null;
  private viewShift = 0;
  private viewShiftTarget = 0;
  private width = 1;
  private height = 1;
  private lastInteraction = -10;
  private pointerDown: { x: number; y: number } | null = null;
  private pointer = { x: -1, y: -1, dirty: false };
  private v = new THREE.Vector3();
  /** Radius of the settled galaxy, tracked as the layout moves. */
  private extent: number;

  constructor(
    container: HTMLElement,
    model: Model,
    events: GalaxyEvents,
    seed?: Map<string, [number, number, number]>,
  ) {
    this.container = container;
    this.model = model;
    this.events = events;
    const n = model.nodes.length;
    const m = model.links.length;

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.setClearColor(0x000000, 1);
    container.appendChild(this.renderer.domElement);

    this.layout = createLayout(model, seed);
    this.extent = 330 * Math.sqrt(Math.max(1, model.clusters.length - 1)) + 200;
    this.clusterInfo = model.clusters.map(() => ({ center: new THREE.Vector3(), radius: 100 }));

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.9;
    this.controls.minDistance = 40;
    this.controls.maxDistance = this.extent * 6;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.22;
    this.controls.addEventListener('start', () => {
      this.tween = null;
      this.lastInteraction = Infinity;
    });
    this.controls.addEventListener('end', () => {
      this.lastInteraction = this.uTime.value;
    });

    this.level = new Float32Array(n).fill(1);
    this.levelTarget = new Float32Array(n).fill(1);
    this.edgeLevel = new Float32Array(m).fill(1);
    this.edgeLevelTarget = new Float32Array(m).fill(1);

    // Backdrop.
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(100, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: skyVertex,
        fragmentShader: skyFragment,
        uniforms: { uTime: this.uTime },
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.stars = this.buildStars();
    this.scene.add(this.stars);

    this.hazeTexture = this.buildHazeTexture();
    for (const cluster of model.clusters) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.hazeTexture,
          color: cluster.color,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
          transparent: true,
          opacity: 0,
        }),
      );
      sprite.renderOrder = -5;
      this.haze.push(sprite);
      this.scene.add(sprite);
    }

    // Edges.
    const edgeColor = new Float32Array(m * 6);
    const edgeAlpha = new Float32Array(m * 2);
    const edgeBirth = new Float32Array(m * 2);
    model.links.forEach((link, e) => {
      const a = model.nodes[link.source]!;
      const b = model.nodes[link.target]!;
      a.color.toArray(edgeColor, e * 6);
      b.color.toArray(edgeColor, e * 6 + 3);
      // Hubs that link to everything would otherwise wash the scene out with their fans.
      const busiest = Math.max(model.adj[link.source]!.length, model.adj[link.target]!.length);
      const fan = link.kind === 'section' ? 1 : Math.min(1, Math.sqrt(10 / busiest));
      const alpha = EDGE_ALPHA[link.kind] * (0.7 + 0.3 * Math.min(link.weight, 3)) * fan;
      edgeAlpha[e * 2] = edgeAlpha[e * 2 + 1] = alpha;
      edgeBirth[e * 2] = edgeBirth[e * 2 + 1] = Math.max(a.birth, b.birth);
    });
    this.edgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m * 6), 3));
    this.edgeGeo.setAttribute('aColor', new THREE.BufferAttribute(edgeColor, 3));
    this.edgeGeo.setAttribute('aAlpha', new THREE.BufferAttribute(edgeAlpha, 1));
    this.edgeGeo.setAttribute('aBirth', new THREE.BufferAttribute(edgeBirth, 1));
    this.edgeGeo.setAttribute('aLevel', new THREE.BufferAttribute(new Float32Array(m * 2).fill(1), 1));
    this.edgeGeo.setAttribute('aFire', new THREE.BufferAttribute(new Float32Array(m * 2).fill(NEVER), 1));
    const edges = new THREE.LineSegments(
      this.edgeGeo,
      additive(edgeVertex, edgeFragment, { uTime: this.uTime, uNow: this.uNow }),
    );
    edges.frustumCulled = false;
    this.scene.add(edges);

    // Pulses: signals travelling along the links.
    const pulseLinks: number[] = [];
    model.links.forEach((link, e) => {
      if (link.kind !== 'section') {
        pulseLinks.push(e);
        if (link.kind === 'link' && rand(e) > 0.5) pulseLinks.push(e);
      } else if (rand(e * 7 + 1) > 0.72) {
        pulseLinks.push(e);
      }
    });
    const pc = pulseLinks.length;
    this.pulseLink = Int32Array.from(pulseLinks);
    this.pulseFlip = new Uint8Array(pc);
    const pulseColor = new Float32Array(pc * 3);
    const pulseSpeed = new Float32Array(pc);
    const pulseOffset = new Float32Array(pc);
    const pulseBirth = new Float32Array(pc);
    pulseLinks.forEach((e, p) => {
      const link = model.links[e]!;
      this.pulseFlip[p] = rand(p * 3 + 5) > 0.5 ? 1 : 0;
      const from = model.nodes[this.pulseFlip[p] ? link.target : link.source]!;
      from.color.toArray(pulseColor, p * 3);
      pulseSpeed[p] = (link.kind === 'section' ? 0.35 : 0.12) + rand(p + 11) * 0.16;
      pulseOffset[p] = rand(p * 13 + 2);
      pulseBirth[p] = edgeBirth[e * 2]!;
    });
    this.pulseGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pc * 3), 3));
    this.pulseGeo.setAttribute('aEnd', new THREE.BufferAttribute(new Float32Array(pc * 3), 3));
    this.pulseGeo.setAttribute('aColor', new THREE.BufferAttribute(pulseColor, 3));
    this.pulseGeo.setAttribute('aSpeed', new THREE.BufferAttribute(pulseSpeed, 1));
    this.pulseGeo.setAttribute('aOffset', new THREE.BufferAttribute(pulseOffset, 1));
    this.pulseGeo.setAttribute('aBirth', new THREE.BufferAttribute(pulseBirth, 1));
    this.pulseGeo.setAttribute('aLevel', new THREE.BufferAttribute(new Float32Array(pc).fill(1), 1));
    const pulses = new THREE.Points(
      this.pulseGeo,
      additive(pulseVertex, pulseFragment, { uTime: this.uTime, uNow: this.uNow, uScale: this.uScale }),
    );
    pulses.frustumCulled = false;
    this.scene.add(pulses);

    // Nodes.
    const color = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const phase = new Float32Array(n);
    const birth = new Float32Array(n);
    model.nodes.forEach((node, i) => {
      node.color.toArray(color, i * 3);
      size[i] = node.size;
      phase[i] = rand(i + 1);
      birth[i] = node.birth;
    });
    this.nodeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.nodeGeo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    this.nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    this.nodeGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.nodeGeo.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    this.nodeGeo.setAttribute('aLevel', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    this.nodeGeo.setAttribute('aFire', new THREE.BufferAttribute(new Float32Array(n).fill(NEVER), 1));
    const points = new THREE.Points(
      this.nodeGeo,
      additive(nodeVertex, nodeFragment, { uTime: this.uTime, uNow: this.uNow, uScale: this.uScale }),
    );
    points.frustumCulled = false;
    this.scene.add(points);

    // Post-processing.
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.62, 0.7, 0.22);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.writePositions();
    const home = this.homePose();
    if (seed) {
      this.camera.position.copy(home.position);
    } else {
      this.camera.position.copy(home.position).multiplyScalar(0.16);
    }
    this.controls.target.set(0, 0, 0);

    const el = this.renderer.domElement;
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointerup', this.onPointerUp);
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(container);
    this.resize();
    this.raf = requestAnimationFrame(this.loop);
  }

  // ---------------------------------------------------------------- public

  /** Ignite the vault in the order it was written, while the camera pulls back. */
  intro() {
    this.playGrowth(5.5);
    const home = this.homePose();
    this.flyTo(home.position, home.target, 6.5);
    this.tween!.home = true;
  }

  playGrowth(duration = 14) {
    this.growth = { start: this.uTime.value, duration };
    this.uNow.value = 0;
  }

  /** Scrub the timeline; 1 or more shows everything. */
  setNow(now: number) {
    this.growth = null;
    this.uNow.value = now >= 1 ? 2 : now;
    this.events.timeline(Math.min(1, now), false);
  }

  get now(): number {
    return Math.min(1, this.uNow.value);
  }

  isBorn(i: number): boolean {
    return this.model.nodes[i]!.birth <= this.uNow.value;
  }

  get selection(): number {
    return this.selected;
  }

  /** Whether a node is the selection or part of its lit neighbourhood. */
  inFocus(i: number): boolean {
    return this.focus.has(i);
  }

  select(i: number) {
    this.selected = i;
    this.highlight = null;
    this.focus = this.focusSet(i);
    this.applyLevels();
    this.fire(i);
    const node = this.model.nodes[i]!;
    let reach = 0;
    for (const j of this.focus) {
      const o = this.model.nodes[j]!;
      reach = Math.max(reach, Math.hypot(o.x - node.x, o.y - node.y, o.z - node.z));
    }
    const distance = THREE.MathUtils.clamp(reach * 1.5 + node.size * 3, 240, 900);
    const target = new THREE.Vector3(node.x, node.y, node.z);
    this.flyTo(this.approach(target, distance), target, 1.9);
  }

  deselect(flyHome = true) {
    this.selected = -1;
    this.focus.clear();
    this.applyLevels();
    if (flyHome) this.home();
  }

  home() {
    const home = this.homePose();
    this.flyTo(this.approach(home.target, home.position.length(), 0.42), home.target, 2.2);
  }

  /** Light up a set of nodes (search results, a topic) and dim the rest. */
  setHighlight(set: Set<number> | null) {
    this.highlight = set && set.size > 0 ? set : null;
    if (this.selected < 0) this.applyLevels();
  }

  flyToCluster(c: number) {
    const info = this.clusterInfo[c]!;
    const distance = Math.max(260, info.radius * 3.1);
    this.flyTo(this.approach(info.center, distance, 0.35), info.center.clone(), 2);
  }

  /** Keep the action clear of a panel covering `px` pixels on the left. */
  setViewShift(px: number) {
    this.viewShiftTarget = px;
  }

  screenOf(i: number, out: ScreenPoint): ScreenPoint {
    const node = this.model.nodes[i]!;
    return this.project(node.x, node.y, node.z, node.size, out);
  }

  clusterScreen(c: number, out: ScreenPoint): ScreenPoint {
    const info = this.clusterInfo[c]!;
    return this.project(info.center.x, info.center.y, info.center.z, info.radius * 2, out);
  }

  positions(): Map<string, [number, number, number]> {
    return new Map(this.model.nodes.map((n) => [n.data.id, [n.x, n.y, n.z]]));
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizer.disconnect();
    this.controls.dispose();
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      mesh.geometry?.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      for (const mat of Array.isArray(material) ? material : material ? [material] : []) mat.dispose();
    });
    this.hazeTexture.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // --------------------------------------------------------------- private

  private buildStars(): THREE.Points {
    const count = 7000;
    const position = new Float32Array(count * 3);
    const color = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const phase = new Float32Array(count);
    const tints = [new THREE.Color('#cfd9ff'), new THREE.Color('#ffffff'), new THREE.Color('#ffe2c2'), new THREE.Color('#bff4ff')];
    for (let i = 0; i < count; i++) {
      // Most stars are a distant shell; a fifth drift inside the galaxy for parallax.
      const near = i % 5 === 0;
      const u = rand(i * 3 + 1) * 2 - 1;
      const a = rand(i * 3 + 2) * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const r = near ? 400 + rand(i * 3 + 3) * 4200 : 9000 + rand(i * 3 + 3) * 9000;
      position[i * 3] = Math.cos(a) * s * r;
      position[i * 3 + 1] = u * r * (near ? 0.6 : 1);
      position[i * 3 + 2] = Math.sin(a) * s * r;
      const brightness = 0.12 + Math.pow(rand(i * 7 + 4), 6) * 0.9;
      tints[i % tints.length]!.clone().multiplyScalar(brightness).toArray(color, i * 3);
      size[i] = 1.2 + Math.pow(rand(i * 5 + 9), 4) * 2.6;
      phase[i] = rand(i + 0.5);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    const stars = new THREE.Points(geo, additive(starVertex, starFragment, { uTime: this.uTime, uDpr: this.uDpr }));
    stars.frustumCulled = false;
    stars.renderOrder = -8;
    return stars;
  }

  private buildHazeTexture(): THREE.Texture {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.42)');
    gradient.addColorStop(0.7, 'rgba(255,255,255,0.1)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  private homePose() {
    const distance = (this.extent / Math.tan(THREE.MathUtils.degToRad(FOV / 2))) * 0.7;
    const position = new THREE.Vector3(0, 0.5, 1).normalize().multiplyScalar(distance);
    return { position, target: new THREE.Vector3(0, 0, 0) };
  }

  /** A camera position `distance` from `target`, approaching from where the camera is now. */
  private approach(target: THREE.Vector3, distance: number, minLift = 0.18): THREE.Vector3 {
    const dir = this.camera.position.clone().sub(target);
    if (dir.lengthSq() < 1) dir.set(0, 0.3, 1);
    dir.normalize();
    dir.y = Math.max(dir.y, minLift);
    return dir.normalize().multiplyScalar(distance).add(target);
  }

  private flyTo(position: THREE.Vector3, target: THREE.Vector3, duration: number) {
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos: position,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      start: this.uTime.value,
      duration,
    };
  }

  private focusSet(i: number): Set<number> {
    const { nodes, adj } = this.model;
    const set = new Set<number>([i, ...adj[i]!]);
    // A note brings its whole section tree; a section brings its siblings' parent.
    for (const j of adj[i]!) {
      if (nodes[j]!.data.kind === 'section' && nodes[j]!.note === nodes[i]!.note) {
        for (const k of adj[j]!) if (nodes[k]!.note === nodes[i]!.note) set.add(k);
      }
    }
    return set;
  }

  private applyLevels() {
    const { nodes, links } = this.model;
    const target = this.levelTarget;
    const edgeTarget = this.edgeLevelTarget;
    if (this.selected >= 0) {
      for (let i = 0; i < nodes.length; i++) target[i] = this.focus.has(i) ? 1 : DIM;
      target[this.selected] = 1.7;
      links.forEach((l, e) => {
        const direct = l.source === this.selected || l.target === this.selected;
        edgeTarget[e] = direct ? 2.6 : this.focus.has(l.source) && this.focus.has(l.target) ? 1.2 : 0.035;
      });
    } else if (this.highlight) {
      const set = this.highlight;
      for (let i = 0; i < nodes.length; i++) target[i] = set.has(i) ? 1.2 : DIM;
      links.forEach((l, e) => {
        edgeTarget[e] = set.has(l.source) && set.has(l.target) ? 1.3 : 0.035;
      });
    } else {
      target.fill(1);
      edgeTarget.fill(1);
    }
    if (this.hovered >= 0) {
      target[this.hovered] = Math.max(target[this.hovered]!, 1.9);
      links.forEach((l, e) => {
        if (l.source === this.hovered || l.target === this.hovered) edgeTarget[e] = Math.max(edgeTarget[e]!, 2.4);
      });
    }
  }

  /** A wave of activation spreading out from one node along the links. */
  private fire(origin: number) {
    const { nodes, links, adj } = this.model;
    const depth = new Int16Array(nodes.length).fill(-1);
    depth[origin] = 0;
    const queue = [origin];
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q]!;
      if (depth[i]! >= 3) continue;
      for (const j of adj[i]!) {
        if (depth[j] === -1) {
          depth[j] = depth[i]! + 1;
          queue.push(j);
        }
      }
    }
    const t0 = this.uTime.value;
    const step = 0.34;
    const nodeFire = this.nodeGeo.getAttribute('aFire') as THREE.BufferAttribute;
    for (let i = 0; i < nodes.length; i++) nodeFire.setX(i, depth[i]! >= 0 ? t0 + depth[i]! * step : NEVER);
    nodeFire.needsUpdate = true;
    const edgeFire = this.edgeGeo.getAttribute('aFire') as THREE.BufferAttribute;
    links.forEach((l, e) => {
      const a = depth[l.source]!;
      const b = depth[l.target]!;
      const carries = a >= 0 && b >= 0 && Math.abs(a - b) === 1;
      edgeFire.setX(e * 2, carries ? t0 + a * step : NEVER);
      edgeFire.setX(e * 2 + 1, carries ? t0 + b * step : NEVER);
    });
    edgeFire.needsUpdate = true;
  }

  private writePositions() {
    const { nodes, links, clusters } = this.model;
    const pos = this.nodeGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      arr[i * 3] = node.x;
      arr[i * 3 + 1] = node.y;
      arr[i * 3 + 2] = node.z;
    }
    pos.needsUpdate = true;

    const edge = this.edgeGeo.getAttribute('position') as THREE.BufferAttribute;
    const edgeArr = edge.array as Float32Array;
    for (let e = 0; e < links.length; e++) {
      const s = links[e]!.source * 3;
      const t = links[e]!.target * 3;
      edgeArr[e * 6] = arr[s]!;
      edgeArr[e * 6 + 1] = arr[s + 1]!;
      edgeArr[e * 6 + 2] = arr[s + 2]!;
      edgeArr[e * 6 + 3] = arr[t]!;
      edgeArr[e * 6 + 4] = arr[t + 1]!;
      edgeArr[e * 6 + 5] = arr[t + 2]!;
    }
    edge.needsUpdate = true;

    const from = this.pulseGeo.getAttribute('position') as THREE.BufferAttribute;
    const to = this.pulseGeo.getAttribute('aEnd') as THREE.BufferAttribute;
    const fromArr = from.array as Float32Array;
    const toArr = to.array as Float32Array;
    for (let p = 0; p < this.pulseLink.length; p++) {
      const e = this.pulseLink[p]! * 6;
      const a = this.pulseFlip[p] ? e + 3 : e;
      const b = this.pulseFlip[p] ? e : e + 3;
      fromArr[p * 3] = edgeArr[a]!;
      fromArr[p * 3 + 1] = edgeArr[a + 1]!;
      fromArr[p * 3 + 2] = edgeArr[a + 2]!;
      toArr[p * 3] = edgeArr[b]!;
      toArr[p * 3 + 1] = edgeArr[b + 1]!;
      toArr[p * 3 + 2] = edgeArr[b + 2]!;
    }
    from.needsUpdate = true;
    to.needsUpdate = true;

    clusters.forEach((cluster, c) => {
      const info = this.clusterInfo[c]!;
      info.center.set(0, 0, 0);
      for (const i of cluster.members) info.center.add(this.v.set(nodes[i]!.x, nodes[i]!.y, nodes[i]!.z));
      info.center.divideScalar(Math.max(1, cluster.members.length));
      let sum = 0;
      for (const i of cluster.members) sum += info.center.distanceToSquared(this.v.set(nodes[i]!.x, nodes[i]!.y, nodes[i]!.z));
      info.radius = Math.max(40, Math.sqrt(sum / Math.max(1, cluster.members.length)) * 1.5);
      const sprite = this.haze[c]!;
      sprite.position.copy(info.center);
      sprite.scale.setScalar(info.radius * 3.4);
    });
    let extent = 0;
    for (const info of this.clusterInfo) extent = Math.max(extent, info.center.length() + info.radius * 0.5);
    this.extent = extent;
  }

  private project(x: number, y: number, z: number, size: number, out: ScreenPoint): ScreenPoint {
    const v = this.v.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -v.z;
    if (depth <= this.camera.near) {
      out.visible = false;
      return out;
    }
    v.applyMatrix4(this.camera.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * this.width;
    out.y = (-v.y * 0.5 + 0.5) * this.height;
    out.r = (size * this.uScale.value) / depth / this.renderer.getPixelRatio() / 2;
    out.visible = out.x > -80 && out.x < this.width + 80 && out.y > -80 && out.y < this.height + 80;
    return out;
  }

  private pickAt(x: number, y: number): number {
    const sp: ScreenPoint = { x: 0, y: 0, r: 0, visible: false };
    let best = -1;
    let bestScore = 1;
    for (let i = 0; i < this.model.nodes.length; i++) {
      if (this.level[i]! < 0.3 || !this.isBorn(i)) continue;
      this.screenOf(i, sp);
      if (!sp.visible) continue;
      const hit = Math.max(8, sp.r * 0.5);
      const score = Math.hypot(sp.x - x, sp.y - y) / hit;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  private onPointerMove = (event: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = event.clientX - rect.left;
    this.pointer.y = event.clientY - rect.top;
    this.pointer.dirty = true;
  };

  private onPointerLeave = () => {
    this.pointer.x = this.pointer.y = -1;
    this.pointer.dirty = true;
  };

  private onPointerDown = (event: PointerEvent) => {
    this.pointerDown = { x: event.clientX, y: event.clientY };
  };

  private onPointerUp = (event: PointerEvent) => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.events.pick(this.pickAt(event.clientX - rect.left, event.clientY - rect.top));
  };

  private updateHover() {
    if (!this.pointer.dirty && !this.tween) return;
    this.pointer.dirty = false;
    const dragging = this.pointerDown !== null;
    const next = this.pointer.x < 0 || dragging ? -1 : this.pickAt(this.pointer.x, this.pointer.y);
    if (next !== this.hovered) {
      this.hovered = next;
      this.applyLevels();
      this.renderer.domElement.style.cursor = next >= 0 ? 'pointer' : '';
    }
    this.events.hover(next, this.pointer.x, this.pointer.y);
  }

  private resize() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.camera.aspect = width / height;
    this.applyViewShift(true);
    const dpr = this.renderer.getPixelRatio();
    this.uDpr.value = dpr;
    this.uScale.value = (height * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
  }

  private applyViewShift(force = false) {
    const delta = this.viewShiftTarget - this.viewShift;
    if (!force && Math.abs(delta) < 0.25) return;
    this.viewShift = Math.abs(delta) < 0.25 ? this.viewShiftTarget : this.viewShift + delta * 0.09;
    if (Math.abs(this.viewShift) < 0.25) this.camera.clearViewOffset();
    else this.camera.setViewOffset(this.width, this.height, -this.viewShift / 2, 0, this.width, this.height);
    this.camera.updateProjectionMatrix();
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    this.timer.update();
    const dt = Math.min(0.05, this.timer.getDelta());
    this.uTime.value += dt;
    const time = this.uTime.value;

    // Layout.
    const sim = this.layout.sim;
    if (sim.alpha() > 0.0045) {
      sim.tick(sim.alpha() > 0.12 ? 2 : 1);
      this.writePositions();
      if (this.selected >= 0 && this.tween) {
        const node = this.model.nodes[this.selected]!;
        this.tween.toTarget.set(node.x, node.y, node.z);
      }
      if (this.tween?.home) this.tween.toPos.copy(this.homePose().position);
    }

    // Timeline playback.
    if (this.growth) {
      const t = (time - this.growth.start) / this.growth.duration;
      if (t >= 1.06) {
        this.growth = null;
        this.uNow.value = 2;
        this.events.timeline(1, false);
      } else {
        this.uNow.value = Math.min(1.05, t);
        this.events.timeline(Math.min(1, t), true);
      }
    }

    // Brightness easing.
    const k = Math.min(1, dt * 7);
    const level = this.nodeGeo.getAttribute('aLevel') as THREE.BufferAttribute;
    const levelArr = level.array as Float32Array;
    for (let i = 0; i < this.level.length; i++) {
      this.level[i]! += (this.levelTarget[i]! - this.level[i]!) * k;
      levelArr[i] = this.level[i]!;
    }
    level.needsUpdate = true;
    const edgeLevel = this.edgeGeo.getAttribute('aLevel') as THREE.BufferAttribute;
    const edgeArr = edgeLevel.array as Float32Array;
    for (let e = 0; e < this.edgeLevel.length; e++) {
      this.edgeLevel[e]! += (this.edgeLevelTarget[e]! - this.edgeLevel[e]!) * k;
      edgeArr[e * 2] = edgeArr[e * 2 + 1] = this.edgeLevel[e]!;
    }
    edgeLevel.needsUpdate = true;
    const pulseLevel = this.pulseGeo.getAttribute('aLevel') as THREE.BufferAttribute;
    const pulseArr = pulseLevel.array as Float32Array;
    for (let p = 0; p < this.pulseLink.length; p++) pulseArr[p] = this.edgeLevel[this.pulseLink[p]!]!;
    pulseLevel.needsUpdate = true;

    // Topic haze fades with focus so a selected neighbourhood reads cleanly.
    const calm = this.selected >= 0 || this.highlight ? 0.25 : 1;
    this.model.clusters.forEach((cluster, c) => {
      const material = this.haze[c]!.material;
      const lit = this.highlight && cluster.members.some((i) => this.highlight!.has(i)) ? 1 : calm;
      const born = THREE.MathUtils.clamp(this.uNow.value * 1.5, 0, 1);
      material.opacity += (0.011 * lit * born - material.opacity) * Math.min(1, dt * 3);
    });

    // Camera.
    if (this.tween) {
      const t = Math.min(1, (time - this.tween.start) / this.tween.duration);
      const e = ease(t);
      this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, e);
      this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, e);
      if (t >= 1) {
        this.tween = null;
        this.lastInteraction = time;
      }
    }
    this.controls.autoRotate = !this.tween && time - this.lastInteraction > 2.5;
    this.controls.autoRotateSpeed = this.selected >= 0 ? 0.35 : 0.22;
    this.applyViewShift();
    this.controls.update(dt);
    this.camera.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);

    this.updateHover();
    this.composer.render(dt);
    this.events.frame();
  };
}

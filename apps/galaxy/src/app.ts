import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type { VaultGraph } from '@neural/vault-graph';
import { markdownLink, pathKey, sourcePath } from '@neural/vault-graph/links';
import { fetchNote, fetchSource, searchVault, sourceUrl } from './api.ts';
import { Galaxy, type ScreenPoint } from './galaxy.ts';
import { buildModel, kindName, type MNode, type Model } from './model.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Let the flight and the activation wave play before the note covers them. */
const READER_DELAY = 950;
const number = new Intl.NumberFormat();

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

function formatDate(day: string): string {
  if (!day) return '';
  const date = new Date(`${day}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

interface Result {
  node: number;
  snippet?: string;
}

/** Everything on top of the galaxy: panels, labels, search, reader and keyboard. */
export class App {
  private model: Model;
  private galaxy: Galaxy;
  private abort = new AbortController();
  private resolve = new Map<string, number>();
  private notePaths = new Map<string, number>();
  private clusterBirth: number[];

  private trail: number[] = [];
  private topic = -1;
  private results: Result[] = [];
  private activeResult = 0;
  private searchSet: Set<number> | null = null;
  private searchAbort: AbortController | null = null;
  private noteAbort: AbortController | null = null;
  private sourceAbort: AbortController | null = null;
  private tour: { timer: number; step: number } | null = null;
  private readerTimer = 0;

  private labelPool: HTMLDivElement[] = [];
  private labelSizes = new Map<string, DOMRect>();
  private clusterLabels: HTMLDivElement[] = [];
  private frame = 0;
  private sp: ScreenPoint = { x: 0, y: 0, r: 0, visible: false };
  private labelCandidates: number[];

  constructor(graph: VaultGraph, seed?: Map<string, [number, number, number]>) {
    this.model = buildModel(graph);
    const { nodes, clusters } = this.model;
    this.galaxy = new Galaxy(
      $('stage'),
      this.model,
      {
        hover: (node, x, y) => this.showTooltip(node, x, y),
        pick: (node) => this.onPick(node),
        frame: () => this.updateLabels(),
        timeline: (now, playing) => this.showTimeline(now, playing),
      },
      seed,
    );

    for (const node of nodes) {
      if (node.data.kind !== 'note') continue;
      this.notePaths.set(pathKey(node.data.path!), node.i);
      const base = node.data.path!.replace(/\.md$/i, '');
      for (const key of [base.toLowerCase(), slug(base.split('/').pop()!), slug(node.data.title), slug(node.data.label)]) {
        if (key && !this.resolve.has(key)) this.resolve.set(key, node.i);
      }
    }
    this.clusterBirth = clusters.map((c) => Math.min(...c.members.map((i) => nodes[i]!.birth)));
    this.labelCandidates = nodes.filter((n) => n.data.kind !== 'section').map((n) => n.i);

    this.buildChrome();
    this.bind();
    this.showTimeline(1, false);
  }

  /** First load: ignite the vault, then reveal the interface. */
  intro() {
    // A bookmark should open the requested card immediately, without replaying the timeline.
    this.selectFromHash();
    if (this.galaxy.selection >= 0) {
      this.animateStats(1);
      return;
    }
    document.body.classList.add('intro');
    this.galaxy.intro();
    this.animateStats(4500);
    window.setTimeout(() => document.body.classList.remove('intro'), 2600);
  }

  positions() {
    return this.galaxy.positions();
  }

  restore(nodeId: string | null) {
    this.animateStats(1);
    const i = nodeId ? this.model.byId.get(nodeId) : undefined;
    if (i !== undefined) this.select(i);
  }

  get selectedId(): string | null {
    const i = this.galaxy.selection;
    return i >= 0 ? this.model.nodes[i]!.data.id : null;
  }

  dispose() {
    this.stopTour();
    this.abort.abort();
    this.searchAbort?.abort();
    this.noteAbort?.abort();
    this.galaxy.dispose();
    $('labels').replaceChildren();
    $('topics').replaceChildren();
    $('stats').replaceChildren();
    this.closeReader();
  }

  // -------------------------------------------------------------- chrome

  private buildChrome() {
    const { graph, clusters } = this.model;
    $('vault-name').textContent = `${graph.meta.vault} · ${number.format(graph.meta.notes)} notes`;

    const topics = $('topics');
    for (const cluster of clusters) {
      const li = el('li');
      li.style.setProperty('--c', cluster.css);
      li.dataset.cluster = String(cluster.id);
      li.title = `${cluster.name}: ${cluster.notes} notes, ${cluster.members.length} stars`;
      li.append(el('span', 'dot'), el('span', 'name', cluster.name), el('span', 'count', String(cluster.members.length)));
      topics.append(li);

      const label = el('div', 'cl');
      label.style.setProperty('--c', cluster.css);
      label.dataset.cluster = String(cluster.id);
      label.append(cluster.name, el('small', undefined, `${cluster.notes} ${cluster.notes === 1 ? 'note' : 'notes'}`));
      this.clusterLabels.push(label);
      $('labels').append(label);
    }

    const stats = $('stats');
    const rows: [string, number][] = [
      ['Notes', graph.meta.notes],
      ['Thoughts', graph.meta.sections],
      ['Connections', graph.meta.links],
      ['People', graph.meta.people],
      ['Tags', graph.meta.tags],
      ['Words', graph.meta.words],
    ];
    for (const [name, value] of rows) {
      const dd = el('dd', undefined, '0');
      dd.dataset.value = String(value);
      stats.append(el('dt', undefined, name), dd);
    }
  }

  private animateStats(duration: number) {
    const cells = [...$('stats').querySelectorAll<HTMLElement>('dd')];
    const start = performance.now();
    const step = (now: number) => {
      if (this.abort.signal.aborted) return;
      const t = Math.min(1, (now - start) / duration);
      const e = 1 - Math.pow(1 - t, 3);
      for (const cell of cells) cell.textContent = number.format(Math.round(Number(cell.dataset.value) * e));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private bind() {
    const signal = this.abort.signal;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
    ) => target.addEventListener(type, handler as EventListener, { signal });

    // Topics.
    const topics = $('topics');
    const clusterOf = (event: Event) => {
      const li = (event.target as HTMLElement).closest<HTMLElement>('[data-cluster]');
      return li ? Number(li.dataset.cluster) : -1;
    };
    on(topics, 'mouseover', (event) => {
      const c = clusterOf(event);
      if (c >= 0 && this.topic < 0) this.galaxy.setHighlight(new Set(this.model.clusters[c]!.members));
    });
    on(topics, 'mouseleave', () => {
      if (this.topic < 0) this.galaxy.setHighlight(this.searchSet);
    });
    on(topics, 'click', (event) => this.toggleTopic(clusterOf(event)));
    on($('labels'), 'click', (event) => this.toggleTopic(clusterOf(event)));

    // Search.
    const search = $<HTMLInputElement>('search');
    on(search, 'input', () => this.runSearch(search.value));
    on(search, 'focus', () => this.runSearch(search.value));
    on(search, 'keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        this.activeResult = (this.activeResult + delta + this.results.length) % Math.max(1, this.results.length);
        this.renderResults();
      } else if (event.key === 'Enter') {
        const hit = this.results[this.activeResult];
        if (hit) this.chooseResult(hit.node);
      } else if (event.key === 'Escape') {
        event.stopPropagation();
        this.clearSearch();
        search.blur();
      }
    });
    on($('results'), 'click', (event) => {
      const li = (event.target as HTMLElement).closest<HTMLElement>('[data-node]');
      if (li) this.chooseResult(Number(li.dataset.node));
    });

    // Reader.
    on($('r-close'), 'click', () => this.dismissReader());
    on($('source-back'), 'click', () => this.closeSource());
    on($('modal'), 'pointerdown', (event) => {
      if (event.target === event.currentTarget) this.dismissReader();
    });
    on($('reader'), 'click', (event) => {
      const link = (event.target as HTMLElement).closest<HTMLElement>('[data-node], a[data-source]');
      if (!link) return;
      if (link instanceof HTMLAnchorElement && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      if (link.dataset.source) void this.openSource(link.dataset.source);
      else this.select(Number(link.dataset.node));
    });
    on($('trail'), 'click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('button');
      if (!button) return;
      if (button.dataset.home) return this.goHome();
      const index = Number(button.dataset.index);
      const node = this.trail[index];
      if (node === undefined) return;
      this.trail.length = index;
      this.select(node);
    });

    // Timeline.
    const scrub = $<HTMLInputElement>('scrub');
    on(scrub, 'input', () => {
      this.stopTour();
      this.galaxy.setNow(Number(scrub.value) / 1000);
    });
    on($('play'), 'click', () => {
      this.stopTour();
      if (this.galaxy.selection >= 0) this.goHome();
      this.galaxy.playGrowth(16);
      $('play').blur();
    });

    on(window, 'keydown', (event) => {
      const typing = event.target instanceof HTMLInputElement;
      if (event.key === 'Escape') {
        this.stopTour();
        if (!$('source-body').hidden) this.closeSource();
        else if (this.readerOpen) this.dismissReader();
        else if (this.galaxy.selection >= 0) this.back();
        else if (this.topic >= 0) this.toggleTopic(this.topic);
        else this.galaxy.home();
      } else if (!typing && event.key === '/') {
        event.preventDefault();
        this.dismissReader();
        search.focus();
        search.select();
      } else if (!typing && event.key.toLowerCase() === 't' && !event.metaKey && !event.ctrlKey) {
        if (this.tour) this.stopTour();
        else this.startTour();
      }
    });
    window.addEventListener('resize', () => this.labelSizes.clear(), { signal });
    window.addEventListener('hashchange', () => this.selectFromHash(), { signal });
    on($('stage'), 'pointerdown', () => this.stopTour());
    on($('stage'), 'wheel', () => this.stopTour());
  }

  // ----------------------------------------------------------- selection

  private onPick(node: number) {
    this.stopTour();
    if (node >= 0) this.select(node);
    else if (this.galaxy.selection >= 0) this.goHome();
  }

  /** Select a node: fly to it and, unless `read` is off, open it in the reader. */
  private select(i: number, record = true, read = true) {
    const node = this.model.nodes[i];
    if (!node) return;
    this.setTopic(-1);
    if (record && this.trail.at(-1) !== i) this.trail.push(i);
    this.galaxy.select(i);
    this.renderTrail();
    if (read) this.openReader(node);
    else this.closeReader();
    const hash = `#${encodeURIComponent(node.data.id)}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }

  private back() {
    this.trail.pop();
    const previous = this.trail.pop();
    if (previous !== undefined) this.select(previous, true, false);
    else this.goHome();
  }

  private goHome() {
    this.trail = [];
    this.renderTrail();
    this.closeReader();
    this.galaxy.deselect();
    this.galaxy.setHighlight(this.searchSet);
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  private selectFromHash() {
    let id: string;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }
    const i = this.model.byId.get(id);
    if (i !== undefined && i !== this.galaxy.selection) this.select(i);
  }

  private setTopic(c: number) {
    this.topic = c;
    const topics = $('topics');
    topics.classList.toggle('filtered', c >= 0);
    for (const li of topics.children) li.classList.toggle('active', Number((li as HTMLElement).dataset.cluster) === c);
  }

  private toggleTopic(c: number) {
    if (c < 0) return;
    this.stopTour();
    if (this.galaxy.selection >= 0) {
      this.trail = [];
      this.renderTrail();
      this.closeReader();
      this.galaxy.deselect(false);
    }
    if (this.topic === c) {
      this.setTopic(-1);
      this.galaxy.setHighlight(this.searchSet);
      this.galaxy.home();
    } else {
      this.setTopic(c);
      this.galaxy.setHighlight(new Set(this.model.clusters[c]!.members));
      this.galaxy.flyToCluster(c);
    }
  }

  private renderTrail() {
    const trail = $('trail');
    trail.hidden = this.trail.length === 0;
    const home = el('button', undefined, 'Home');
    home.dataset.home = '1';
    const items: HTMLElement[] = [home];
    const first = Math.max(0, this.trail.length - 4);
    if (first > 0) items.push(el('span', 'sep', '…'));
    this.trail.slice(first).forEach((node, offset) => {
      const index = first + offset;
      const button = el('button', index === this.trail.length - 1 ? 'current' : undefined, this.model.nodes[node]!.data.label);
      button.dataset.index = String(index);
      items.push(el('span', 'sep', '›'), button);
    });
    trail.replaceChildren(...items);
  }

  // -------------------------------------------------------------- reader

  private chip(node: MNode): HTMLElement {
    const cluster = this.model.clusters[node.data.cluster]!;
    const chip = el('span', 'chip');
    chip.style.setProperty('--c', cluster.css);
    chip.append(el('i'), cluster.name);
    return chip;
  }

  private openReader(node: MNode) {
    this.closeSource();
    const { nodes, adj } = this.model;
    const note = node.note >= 0 ? nodes[node.note]! : null;
    const shown = note ?? node;
    const modal = $('modal');
    window.clearTimeout(this.readerTimer);
    if (modal.hidden) {
      this.readerTimer = window.setTimeout(() => {
        modal.hidden = false;
        $('reader').focus({ preventScroll: true });
      }, READER_DELAY);
    }
    $('r-chip').replaceWith(Object.assign(this.chip(shown), { id: 'r-chip' }));
    $('r-title').textContent = shown.data.title;

    const neighbours = [...new Set(adj[shown.i]!)].filter((j) => nodes[j]!.data.kind !== 'section');
    const meta = $('r-meta');
    const parts = [kindName[shown.data.kind], formatDate(shown.data.date)];
    if (shown.data.words) parts.push(`${number.format(shown.data.words)} words`);
    parts.push(`${neighbours.length} ${neighbours.length === 1 ? 'connection' : 'connections'}`);
    meta.replaceChildren(...parts.filter(Boolean).map((part) => el('span', undefined, part)));

    const links = $('r-links');
    links.replaceChildren();
    if (neighbours.length) {
      links.append(el('h2', undefined, 'Connections'));
      neighbours
        .sort((a, b) => nodes[b]!.size - nodes[a]!.size)
        .forEach((j) => {
          const other = nodes[j]!;
          const row = el('button', 'link-row');
          row.dataset.node = String(j);
          row.style.setProperty('--c', this.model.clusters[other.data.cluster]!.css);
          row.append(el('i'), el('span', undefined, other.data.label), el('em', undefined, kindName[other.data.kind]));
          links.append(row);
        });
    }

    const body = $('r-body');
    const scroll = $('r-scroll');
    this.noteAbort?.abort();
    if (!note) {
      delete body.dataset.path;
      body.replaceChildren(el('p', undefined, node.data.excerpt ?? ''));
      scroll.scrollTop = 0;
      return;
    }
    const heading = node.data.kind === 'section' ? node.data.title : null;
    if (body.dataset.path === note.data.path) {
      this.scrollToHeading(heading);
      return;
    }
    delete body.dataset.path;
    body.replaceChildren(el('p', undefined, 'Loading…'));
    scroll.scrollTop = 0;
    const controller = new AbortController();
    this.noteAbort = controller;
    fetchNote(note.data.path!, controller.signal)
      .then((markdown) => {
        if (controller.signal.aborted) return;
        body.innerHTML = this.renderMarkdown(markdown, note.data.title, note.data.path!);
        body.dataset.path = note.data.path;
        this.scrollToHeading(heading);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        delete body.dataset.path;
        body.replaceChildren(el('p', 'note-error', `Could not load this note. ${error instanceof Error ? error.message : ''}`));
      });
  }

  private async openSource(path: string) {
    this.sourceAbort?.abort();
    const controller = new AbortController();
    this.sourceAbort = controller;
    const body = $('source-body');
    $('r-scroll').hidden = $('r-meta').hidden = true;
    body.hidden = $('source-nav').hidden = false;
    body.replaceChildren(el('p', undefined, 'Loading original…'));
    body.scrollTop = 0;
    $('source-back').focus({ preventScroll: true });
    try {
      const markdown = await fetchSource(path, controller.signal);
      if (controller.signal.aborted) return;
      body.innerHTML = this.renderMarkdown(markdown, $('r-title').textContent ?? '', '../sources/' + path);
    } catch {
      if (!controller.signal.aborted) {
        body.replaceChildren(el('p', 'note-error', 'This original is unavailable. The published note is still accessible.'));
      }
    }
  }

  private closeSource() {
    if ($('source-body').hidden) return;
    this.sourceAbort?.abort();
    $('source-body').hidden = $('source-nav').hidden = true;
    $('source-body').replaceChildren();
    $('r-scroll').hidden = $('r-meta').hidden = false;
    $('reader').focus({ preventScroll: true });
  }

  private get readerOpen(): boolean {
    return !$('modal').hidden;
  }

  /** Hide the reader but keep the star selected, so its neighbourhood stays in view. */
  private dismissReader() {
    this.closeSource();
    window.clearTimeout(this.readerTimer);
    $('modal').hidden = true;
  }

  private closeReader() {
    this.noteAbort?.abort();
    this.dismissReader();
    const body = $('r-body');
    delete body.dataset.path;
    body.replaceChildren();
  }

  private scrollToHeading(title: string | null) {
    const scroll = $('r-scroll');
    if (!title) {
      scroll.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const wanted = title.replace(/…$/, '').toLowerCase();
    const heading = [...$('r-body').querySelectorAll<HTMLElement>('h2, h3')].find((h) =>
      (h.textContent ?? '').trim().toLowerCase().startsWith(wanted),
    );
    if (!heading) return;
    heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
    heading.classList.remove('flash');
    void heading.offsetWidth;
    heading.classList.add('flash');
  }

  private renderMarkdown(raw: string, title: string, from: string): string {
    let text = raw;
    if (text.startsWith('---')) {
      const end = text.indexOf('\n---', 3);
      if (end !== -1) text = text.slice(text.indexOf('\n', end + 1) + 1);
    }
    // Wikilinks become in-app links; code spans and fences are left alone.
    const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    text = text
      .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/)
      .map((part, index) =>
        index % 2
          ? part
          : part.replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => {
              const shown = escape((alias ?? target.split('/').pop() ?? target).trim());
              const key = target.trim().replace(/\.md$/i, '');
              const node =
                this.resolve.get(key.toLowerCase()) ??
                this.resolve.get(slug(key.split('/').pop() ?? '')) ??
                [...this.resolve].find(([k]) => k.endsWith(`/${key.toLowerCase()}`))?.[1];
              if (node === undefined) return `<span class="ghost-link">${shown}</span>`;
              const color = this.model.clusters[this.model.nodes[node]!.data.cluster]!.css;
              return `<a class="wikilink" data-node="${node}" style="--c:${color}" href="#">${shown}</a>`;
            }),
      )
      .join('');
    const html = marked.parse(text, { async: false, gfm: true });
    const original = from.startsWith('../');
    const clean = DOMPurify.sanitize(html, {
      FORBID_TAGS: original ? ['img', 'video', 'audio', 'style'] : [],
      FORBID_ATTR: original ? ['style', 'data-source'] : [],
    });
    const template = document.createElement('template');
    template.innerHTML = clean;
    const h1 = template.content.querySelector('h1');
    if (h1 && h1 === template.content.firstElementChild && (h1.textContent ?? '').trim() === title) h1.remove();
    for (const a of template.content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (a.matches('.wikilink[data-node]')) {
        const target = this.model.nodes[Number(a.dataset.node)];
        if (target) a.setAttribute('href', '#' + encodeURIComponent(target.data.id));
        continue;
      }
      const link = markdownLink(from, a.getAttribute('href')!);
      if (!link) {
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        continue;
      }
      const note = this.notePaths.get(pathKey(link.path));
      if (note !== undefined) {
        const section = link.fragment && this.model.nodes.find((n) =>
          n.note === note && n.data.kind === 'section' && slug(n.data.title) === slug(link.fragment),
        );
        const node = section || this.model.nodes[note]!;
        a.className = 'wikilink';
        a.style.setProperty('--c', this.model.clusters[node.data.cluster]!.css);
        a.dataset.node = String(node.i);
        a.setAttribute('href', '#' + encodeURIComponent(node.data.id));
        continue;
      }
      const source = sourcePath(link.path);
      if (!original && source && this.model.graph.linkedSources) {
        a.dataset.source = source;
        a.setAttribute('href', sourceUrl(source));
        continue;
      }
      const missing = el('span', 'ghost-link', a.textContent ?? link.path);
      missing.title = link.path.startsWith('../') ? 'Outside the published wiki' : 'Note unavailable in this wiki';
      a.replaceWith(missing);
    }
    return template.innerHTML;
  }

  // -------------------------------------------------------------- search

  private runSearch(query: string) {
    const q = query.trim().toLowerCase();
    this.searchAbort?.abort();
    if (!q) return this.clearSearch(false);
    const rank = (node: MNode) => {
      const label = node.data.title.toLowerCase();
      const at = label.indexOf(q);
      if (at === -1) return -1;
      const kind = node.data.kind === 'note' ? 0 : node.data.kind === 'section' ? 2 : 1;
      return kind * 10 + (at === 0 ? 0 : /\W/.test(label[at - 1]!) ? 1 : 2);
    };
    const titled = this.model.nodes
      .map((node) => ({ node, score: rank(node) }))
      .filter((r) => r.score >= 0)
      .sort((a, b) => a.score - b.score || b.node.size - a.node.size);
    this.results = titled.slice(0, 9).map((r) => ({ node: r.node.i }));
    this.searchSet = new Set(titled.map((r) => r.node.i));
    this.activeResult = 0;
    this.renderResults();
    this.applySearchHighlight();

    if (q.length < 2) return;
    const controller = new AbortController();
    this.searchAbort = controller;
    window.setTimeout(() => {
      if (controller.signal.aborted) return;
      searchVault(q, controller.signal)
        .then((hits) => {
          const listed = new Set(this.results.map((r) => r.node));
          for (const hit of hits) {
            const node = this.model.byId.get(hit.id);
            if (node === undefined) continue;
            this.searchSet!.add(node);
            if (!listed.has(node) && this.results.length < 16) this.results.push({ node, snippet: hit.snippet });
          }
          this.renderResults();
          this.applySearchHighlight();
        })
        .catch(() => {
          /* Title matches stay on screen; a failed or aborted body search adds nothing. */
        });
    }, 160);
  }

  private applySearchHighlight() {
    if (this.galaxy.selection < 0 && this.topic < 0) this.galaxy.setHighlight(this.searchSet);
  }

  private renderResults() {
    const list = $('results');
    list.hidden = false;
    if (this.results.length === 0) {
      list.replaceChildren(el('li', 'empty', 'Nothing in your brain matches that yet.'));
      return;
    }
    list.replaceChildren(
      ...this.results.map((result, index) => {
        const node = this.model.nodes[result.node]!;
        const li = el('li', index === this.activeResult ? 'active' : undefined);
        li.dataset.node = String(result.node);
        li.style.setProperty('--c', this.model.clusters[node.data.cluster]!.css);
        li.append(el('span', 'dot'), el('span', 'name', node.data.title), el('span', 'kind', kindName[node.data.kind]));
        const sub = result.snippet ?? (node.data.kind === 'section' && node.note >= 0 ? this.model.nodes[node.note]!.data.label : '');
        if (sub) li.append(el('span', 'snippet', sub));
        return li;
      }),
    );
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  private chooseResult(node: number) {
    this.stopTour();
    this.clearSearch();
    $<HTMLInputElement>('search').blur();
    this.select(node);
  }

  private clearSearch(resetInput = true) {
    this.searchAbort?.abort();
    if (resetInput) $<HTMLInputElement>('search').value = '';
    this.results = [];
    this.searchSet = null;
    const list = $('results');
    list.hidden = true;
    list.replaceChildren();
    this.applySearchHighlight();
  }

  // ---------------------------------------------------------------- tour

  private startTour() {
    const stops = this.model.nodes
      .filter((n) => n.data.kind === 'note')
      .sort((a, b) => b.size - a.size)
      .slice(0, 14)
      .map((n) => n.i);
    if (stops.length === 0) return;
    this.galaxy.setNow(1);
    const visit = () => {
      if (!this.tour) return;
      this.trail = [];
      this.select(stops[this.tour.step % stops.length]!, true, false);
      this.tour.step += 1;
    };
    this.tour = { step: 0, timer: window.setInterval(visit, 9000) };
    $('dock').querySelector('.hints')!.classList.add('touring');
    visit();
  }

  private stopTour() {
    if (!this.tour) return;
    window.clearInterval(this.tour.timer);
    this.tour = null;
    $('dock').querySelector('.hints')!.classList.remove('touring');
  }

  // ------------------------------------------------- timeline and tooltip

  private showTimeline(now: number, playing: boolean) {
    const scrub = $<HTMLInputElement>('scrub');
    scrub.value = String(Math.round(now * 1000));
    scrub.style.setProperty('--p', `${now * 100}%`);
    $('play').classList.toggle('playing', playing);
    const { timeline } = this.model;
    const count = Math.min(timeline.length, Math.round(now * (timeline.length - 1)) + 1);
    const day = timeline[count - 1] ?? '';
    $('date').textContent =
      now >= 1 ? `${formatDate(day)} · today` : `${formatDate(day)} · ${number.format(count)} stars`;
  }

  private showTooltip(i: number, x: number, y: number) {
    const tip = $('tooltip');
    if (i < 0 || i === this.galaxy.selection) {
      tip.hidden = true;
      return;
    }
    if (tip.dataset.node !== String(i)) {
      const node = this.model.nodes[i]!;
      tip.dataset.node = String(i);
      const parent = node.data.kind === 'section' && node.note >= 0 ? this.model.nodes[node.note]! : null;
      const connections = new Set(this.model.adj[i]!).size;
      const footer = el('footer');
      footer.append(
        el('span', undefined, kindName[node.data.kind]),
        el('span', undefined, `${connections} ${connections === 1 ? 'connection' : 'connections'}`),
        el('span', undefined, formatDate(node.data.date)),
      );
      const text = parent ? `In ${parent.data.title}` : (node.data.excerpt ?? '');
      tip.replaceChildren(this.chip(node), el('h3', undefined, node.data.title), ...(text ? [el('p', undefined, text)] : []), footer);
    }
    tip.hidden = false;
    const stage = $('stage').getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    let left = stage.left + x + 18;
    let top = stage.top + y + 14;
    if (left + width > window.innerWidth - 12) left = stage.left + x - width - 18;
    if (top + height > window.innerHeight - 12) top = stage.top + y - height - 14;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(12, top))}px)`;
  }

  // -------------------------------------------------------------- labels

  private updateLabels() {
    const galaxy = this.galaxy;
    const { nodes, clusters } = this.model;
    const selection = galaxy.selection;
    const sp = this.sp;
    const viewport = Math.min(window.innerWidth, window.innerHeight);

    // Topic names, biggest first, dropping any that would collide with one already placed.
    const placed: Box[] = [];
    for (const id of ['left', 'right', 'trail', 'dock']) {
      const rect = $(id).getBoundingClientRect();
      if (rect.width) placed.push({ x0: rect.left - 6, x1: rect.right + 6, y0: rect.top - 6, y1: rect.bottom + 6 });
    }
    clusters.forEach((cluster, c) => {
      const label = this.clusterLabels[c]!;
      galaxy.clusterScreen(c, sp);
      const born = this.clusterBirth[c]! <= galaxy.now || galaxy.now >= 1;
      const dimmed = selection >= 0 || (this.topic >= 0 && this.topic !== c);
      const tooClose = sp.r > viewport * 0.55;
      const top = sp.y - Math.min(sp.r * 0.62, 150) - 34;
      const half = cluster.name.length * 3.9 + 8;
      const box = { x0: sp.x - half, x1: sp.x + half, y0: top - 2, y1: top + 34 };
      const show = sp.visible && born && !tooClose && !placed.some((p) => overlaps(p, box));
      label.style.opacity = show ? (dimmed ? '0.22' : '1') : '0';
      label.style.pointerEvents = show && !dimmed ? '' : 'none';
      if (show) {
        placed.push(box);
        label.style.transform = `translate(-50%, 0) translate(${sp.x.toFixed(1)}px, ${top.toFixed(1)}px)`;
      }
    });

    // Rank the node labels worth showing, then place them without overlaps.
    if (this.frame++ % 2 === 0) {
      const wanted: { i: number; x: number; y: number; r: number; priority: number; className: string; key: string }[] = [];
      const pending = new Map<string, HTMLDivElement>();
      const consider = (i: number, forced: boolean) => {
        if (!galaxy.isBorn(i)) return;
        galaxy.screenOf(i, sp);
        if (!sp.visible) return;
        if (!forced && sp.r < 15) return;
        const { kind, label } = nodes[i]!.data;
        const className = i === selection ? 'nl sel' : kind === 'section' ? 'nl sub' : 'nl';
        const key = className + ':' + label;
        if (!this.labelSizes.has(key) && !pending.has(key)) pending.set(key, el('div', className, label));
        const priority = (i === selection ? 1e6 : 0) + (forced ? 1e3 : 0) + sp.r;
        wanted.push({ i, x: sp.x, y: sp.y, r: sp.r, priority, className, key });
      };
      if (selection >= 0) {
        for (let i = 0; i < nodes.length; i++) if (galaxy.inFocus(i)) consider(i, true);
      } else {
        for (const i of this.labelCandidates) {
          if (this.topic >= 0 && nodes[i]!.data.cluster !== this.topic) continue;
          if (this.searchSet && this.topic < 0 && !this.searchSet.has(i)) continue;
          consider(i, this.searchSet !== null && this.topic < 0 && this.searchSet.size <= 30);
        }
      }
      // Measure new titles in one layout pass, including any wrapped lines.
      if (pending.size) {
        $('labels').append(...pending.values());
        for (const [key, probe] of pending) this.labelSizes.set(key, probe.getBoundingClientRect());
        for (const probe of pending.values()) probe.remove();
      }
      wanted.sort((a, b) => b.priority - a.priority);

      let used = 0;
      for (const item of wanted) {
        if (used >= 46) break;
        const { width, height } = this.labelSizes.get(item.key)!;
        const half = width / 2 + 6;
        const y = item.y + Math.max(7, item.r * 0.4) + 3;
        const box = { x0: item.x - half, x1: item.x + half, y0: y - 2, y1: y + height + 2 };
        if (box.x0 < 0 || box.x1 > window.innerWidth || box.y0 < 0 || box.y1 > window.innerHeight) continue;
        if (placed.some((p) => overlaps(p, box))) continue;
        placed.push(box);
        let label = this.labelPool[used];
        if (!label) {
          label = el('div', 'nl');
          this.labelPool.push(label);
          $('labels').append(label);
        }
        if (label.dataset.node !== String(item.i)) {
          label.dataset.node = String(item.i);
          label.textContent = nodes[item.i]!.data.label;
        }
        label.className = item.className;
        label.style.opacity = '1';
        label.style.transform = `translate(-50%, 0) translate(${item.x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        used += 1;
      }
      for (let k = used; k < this.labelPool.length; k++) {
        const label = this.labelPool[k]!;
        if (label.style.opacity !== '0') {
          label.style.opacity = '0';
          delete label.dataset.node;
        }
      }
    } else {
      // Off frames only track positions, so labels stay glued to their stars.
      for (const label of this.labelPool) {
        const i = label.dataset.node;
        if (i === undefined) continue;
        galaxy.screenOf(Number(i), sp);
        const y = sp.y + Math.max(7, sp.r * 0.4) + 3;
        label.style.transform = `translate(-50%, 0) translate(${sp.x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      }
    }
  }
}

import { readdir, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:os';
import { basename, join, posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { marked } from 'marked';
import { markdownLink, pathKey, sourcePath } from './links.ts';
import type { GraphCluster, GraphLink, GraphNode, LinkKind, SearchHit, VaultGraph } from './types.ts';

interface ParsedSection {
  level: number;
  title: string;
  words: number;
  /** Index of the enclosing H2 for an H3, or -1. */
  parent: number;
}

interface ParsedLink {
  target: string;
  /** Markdown paths are exact. Only wikilinks may fall back to a name or title. */
  exact?: boolean;
  /** The H2 the link sits under, used to read topics out of index notes. */
  heading: string | null;
}

interface ParsedNote {
  /** Vault-relative posix path, with extension. */
  path: string;
  /** Path without extension. */
  key: string;
  id: string;
  raw: string;
  /** Body with frontmatter and code removed, for mention matching. */
  plain: string;
  title: string;
  label: string;
  words: number;
  date: string;
  excerpt: string;
  sections: ParsedSection[];
  links: ParsedLink[];
  sources: string[];
  people: string[];
  tags: string[];
}

const DAY = /(\d{4}-\d{2}-\d{2})/;
const WIKILINK = /!?\[\[([^\]\[|#]+)?(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const INLINE_TAG = /(?:^|[\s(])#([A-Za-z][\w/-]*)/g;
const PEOPLE_LINE = /^\s*(?:[-*]\s+)?\*{0,2}(?:Participants|Attendees)\*{0,2}\s*:\s*\*{0,2}\s*(.+)$/i;
const PERSON_NAME = /^[A-Z][a-z'’-]+(?: [A-Z][a-zA-Z'’-]+){1,2}$/;
/** Notes that link to or mention everything, so their mentions carry no signal. */
const HUB_BASENAMES = new Set(['index', 'log', 'agents', 'readme']);

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const countWords = (s: string) => {
  const m = s.match(/\S+/g);
  return m ? m.length : 0;
};

function toDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function cleanInline(s: string): string {
  return s
    .replace(/!?\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/!?\[\[([^\]]+)\]\]/g, (_, t: string) => t.split('/').pop() ?? t)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*`~]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function prettify(name: string): string {
  const spaced = name.replace(/[-_]+/g, ' ').trim();
  if (spaced !== spaced.toLowerCase()) return spaced;
  return spaced.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function shortLabel(title: string): string {
  const head = title.split(/\s[—–-]\s|:\s/)[0]?.trim() ?? title;
  const label = head.length >= 3 ? head : title;
  return label.length > 52 ? `${label.slice(0, 50).trimEnd()}…` : label;
}

function parseFrontmatter(raw: string): { fm: Record<string, string | string[]>; body: string } {
  const fm: Record<string, string | string[]> = {};
  if (!raw.startsWith('---')) return { fm, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return { fm, body: raw };
  let listKey: string | null = null;
  for (const line of raw.slice(3, end).split('\n')) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      (fm[listKey] as string[]).push(unquote(item[1]!));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.trim();
    listKey = null;
    if (!value) {
      fm[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      fm[key] = value
        .slice(1, -1)
        .split(',')
        .map((v) => unquote(v))
        .filter(Boolean);
    } else {
      fm[key] = unquote(value);
    }
  }
  const after = raw.indexOf('\n', end + 1);
  return { fm, body: after === -1 ? '' : raw.slice(after + 1) };
}

function unquote(v: string): string {
  return v.trim().replace(/^["']|["']$/g, '');
}

function parsePeople(list: string): string[] {
  return list
    .replace(/\([^)]*\)/g, '')
    .split(/[,;]|\band\b/)
    .map((s) => s.replace(/[*_`[\]]/g, '').trim())
    .filter((s) => PERSON_NAME.test(s));
}

function parseNote(path: string, raw: string, fileDate: Date): ParsedNote {
  const key = path.replace(/\.md$/i, '');
  const base = basename(key);
  const { fm, body } = parseFrontmatter(raw);

  let h1: string | null = null;
  let dateLine: string | null = null;
  let excerpt = '';
  let firstListItem = '';
  let words = 0;
  let inFence = false;
  let currentH2: string | null = null;
  let currentH2Index = -1;
  let currentSection = -1;
  const sections: ParsedSection[] = [];
  const links: ParsedLink[] = [];
  const sources: string[] = [];
  const people = new Set<string>();
  const tags = new Set<string>();
  const plainLines: string[] = [];

  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const lineWords = countWords(line);
    words += lineWords;
    const code = line.replace(/`[^`]*`/g, ' ');
    plainLines.push(code);

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const title = cleanInline(heading[2]!);
      if (level === 1 && h1 === null) {
        h1 = title;
      } else if (level === 2 || level === 3) {
        if (level === 2) {
          currentH2 = title;
          currentH2Index = sections.length;
        }
        sections.push({ level, title, words: 0, parent: level === 3 ? currentH2Index : -1 });
        currentSection = sections.length - 1;
      } else if (level === 1) {
        // A second H1 starts a new top-level block: later H3s must not attach to an old H2.
        currentH2 = title;
        currentH2Index = -1;
        currentSection = -1;
      }
    } else if (currentSection >= 0) {
      sections[currentSection]!.words += lineWords;
    }

    for (const m of code.matchAll(WIKILINK)) {
      if (m[1]) links.push({ target: m[1], heading: currentH2 });
    }
    const peopleLine = PEOPLE_LINE.exec(line);
    if (peopleLine) for (const p of parsePeople(peopleLine[1]!)) people.add(p);
    if (!heading) for (const m of code.matchAll(INLINE_TAG)) tags.add(m[1]!.toLowerCase());
    if (!dateLine) dateLine = /^\*{0,2}Date:?\*{0,2}:?\s*(\d{4}-\d{2}-\d{2})/i.exec(line)?.[1] ?? null;

    const trimmed = line.trim();
    if (!excerpt && trimmed && !heading && !/^(---|\||>|!\[|\*\*[^*]+:\*\*|[-*+]\s|\d+\.\s|<)/.test(trimmed)) {
      excerpt = cleanInline(trimmed);
    }
    if (!firstListItem) {
      const li = /^[-*+]\s+(.+)$/.exec(trimmed);
      if (li) firstListItem = cleanInline(li[1]!);
    }
  }

  // Use the reader's Markdown parser for angle-bracket destinations, spaces and references.
  let heading: string | null = null;
  marked.walkTokens(marked.lexer(body), (token) => {
    if (token.type === 'heading' && token.depth <= 2) heading = token.depth === 2 ? cleanInline(token.text) : null;
    if (token.type !== 'link') return;
    const link = markdownLink(path, token.href);
    if (!link || link.path === path) return;
    if (link.path.startsWith('../')) {
      const source = sourcePath(link.path);
      if (source) sources.push(source);
      return;
    }
    links.push({ target: link.path, exact: true, heading });
  });

  const fmTags = fm.tags;
  for (const t of Array.isArray(fmTags) ? fmTags : typeof fmTags === 'string' ? fmTags.split(/[\s,]+/) : []) {
    const tag = t.replace(/^#/, '').trim().toLowerCase();
    if (tag) tags.add(tag);
  }

  const fmTitle = typeof fm.title === 'string' ? fm.title : null;
  const fileTitle = prettify(base.replace(/^\d{4}-\d{2}-\d{2}(?:-\d{6})?-/, '')) || base;
  const title = fmTitle || h1 || fileTitle;
  const fmDate = [fm.created, fm.date].find((v): v is string => typeof v === 'string' && DAY.test(v));
  const date = (fmDate && DAY.exec(fmDate)?.[1]) || DAY.exec(path)?.[1] || dateLine || toDay(fileDate);
  const text = excerpt || firstListItem;

  return {
    path,
    key,
    id: `n:${key}`,
    raw,
    plain: plainLines.join('\n'),
    title,
    label: shortLabel(title),
    words,
    date,
    excerpt: text.length > 260 ? `${text.slice(0, 258).trimEnd()}…` : text,
    sections,
    links,
    sources,
    people: [...people],
    tags: [...tags],
  };
}

class Resolver {
  private exact = new Map<string, ParsedNote>();
  private byBase = new Map<string, ParsedNote>();
  private bySlug = new Map<string, ParsedNote>();

  add(note: ParsedNote) {
    const base = basename(note.key);
    this.exact.set(pathKey(note.key), note);
    if (!this.byBase.has(base.toLowerCase())) this.byBase.set(base.toLowerCase(), note);
    for (const s of [slug(base), slug(note.title), slug(note.label)]) {
      if (s && !this.bySlug.has(s)) this.bySlug.set(s, note);
    }
  }

  resolveLink(link: ParsedLink, fromDir: string): ParsedNote | undefined {
    if (link.exact) return this.exact.get(pathKey(link.target.replace(/\.md$/i, '')));
    return this.resolve(link.target, fromDir);
  }

  resolve(target: string, fromDir: string): ParsedNote | undefined {
    const t = target.trim().replace(/\\/g, '/').replace(/\.md$/i, '').replace(/^\/+/, '');
    if (!t) return undefined;
    const lower = pathKey(t);
    const direct = this.exact.get(lower) ?? this.exact.get(posix.normalize(posix.join(fromDir, lower)));
    if (direct) return direct;
    if (lower.includes('/')) {
      for (const [key, note] of this.exact) if (key.endsWith(`/${lower}`)) return note;
    }
    const last = lower.split('/').pop()!;
    return this.byBase.get(last) ?? this.bySlug.get(slug(last));
  }
}

/** Something in the vault that exists but could not be read, and so is missing from the graph. */
export interface Unreadable {
  /** Vault-relative path. */
  path: string;
  kind: 'folder' | 'note';
  /** Error name, e.g. EDEADLK for an iCloud item that is not downloaded to this machine. */
  reason: string;
}

const ERRNO_NAMES = new Map(Object.entries(constants.errno).map(([name, value]) => [value, name]));

function reasonOf(error: unknown): string {
  const e = error as NodeJS.ErrnoException;
  // Node has no name for some errors (macOS EDEADLK among them) and reports only the number.
  if (typeof e?.errno === 'number') return ERRNO_NAMES.get(Math.abs(e.errno)) ?? e.code ?? `errno ${e.errno}`;
  return e?.code ?? (error instanceof Error ? error.message : String(error));
}

/** Read errors on a synced folder are often momentary, so every read gets a second try. */
async function twice<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    await sleep(150);
    return read();
  }
}

/**
 * Every markdown file under the vault. A subfolder that cannot be listed is recorded
 * and skipped, so one bad folder never hides the rest. Only the root itself must be readable.
 */
async function walk(root: string, unreadable: Unreadable[], dir = ''): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await twice(() => readdir(join(root, dir), { withFileTypes: true }));
  } catch (error) {
    if (!dir) throw error;
    unreadable.push({ path: dir, kind: 'folder', reason: reasonOf(error) });
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await walk(root, unreadable, rel)));
    else if (entry.isFile() && /\.md$/i.test(entry.name)) out.push(rel);
  }
  return out;
}

function folderCluster(path: string, vaultName: string): string {
  const segments = posix
    .dirname(path)
    .split('/')
    .filter((s) => s && s !== '.' && !/^\d{4}(-\d{2}){0,2}$/.test(s));
  // Two levels deep is enough to name a topic; deeper folders fold into it.
  const last = segments.slice(0, 2).at(-1);
  return last ? prettify(last) : vaultName;
}

function majority<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestCount = 0;
  for (const v of values) {
    const c = (counts.get(v) ?? 0) + 1;
    counts.set(v, c);
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

const earliest = (dates: string[], fallback: string) => dates.reduce((a, b) => (b < a ? b : a), dates[0] ?? fallback);

export class VaultIndex {
  readonly root: string;
  readonly graph: VaultGraph;
  /** Folders and notes that exist but could not be read. They are left out of the graph. */
  readonly unreadable: Unreadable[];
  private contents: Map<string, string>;
  private idsByPath: Map<string, string>;
  readonly sources: ReadonlySet<string>;

  constructor(root: string, graph: VaultGraph, notes: ParsedNote[], unreadable: Unreadable[] = []) {
    this.root = root;
    this.graph = graph;
    this.unreadable = unreadable;
    this.contents = new Map(notes.map((n) => [n.path, n.raw]));
    this.idsByPath = new Map(notes.map((n) => [pathKey(n.path), n.id]));
    this.sources = new Set(notes.flatMap((n) => n.sources));
  }

  noteId(path: string): string | undefined {
    return this.idsByPath.get(pathKey(path));
  }

  /** Raw markdown of a note, by vault-relative path. Only indexed notes are readable. */
  read(path: string): string | undefined {
    return this.contents.get(path);
  }

  /** Case-insensitive full-text search over note bodies. */
  search(query: string, limit = 20): SearchHit[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const hits: SearchHit[] = [];
    for (const [path, raw] of this.contents) {
      const at = raw.toLowerCase().indexOf(q);
      if (at === -1) continue;
      const start = Math.max(0, at - 50);
      const snippet = raw
        .slice(start, at + q.length + 90)
        .replace(/\s+/g, ' ')
        .trim();
      hits.push({ id: this.noteId(path)!, snippet: `${start > 0 ? '…' : ''}${snippet}…` });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}

export async function buildVaultIndex(root: string): Promise<VaultIndex> {
  const vaultName = basename(root);
  // One unreadable folder or file must not take the whole graph down. On iCloud Drive
  // an item that has not been downloaded to this machine can refuse to be read.
  const unreadable: Unreadable[] = [];
  const paths = await walk(root, unreadable);
  const parsed = await Promise.all(
    paths.map(async (path) => {
      const full = join(root, path);
      try {
        const [raw, info] = await twice(() => Promise.all([readFile(full, 'utf8'), stat(full)]));
        const created = info.birthtimeMs > 0 && info.birthtimeMs < info.mtimeMs ? info.birthtime : info.mtime;
        return parseNote(path, raw, created);
      } catch (error) {
        unreadable.push({ path, kind: 'note', reason: reasonOf(error) });
        return null;
      }
    }),
  );
  const notes = parsed.filter((note): note is ParsedNote => note !== null);

  const resolver = new Resolver();
  for (const note of notes) resolver.add(note);

  const linkMap = new Map<string, GraphLink>();
  const addLink = (source: string, target: string, kind: LinkKind) => {
    if (source === target) return;
    const [a, b] = source < target ? [source, target] : [target, source];
    const key = `${kind}|${a}|${b}`;
    const existing = linkMap.get(key);
    if (existing) existing.weight += 1;
    else linkMap.set(key, { source, target, kind, weight: 1 });
  };
  const linked = (a: string, b: string) => linkMap.has(`link|${a < b ? a : b}|${a < b ? b : a}`);

  // Explicit links, and unresolved targets as ghost nodes.
  const ghosts = new Map<string, { label: string; from: ParsedNote[] }>();
  const topicOf = new Map<string, string>();
  const indexNotes = notes
    .filter((n) => basename(n.key).toLowerCase() === 'index')
    .sort((a, b) => b.key.length - a.key.length);
  for (const note of notes) {
    const fromDir = posix.dirname(note.path);
    for (const link of note.links) {
      if (/\.[a-z0-9]{2,5}$/i.test(link.target) && !/\.md$/i.test(link.target)) continue;
      const target = resolver.resolveLink(link, fromDir);
      if (target) {
        addLink(note.id, target.id, 'link');
        continue;
      }
      const label = link.target.split('/').pop()!.trim();
      const id = `g:${slug(label)}`;
      if (id === 'g:') continue;
      const ghost = ghosts.get(id) ?? { label, from: [] };
      ghost.from.push(note);
      ghosts.set(id, ghost);
      addLink(note.id, id, 'link');
    }
  }

  // Topics: an index note's H2 sections name the cluster of the notes they list.
  for (const index of indexNotes) {
    const fromDir = posix.dirname(index.path);
    for (const link of index.links) {
      if (!link.heading || /^(overview|contents|toc)$/i.test(link.heading)) continue;
      const target = resolver.resolveLink(link, fromDir);
      if (target && target !== index && !topicOf.has(target.id)) topicOf.set(target.id, link.heading);
    }
  }
  const clusterName = new Map<string, string>();
  for (const note of notes) clusterName.set(note.id, topicOf.get(note.id) ?? folderCluster(note.path, vaultName));

  // Unlinked mentions: a note's label appearing in another note's text.
  const mentionCap = Math.max(8, Math.round(notes.length * 0.2));
  for (const target of notes) {
    if (target.label.length < 5 || HUB_BASENAMES.has(basename(target.key).toLowerCase())) continue;
    const pattern = new RegExp(`(?<![\\w])${target.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`);
    const sources = notes.filter(
      (source) =>
        source !== target &&
        !HUB_BASENAMES.has(basename(source.key).toLowerCase()) &&
        !linked(source.id, target.id) &&
        pattern.test(source.plain),
    );
    // A term that shows up almost everywhere says nothing about any one note.
    if (sources.length > mentionCap) continue;
    for (const source of sources) addLink(source.id, target.id, 'mention');
  }

  // People, from participant lines.
  const peopleOf = new Map<string, ParsedNote[]>();
  for (const note of notes) {
    for (const person of note.people) peopleOf.set(person, [...(peopleOf.get(person) ?? []), note]);
  }
  const notesWithPeople = notes.filter((n) => n.people.length > 0).length;
  const personNodes: GraphNode[] = [];
  for (const [name, appearsIn] of [...peopleOf].sort((a, b) => a[0].localeCompare(b[0]))) {
    // Someone in nearly every meeting (the vault's owner) would wire everything to one point.
    if (notesWithPeople >= 5 && appearsIn.length > notesWithPeople * 0.6) continue;
    const asNote = resolver.resolve(name, '');
    const id = asNote?.id ?? `p:${slug(name)}`;
    for (const note of appearsIn) addLink(note.id, id, 'person');
    if (!asNote) {
      personNodes.push({
        id,
        kind: 'person',
        title: name,
        label: name,
        cluster: 0,
        words: 0,
        date: earliest(appearsIn.map((n) => n.date), ''),
        excerpt: `Appears in ${appearsIn.length} ${appearsIn.length === 1 ? 'note' : 'notes'}.`,
      });
      clusterName.set(id, majority(appearsIn.map((n) => clusterName.get(n.id)!))!);
    }
  }

  // Tags.
  const tagged = new Map<string, ParsedNote[]>();
  for (const note of notes) for (const tag of note.tags) tagged.set(tag, [...(tagged.get(tag) ?? []), note]);
  const tagNodes: GraphNode[] = [];
  for (const [tag, withTag] of [...tagged].sort((a, b) => a[0].localeCompare(b[0]))) {
    const id = `t:${tag}`;
    for (const note of withTag) addLink(note.id, id, 'tag');
    tagNodes.push({
      id,
      kind: 'tag',
      title: `#${tag}`,
      label: `#${tag}`,
      cluster: 0,
      words: 0,
      date: earliest(withTag.map((n) => n.date), ''),
      excerpt: `Tags ${withTag.length} ${withTag.length === 1 ? 'note' : 'notes'}.`,
    });
    clusterName.set(id, majority(withTag.map((n) => clusterName.get(n.id)!))!);
  }

  const ghostNodes: GraphNode[] = [];
  for (const [id, ghost] of ghosts) {
    ghostNodes.push({
      id,
      kind: 'ghost',
      title: ghost.label,
      label: ghost.label,
      cluster: 0,
      words: 0,
      date: earliest(ghost.from.map((n) => n.date), ''),
      excerpt: 'Linked, but not written yet.',
    });
    clusterName.set(id, majority(ghost.from.map((n) => clusterName.get(n.id)!))!);
  }

  // Notes and their sections.
  const nodes: GraphNode[] = [];
  let sectionCount = 0;
  for (const note of notes) {
    nodes.push({
      id: note.id,
      kind: 'note',
      title: note.title,
      // Meeting cards need the subject on screen. Leave the alias used for links and mentions alone.
      label: note.label.toLowerCase() === 'meeting' ? note.title : note.label,
      cluster: 0,
      path: note.path,
      words: note.words,
      date: note.date,
      excerpt: note.excerpt,
    });
    note.sections.forEach((section, i) => {
      const id = `s:${note.key}#${i}`;
      const parent = section.parent >= 0 ? `s:${note.key}#${section.parent}` : note.id;
      nodes.push({
        id,
        kind: 'section',
        title: section.title,
        label: section.title.length > 52 ? `${section.title.slice(0, 50).trimEnd()}…` : section.title,
        cluster: 0,
        path: note.path,
        parent,
        level: section.level,
        words: section.words,
        date: note.date,
      });
      clusterName.set(id, clusterName.get(note.id)!);
      addLink(parent, id, 'section');
      sectionCount += 1;
    });
  }
  nodes.push(...personNodes, ...tagNodes, ...ghostNodes);

  // Clusters, biggest first.
  const tally = new Map<string, { notes: number; nodes: number }>();
  for (const node of nodes) {
    const name = clusterName.get(node.id) ?? vaultName;
    const t = tally.get(name) ?? { notes: 0, nodes: 0 };
    t.nodes += 1;
    if (node.kind === 'note') t.notes += 1;
    tally.set(name, t);
  }
  const clusters: GraphCluster[] = [...tally]
    .sort((a, b) => b[1].nodes - a[1].nodes || a[0].localeCompare(b[0]))
    .map(([name, t], id) => ({ id, name, ...t }));
  const clusterId = new Map(clusters.map((c) => [c.name, c.id]));
  for (const node of nodes) node.cluster = clusterId.get(clusterName.get(node.id) ?? vaultName) ?? 0;

  const links = [...linkMap.values()];
  const dates = notes.map((n) => n.date).sort();
  const graph: VaultGraph = {
    nodes,
    links,
    clusters,
    meta: {
      vault: vaultName,
      generatedAt: new Date().toISOString(),
      notes: notes.length,
      sections: sectionCount,
      people: personNodes.length,
      tags: tagNodes.length,
      links: links.filter((l) => l.kind === 'link' || l.kind === 'mention').length,
      words: notes.reduce((sum, n) => sum + n.words, 0),
      firstDate: dates[0] ?? '',
      lastDate: dates.at(-1) ?? '',
    },
  };
  return new VaultIndex(root, graph, notes, unreadable);
}

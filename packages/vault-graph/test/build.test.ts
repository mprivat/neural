import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildVaultIndex, type VaultIndex } from '../src/index.ts';

const files: Record<string, string> = {
  'wiki/index.md': [
    '# Index',
    '## Overview',
    'See [[Orion]] first.',
    '## Projects',
    '- [[Orion]] and [[lyra-engine|Lyra]]',
    '## Meetings',
    '### 2026-03-02',
    '- [[meetings/2026-03-02/kickoff]]',
  ].join('\n'),
  'wiki/orion.md': [
    '---',
    'tags:',
    '  - space',
    '  - Telescope',
    'created: 2026-01-15',
    '---',
    '# Orion — Deep Sky Survey',
    '',
    'Orion maps the sky. It builds on [[Lyra Engine]] and a [missing idea]([[nope]]).',
    '',
    '## Status',
    'Active, see [[Not Written Yet]]. Inline #astro tag.',
    '### Risks',
    'Weather.',
    '```',
    '[[inside-code]] #notatag',
    '## Not a heading',
    '```',
    'Also `[[inline-code]]` is ignored.',
  ].join('\n'),
  'wiki/lyra-engine.md': '# Lyra Engine\n\nA rendering core. [Kickoff notes](meetings/2026-03-02/kickoff.md).\n',
  'wiki/meetings/2026-03-02/kickoff.md': [
    '# Meeting: Kickoff - Telescope Design and Observing Schedule',
    '**Date:** 2026-03-02',
    '**Participants:** Ada Lovelace (A1), Grace Hopper (G2, G3), X9Z, others',
    '',
    'We agreed the Deep Space Network plan is sound.',
  ].join('\n'),
  'notes/2026-02-01-deep-space-network.md': '# Deep Space Network\n\nAntennas everywhere.\n',
  'notes/loose.md': 'No heading here, just a thought about antennas.\n',
  '.obsidian/ignored.md': '# Ignored\n[[Orion]]\n',
};

let root: string;
let vault: VaultIndex;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neural-vault-'));
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body);
  }
  vault = await buildVaultIndex(root);
});

afterAll(() => rm(root, { recursive: true, force: true }));

const node = (id: string) => vault.graph.nodes.find((n) => n.id === id);
const hasLink = (kind: string, a: string, b: string) =>
  vault.graph.links.some(
    (l) => l.kind === kind && ((l.source === a && l.target === b) || (l.source === b && l.target === a)),
  );
const clusterOf = (id: string) => vault.graph.clusters[node(id)!.cluster]!.name;

describe('buildVaultIndex', () => {
  it('indexes markdown notes and skips dot folders', () => {
    expect(vault.graph.meta.notes).toBe(6);
    expect(node('n:.obsidian/ignored')).toBeUndefined();
  });

  it('derives titles, labels, dates and excerpts', () => {
    const orion = node('n:wiki/orion')!;
    expect(orion.title).toBe('Orion — Deep Sky Survey');
    expect(orion.label).toBe('Orion');
    expect(orion.date).toBe('2026-01-15');
    expect(orion.excerpt).toMatch(/^Orion maps the sky/);
    expect(node('n:notes/2026-02-01-deep-space-network')!.date).toBe('2026-02-01');
    expect(node('n:wiki/meetings/2026-03-02/kickoff')!.date).toBe('2026-03-02');
    expect(node('n:notes/loose')!.title).toBe('Loose');
  });

  it('keeps the full meeting card title even beyond the usual label length', () => {
    const meeting = node('n:wiki/meetings/2026-03-02/kickoff')!;
    expect(meeting.label).toBe('Meeting: Kickoff - Telescope Design and Observing Schedule');
  });

  it('resolves wikilinks by title, alias, path and markdown link', () => {
    expect(hasLink('link', 'n:wiki/orion', 'n:wiki/lyra-engine')).toBe(true);
    expect(hasLink('link', 'n:wiki/index', 'n:wiki/lyra-engine')).toBe(true);
    expect(hasLink('link', 'n:wiki/index', 'n:wiki/meetings/2026-03-02/kickoff')).toBe(true);
    expect(hasLink('link', 'n:wiki/lyra-engine', 'n:wiki/meetings/2026-03-02/kickoff')).toBe(true);
  });

  it('resolves meeting card links relative to the card without falling back to a different file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'neural-cards-'));
    try {
      await mkdir(join(dir, 'events/2026-11-01'), { recursive: true });
      await mkdir(join(dir, 'topics'));
      await writeFile(join(dir, 'topics/Launch Plan.md'), '# Launch Plan\n## Next steps\n');
      await writeFile(join(dir, 'Launch Plan.md'), '# Other plan\n');
      await writeFile(join(dir, 'other.md'), '# Other\n');
      await writeFile(join(dir, 'events/2026-11-01/card.md'), [
        '# Meeting: Planning',
        '[Plan](<../../topics/Launch Plan.md#Next steps>)',
        '[Encoded](../../topics/Launch%20Plan.md)',
        '[Original](<../../../sources/2026-11-01/other.md>)',
        '[Wrong path](../../missing/other.md)',
        '[Web](https://example.org/other.md)',
        '[Malformed](<../../topics/100%ZZ.md>)',
        '`[Example](../../other.md)`',
      ].join('\n'));
      const { graph, unreadable } = await buildVaultIndex(dir);
      expect(unreadable).toEqual([]);
      const linked = graph.links.filter((l) => l.kind === 'link' && !l.target.startsWith('g:') && !l.source.startsWith('g:'));
      expect(linked).toEqual([
        { source: 'n:events/2026-11-01/card', target: 'n:topics/Launch Plan', kind: 'link', weight: 2 },
      ]);
      expect(graph.nodes.some((n) => n.path?.startsWith('../'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('turns unresolved links into ghosts and ignores code', () => {
    expect(node('g:not-written-yet')?.kind).toBe('ghost');
    expect(hasLink('link', 'n:wiki/orion', 'g:not-written-yet')).toBe(true);
    expect(node('g:inside-code')).toBeUndefined();
    expect(node('g:inline-code')).toBeUndefined();
    expect(node('t:notatag')).toBeUndefined();
  });

  it('creates section nodes as a tree under the note', () => {
    const status = node('s:wiki/orion#0')!;
    const risks = node('s:wiki/orion#1')!;
    expect(status).toMatchObject({ kind: 'section', title: 'Status', parent: 'n:wiki/orion', level: 2 });
    expect(risks).toMatchObject({ title: 'Risks', parent: 's:wiki/orion#0', level: 3 });
    expect(vault.graph.nodes.some((n) => n.title === 'Not a heading')).toBe(false);
    expect(hasLink('section', 's:wiki/orion#0', 's:wiki/orion#1')).toBe(true);
  });

  it('collects frontmatter and inline tags', () => {
    for (const tag of ['space', 'telescope', 'astro']) {
      expect(hasLink('tag', 'n:wiki/orion', `t:${tag}`)).toBe(true);
    }
  });

  it('extracts named participants only', () => {
    expect(node('p:ada-lovelace')?.kind).toBe('person');
    expect(node('p:grace-hopper')?.title).toBe('Grace Hopper');
    expect(vault.graph.nodes.filter((n) => n.kind === 'person')).toHaveLength(2);
    expect(hasLink('person', 'n:wiki/meetings/2026-03-02/kickoff', 'p:ada-lovelace')).toBe(true);
  });

  it('finds unlinked mentions', () => {
    expect(hasLink('mention', 'n:wiki/meetings/2026-03-02/kickoff', 'n:notes/2026-02-01-deep-space-network')).toBe(
      true,
    );
  });

  it('names clusters from index sections, then folders', () => {
    expect(clusterOf('n:wiki/orion')).toBe('Projects');
    expect(clusterOf('n:wiki/lyra-engine')).toBe('Projects');
    expect(clusterOf('n:wiki/meetings/2026-03-02/kickoff')).toBe('Meetings');
    expect(clusterOf('s:wiki/orion#1')).toBe('Projects');
    expect(clusterOf('p:ada-lovelace')).toBe('Meetings');
    expect(clusterOf('n:notes/loose')).toBe('Notes');
    expect(clusterOf('n:wiki/index')).toBe('Wiki');
  });

  it('leaves out a note it cannot read instead of failing', async () => {
    const locked = join(root, 'notes/locked.md');
    await writeFile(locked, '# Locked\n');
    await chmod(locked, 0o000);
    try {
      const partial = await buildVaultIndex(root);
      expect(partial.graph.meta.notes).toBe(6);
      expect(partial.unreadable).toEqual([{ path: 'notes/locked.md', kind: 'note', reason: 'EACCES' }]);
    } finally {
      await rm(locked, { force: true });
    }
  });

  it('skips a folder it cannot list and still builds the rest', async () => {
    const sealed = join(root, 'notes/sealed');
    await mkdir(join(sealed, 'deeper'), { recursive: true });
    await writeFile(join(sealed, 'hidden.md'), '# Hidden\n');
    await chmod(sealed, 0o000);
    try {
      const partial = await buildVaultIndex(root);
      expect(partial.graph.meta.notes).toBe(6);
      expect(partial.unreadable).toEqual([{ path: 'notes/sealed', kind: 'folder', reason: 'EACCES' }]);
    } finally {
      await chmod(sealed, 0o700);
      await rm(sealed, { recursive: true, force: true });
    }
  });

  it('still fails when the vault itself cannot be read', async () => {
    await expect(buildVaultIndex(join(root, 'no-such-vault'))).rejects.toThrow(/ENOENT/);
  });

  it('reads and searches note bodies', () => {
    expect(vault.read('wiki/lyra-engine.md')).toMatch(/rendering core/);
    expect(vault.read('../etc/passwd')).toBeUndefined();
    expect(vault.search('ANTENNAS').map((h) => h.id).sort()).toEqual([
      'n:notes/2026-02-01-deep-space-network',
      'n:notes/loose',
    ]);
    expect(vault.search('a')).toEqual([]);
  });
});

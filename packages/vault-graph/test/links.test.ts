import { describe, expect, it } from 'vitest';
import { markdownLink, sourcePath } from '../src/links.ts';

describe('meeting card destinations', () => {
  const card = 'events/2026-11-01/card.md';

  it('resolves links from the card or the wiki root and keeps section fragments', () => {
    const target = { path: 'topics/Release plan.md', fragment: 'Next steps' };
    expect(markdownLink(card, '../../topics/Release%20plan.md#Next%20steps')).toEqual(target);
    expect(markdownLink(card, '/topics/Release plan.md#Next steps')).toEqual(target);
    expect(markdownLink(card, '#Summary')).toEqual({ path: card, fragment: 'Summary' });
    expect(markdownLink(card, '100%.md')?.path).toBe('events/2026-11-01/100%.md');
    expect(markdownLink(card, 'https://example.org/plan.md')).toBeNull();
    expect(markdownLink(card, '//example.org/plan.md')).toBeNull();
  });

  it('distinguishes wiki summaries from originals and keeps out-of-vault paths separate', () => {
    const archive = (href: string) => sourcePath(markdownLink(card, href)?.path ?? '');
    expect(archive('../../../sources/2026-11-01/plan.md')).toBe('2026-11-01/plan.md');
    expect(archive('../../sources/plan.md')).toBeUndefined();
    expect(archive('../../../../sources/plan.md')).toBeUndefined();
    expect(archive('../../../sources/%2e%2e/private.md')).toBeUndefined();
    expect(archive('../../../sources/.hidden/plan.md')).toBeUndefined();
    expect(archive('../../../sources/other.txt')).toBeUndefined();
  });
});

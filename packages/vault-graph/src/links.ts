/** Resolve a Markdown destination from a vault-relative note path, in both Node and the reader.
 * Keep leading ".." segments so a link outside the vault cannot become an in-vault path.
 */
export function markdownLink(from: string, href: string): { path: string; fragment: string } | null {
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) return null;
  const [url, hash = ''] = href.split('#', 2);
  const raw = url.split('?', 1)[0];
  if (!raw && !hash) return null;
  const decoded = decode(raw);
  if (raw && !/\.md$/i.test(decoded)) return null;
  const parts = decoded.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return { path: raw ? parts.join('/') : from, fragment: decode(hash) };
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A literal percent sign in a file name must not break the rest of the note.
    return text;
  }
}

export const pathKey = (path: string) => path.normalize('NFC').toLowerCase();

/** Paths are relative to the wiki. Only its sibling sources folder is eligible. */
export function sourcePath(path: string): string | undefined {
  const prefix = '../sources/';
  if (!path.startsWith(prefix) || !/\.md$/i.test(path) || /[\\\0]/.test(path)) return;
  const relative = path.slice(prefix.length);
  if (relative.split('/').some((part) => !part || part.startsWith('.'))) return;
  return relative;
}

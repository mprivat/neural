export type NodeKind = 'note' | 'section' | 'person' | 'tag' | 'ghost';
export type LinkKind = 'link' | 'section' | 'mention' | 'person' | 'tag';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** Full title (first H1, frontmatter title or prettified file name). */
  title: string;
  /** Short display label. */
  label: string;
  cluster: number;
  /** Vault-relative path of the markdown file (notes and sections). */
  path?: string;
  /** Parent node id (sections only). */
  parent?: string;
  /** Heading level (sections only). */
  level?: number;
  words: number;
  /** ISO day, e.g. 2026-12-07. */
  date: string;
  excerpt?: string;
}

export interface GraphLink {
  source: string;
  target: string;
  kind: LinkKind;
  weight: number;
}

export interface GraphCluster {
  id: number;
  name: string;
  notes: number;
  nodes: number;
}

export interface GraphMeta {
  vault: string;
  generatedAt: string;
  notes: number;
  sections: number;
  people: number;
  tags: number;
  links: number;
  words: number;
  firstDate: string;
  lastDate: string;
}

export interface VaultGraph {
  /** Only present when explicitly linked archive files may be opened. */
  linkedSources?: boolean;
  nodes: GraphNode[];
  links: GraphLink[];
  clusters: GraphCluster[];
  meta: GraphMeta;
}

export interface SearchHit {
  id: string;
  snippet: string;
}

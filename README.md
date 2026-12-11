# Neural

A living 3D galaxy of an Obsidian vault. Every note is a star, every heading a smaller star in orbit around it, and every link a filament with signals travelling along it. Topics form constellations, and you can fly through all of it.

The vault is only ever read. Nothing is written back to it, and no note content is stored in this repo.

## Setup

Requires Node 22.18 or newer (the workspace runs TypeScript directly).

```bash
npm install
```

Point the app at a vault in `neural.config.json` (`~` is expanded):

```json
{ "vaultPath": "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Brain" }
```

Or override it for one run with `NEURAL_VAULT=/path/to/vault`.

## Launch

```bash
npm run dev
```

Then open http://127.0.0.1:4747. Edits to the vault show up live: stars keep their place and new ones join in.

To serve an optimized build instead:

```bash
npm run build
```

```bash
npm run preview
```

## Tear down

Press `Ctrl+C` in the terminal running the server. If it was started in the background:

```bash
pkill -f "vite"
```

## Using it

| Action | How |
| --- | --- |
| Orbit, zoom, pan | Drag, scroll, right-drag |
| Open a note | Click a star, or a wikilink in the reader. It opens in a centered dialog |
| Close the note, keep the star in focus | `Esc`, the close button, or click outside the dialog |
| Reopen it | Click the star or its breadcrumb again |
| Search titles and full text | `/` then type, arrows and Enter to pick |
| Focus a topic | Click it in the Topics list, or its label in space |
| Step back, then home | `Esc` |
| Replay how the vault grew | Play button, or drag the timeline |
| Guided tour of the biggest notes | `T` |

The address bar tracks the selected note, so a reload or a bookmark returns to it.

## How the graph is built

`packages/vault-graph` walks the vault's markdown and produces:

- **Notes**, sized by how connected and how long they are.
- **Sections**, one per `##` and `###` heading, attached to their note as a tree.
- **Links** from `[[wikilinks]]` and relative markdown links. Unresolved targets become dim "unwritten" stars.
- **Mentions**, where one note names another without linking it. Names that appear almost everywhere are ignored.
- **People**, from `Participants:` and `Attendees:` lines, and **tags** from frontmatter and inline `#tags`.
- **Topics**, taken from the H2 sections of any `index.md` (a note listed under "Projects" joins the Projects topic), falling back to the folder name.
- **Dates**, from frontmatter, the file name, a `Date:` line, or the file's creation time. These drive the timeline.

## Layout

```
apps/galaxy           Vite + three.js app (scene, shaders, panels)
packages/vault-graph  Vault parser, graph builder and the dev-server API
neural.config.json    Where the vault lives
```

The dev server exposes `/api/graph`, `/api/note?path=` and `/api/search?q=`, bound to localhost.

## Checks

```bash
npm run check
```

Runs strict type checking across the workspace and the parser's test suite.

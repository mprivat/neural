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

When the vault is a published `wiki/` folder, you can set `"linkedSources": true` next to `vaultPath` in `neural.config.json`. This lets anyone who can reach Neural read Markdown originals explicitly linked from indexed notes into the sibling `sources/` folder. The setting is enabled for MemoryVault. Omitting it or overriding the vault with `NEURAL_VAULT` disables archive access. Originals load on demand and stay out of search and the graph. Neural skips symlinks.

## Launch

```bash
npm run dev
```

Then open http://127.0.0.1:4747. Edits to the vault show up live: stars keep their place and new ones join in. That holds for the production server too.

To serve an optimized build without the dev tooling:

```bash
npm run build
```

```bash
npm start
```

`npm start` binds to `127.0.0.1:4747`. Set `HOST=0.0.0.0` to serve the local network and `PORT` to change the port.

## Tear down

Press `Ctrl+C` in the terminal running the server.

## Run as a service

On a Mac that should always serve Neural, install it as a service that starts at login and restarts if it stops:

```bash
scripts/service.sh install
```

Other commands: `uninstall`, `restart`, `status` and `logs`. The service listens on port 4747 on all interfaces by default (`NEURAL_HOST` and `NEURAL_PORT` at install time change that), and logs to `~/Library/Logs/neural/neural.log`.

It is a per-user LaunchAgent, because the vault lives in iCloud Drive, which only exists inside a login session. For it to come up after a reboot, the Mac needs automatic login turned on for that user.

To deploy the current commit to another Mac over SSH and start or restart its service in one step:

```bash
scripts/deploy.sh ground.local
```

That Mac needs git, Node 22.18 or newer, and the vault at the same path (iCloud keeps it in sync if it is signed in to the same account).

iCloud does not always keep every file on disk. A folder or note it has not downloaded yet cannot be read by a background service, so the server leaves it out of the graph, logs it, asks iCloud to download it, and looks again on its own until it appears. To avoid the gap entirely, right-click the vault folder in Finder on that Mac and choose Keep Downloaded.

### Who can reach it

The service has no login. Anyone on the same network can read every note in the vault through it, so only run it on a network you trust. It refuses requests that are not addressed to the machine itself (its name, `localhost`, a `.local` name or an IP address), which blocks websites from reaching it through a visitor's browser. To keep it to the machine itself, install with `NEURAL_HOST=127.0.0.1`.

## Using it

| Action | How |
| --- | --- |
| Orbit, zoom, pan | Drag, scroll, right-drag |
| Open a note | Click a star, a wikilink or a relative Markdown link. Direct `.md` URLs also open indexed notes in the reader |
| Read a linked original | Click Archived original, then Back to note or `Esc` to return to the card |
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
apps/galaxy           Vite + three.js app (scene, shaders, panels) and its production server
packages/vault-graph  Vault parser, graph builder and the HTTP API
scripts               Service install and deploy helpers
neural.config.json    Where the vault lives
```

The API includes `/api/graph`, `/api/note?path=`, `/api/search?q=` and `/api/events`, a server-sent event stream that announces vault edits. With linked originals enabled, `/api/source?path=` accepts an archive-relative path. Old `/sources/…md` URLs can also return linked originals as plain text. An indexed wiki page at the same URL takes precedence.

## Checks

```bash
npm run check
```

Runs strict type checking across the workspace and the parser, API and server test suites.

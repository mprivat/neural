import './style.css';
import { fetchGraph } from './api.ts';
import { App } from './app.ts';

const loader = document.getElementById('loader')!;
let app: App | null = null;

function fail(error: unknown) {
  console.error(error);
  loader.classList.remove('done');
  loader.classList.add('error');
  loader.querySelector('p')!.textContent =
    `Could not load the vault. ${error instanceof Error ? error.message : String(error)}`;
}

async function boot() {
  const graph = await fetchGraph();
  app = new App(graph);
  app.intro();
  loader.classList.add('done');
}

/** The vault changed on disk: rebuild in place, keeping every star where it was. */
async function reload() {
  const graph = await fetchGraph();
  const seed = app?.positions();
  const selected = app?.selectedId ?? null;
  app?.dispose();
  app = new App(graph, seed);
  app.restore(selected);
}

boot().catch(fail);

// The server announces vault edits, and says hello with an id that changes when it restarts.
// A new id means a new build may be running, so the page reloads to pick it up.
let serverId: string | null = null;
const events = new EventSource('/api/events');
events.addEventListener('changed', () => {
  if (app) reload().catch(fail);
});
events.addEventListener('hello', (event) => {
  const id = (event as MessageEvent<string>).data;
  if (serverId !== null && serverId !== id) location.reload();
  serverId = id;
});

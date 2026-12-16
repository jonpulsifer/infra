import {
  type Binding,
  colors,
  type Deck,
  decks,
  defaults,
  desktop,
  isDesktop,
  keyFor,
  ledFrame,
  profile,
  restore,
  shortcuts,
  type Thread,
} from './deckhand.ts';
import { runDeckhand, serialAPI } from './serial.ts';

const consoleOrigin = 'https://kthx.lolwtf.ca';
const storage = 'deckhand.v1';
const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const action = el<HTMLSelectElement>('action');
const brightness = el<HTMLInputElement>('brightness');
const games = el<HTMLInputElement>('games');
const double = el<HTMLSelectElement>('double');
const hold = el<HTMLSelectElement>('hold');
const windows = el<HTMLDialogElement>('windows');
const pulse = el<HTMLInputElement>('pulse');
const notice = (text: string) => {
  el('notice').textContent = text;
};
const pressed = (element: HTMLElement, value: boolean) =>
  element.setAttribute('aria-pressed', String(value));
let layout = defaults();
try {
  games.value = localStorage.getItem('deckhand.games') ?? 'cs2';
  layout = restore(localStorage.getItem(storage));
  brightness.value = localStorage.getItem('deckhand.light') ?? '25';
} catch {
  notice('Browser storage unavailable. Changes will last until reload.');
}
let deck: Deck = 'Desktop';
let index = 0;
let editing = true;
let threads: Thread[] = [];
let consoleTab: Window | null = null;
let pairing: Window | null = null;
let feed: MessagePort | null = null;
let lastUpdate = 0;
let connection: AbortController | null = null;
let drag: number | null = null;
let frame = '';

function save() {
  try {
    localStorage.setItem('deckhand.games', games.value);
    localStorage.setItem(storage, JSON.stringify(layout));
    localStorage.setItem('deckhand.light', brightness.value);
  } catch {
    notice('Storage unavailable. Changes will last until reload.');
  }
  render();
}
function update(patch: Partial<Binding>) {
  layout[deck][index] = { ...layout[deck][index]!, ...patch };
  save();
}
function launch(path: string) {
  const url = `${consoleOrigin}/#${path}`;
  if (consoleTab && !consoleTab.closed) {
    consoleTab.location.href = url;
    consoleTab.focus();
  } else {
    consoleTab = window.open(url, '_blank');
  }
  notice(
    consoleTab
      ? ''
      : 'Allow pop-ups and click Launch key once to open the console window.',
  );
}
function activate(i: number) {
  const key = keyFor(layout[deck][i]!, threads);
  if (key.action === 'switch')
    deck = decks[(decks.indexOf(deck) + 1) % decks.length]!;
  else if (isDesktop(key.action)) windows.showModal();
  else if (key.action === 'edit' || !key.action) editing = true;
  else launch(key.action);
  render();
}
function select(i: number) {
  index = i;
  if (editing) render();
  else activate(i);
}
const glyphs: Record<string, string> = {
  '/mate': 'M4 4h16v12H9l-5 4zM9 10h6m-3-3v6',
  '/mate/sessions': 'M3 3h14v12H9l-6 4zM21 7v14l-4-3h-5',
  '/settings/mate/agents': 'M4 8h16v12H4zM12 4v4M8 13v2m8-2v2M1 12v4m22-4v4',
  '/mate/automations': 'M5 5h14v16H5zM8 3v4m8-4v4M5 10h14m-10 5 2 2 4-4',
  '/overview': 'M2 12h5l3-9 4 18 3-9h5',
  '/apps': 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  '/builds': 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
  '/deploys': 'M12 17V3m-6 6 6-6 6 6M4 15v6h16v-6',
  '/targets': 'M12 3a9 9 0 1 1-.1 0M12 8a4 4 0 1 1-.1 0M12 12l9-9',
  '/datastores': 'M3 6q9-7 18 0v12q-9 7-18 0zM3 6q9 7 18 0M3 12q9 7 18 0',
  '/functions': 'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  '/settings/connections': 'M3 6h18M3 12h18M3 18h18M7 4v4m10 2v4M9 16v4',
  sound:
    'M6 3v7m0 4v7M12 3v12m0 4v2M18 3v2m0 4v12M4 10h4v4H4zM10 15h4v4h-4zM16 5h4v4h-4z',
  steam:
    'M2 14l4 2 5-4 1-5a5 5 0 1 1 5 6l-5 4a4 4 0 0 1-8 1l-2-1m4-1 3 1m6-9a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  tailscale:
    'M3 12h.5m8.5 0h.5m8.5 0h.5M12 3h.5M12 21h.5M5 6l4 4m6 4 4 4M6 15l3-3m6 0 3-3',
  auto: 'M3 9q0-3 4-3h10q4 0 4 3l1 9q-1 4-6-2H8q-5 6-6 2zM6 11h4m-2-2v4m7-1h.5M18 10h.5',
  cs2: 'M2 12h6m8 0h6M12 2v6m0 8v6M4 12a8 8 0 1 1 0 .1',
  captures: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  play: 'M6 4l12 8-12 8z',
  mute: 'M3 9h4l6-5v16l-6-5H3zM17 9l5 6m0-6-5 6',
  quieter: 'M4 12h16',
  louder: 'M4 12h16M12 4v16',
  previous: 'M5 5v14M19 5 7 12l12 7z',
  next: 'M19 5v14M5 5l12 7-12 7z',
  '/terminal': 'M4 5l7 7-7 7m9 0h7',
  lookout: 'M2 12Q12-3 22 12Q12 27 2 12zm7 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  switch: 'M3 8h18l-5-5M21 16H3l5 5',
  edit: 'M4 16 17 3l4 4-13 13-5 1zM14 6l4 4',
  '': 'M12 5v14M5 12h14',
};
const svg = 'http://www.w3.org/2000/svg';
const pad = Array.from({ length: 16 }, (_, i) => {
  const node = document.createElement('button');
  node.className = 'key';
  const number = document.createElement('small');
  number.textContent = String(i + 1).padStart(2, '0');
  const icon = document.createElementNS(svg, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  const glyph = document.createElementNS(svg, 'path');
  icon.append(glyph);
  glyph.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  node.append(number, icon, label);
  node.onclick = () => select(i);
  node.ondragstart = (event) => {
    drag = i;
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  };
  node.ondragend = () => {
    drag = null;
  };
  node.ondragover = (e) => e.preventDefault();
  node.ondrop = (e) => {
    e.preventDefault();
    if (!editing || drag === null) return;
    const keys = layout[deck];
    [keys[i], keys[drag]] = [keys[drag]!, keys[i]!];
    drag = null;
    index = i;
    save();
  };
  el('pad').append(node);
  return { node, glyph, label };
});
const swatches = colors.map((color) => {
  const node = document.createElement('button');
  node.style.setProperty('--key', color);
  node.setAttribute('aria-label', `Colour ${color}`);
  node.onclick = () => update({ color });
  el('colors').append(node);
  return node;
});
for (const [label, path] of shortcuts)
  el('shortcuts').append(new Option(label, path));

for (const [label, id] of desktop) el('native').append(new Option(label, id));
for (const select of [double, hold]) {
  for (const [label, id] of [...shortcuts, ...desktop])
    if (id) select.append(new Option(label, id));
}
function render() {
  const keys = layout[deck].map((binding) => keyFor(binding, threads));
  frame = ledFrame(keys, brightness.valueAsNumber);
  const key = keys[index]!;
  const binding = layout[deck][index]!;
  for (const name of decks) pressed(button(name), name === deck);
  pressed(button('edit'), editing);
  pressed(button('play'), !editing);
  pad.forEach(({ node, glyph, label }, i) => {
    const k = keys[i]!;
    node.draggable = editing;
    node.style.setProperty(
      '--key',
      k.color !== '#000000' ? k.color : '#a4a0b6',
    );
    node.classList.toggle('breathing', k.pulse);
    node.title = `${k.label} · ${k.detail}`;
    pressed(node, i === index);
    glyph.setAttribute(
      'd',
      glyphs[k.action] ??
        (k.action.startsWith('api')
          ? 'M9 6l-6 6 6 6M15 6l6 6-6 6'
          : 'M4 4h16v12H9l-5 4zM8 10h8'),
    );
    label.textContent = k.label;
  });
  el('position').textContent =
    `${deck} / ${String(index + 1).padStart(2, '0')}`;
  el('detail').textContent = key.detail;
  el('title').textContent = key.label;
  el('title').title = key.label;
  action.value = binding.action;
  hold.value = binding.hold ?? '';
  double.value = binding.double ?? '';
  hold.disabled = double.disabled = !editing;
  action.disabled = !editing;
  pulse.checked = binding.pulse;
  pulse.disabled = !editing;
  swatches.forEach((node, i) => {
    node.disabled = !editing;
    pressed(node, colors[i] === binding.color);
  });
  button('launch').textContent = isDesktop(key.action)
    ? 'Set up Windows'
    : key.action === 'switch'
      ? 'Switch deck'
      : key.action === 'edit'
        ? 'Edit keys'
        : 'Launch key';
  button('launch').disabled = !key.action;
  button('pair').textContent = pairing ? 'Unlink' : 'Link Crew';
  el('pairState').textContent = feed
    ? `${threads.length} Crew sessions`
    : pairing
      ? 'Waiting for approval'
      : 'Crew sessions';
  el('help').textContent = editing
    ? 'Drag keys to swap. Save a profile under Windows to use it with the browser closed.'
    : 'Preview taps here. Windows actions and gestures run only on the physical pad with the tray app.';
}

function sync(next: Thread[]) {
  threads = next;
  lastUpdate = Date.now();
  el('sessions').replaceChildren(
    ...threads.map(
      (t) => new Option(t.title || 'Untitled session', `thread:${t.id}`),
    ),
  );
  render();
}
function unlink() {
  feed?.close();
  feed = null;
  pairing?.close();
  pairing = null;
  sync([]);
}
button('pair').onclick = () => {
  if (pairing) return unlink();
  pairing = window.open(
    `${consoleOrigin}/api/mate/deckhand`,
    '_blank',
    'popup,width=480,height=420',
  );
  notice(
    pairing
      ? 'Approve in the Crew window. If sign-in is required, open the console from Setup first.'
      : 'Allow the Crew pop-up and try again.',
  );
  render();
};
window.addEventListener('message', (event) => {
  if (
    !pairing ||
    event.source !== pairing ||
    event.origin !== consoleOrigin ||
    event.data !== 'deckhand-link-v1' ||
    !event.ports[0]
  )
    return;
  feed?.close();
  feed = event.ports[0];
  lastUpdate = Date.now();
  feed.onmessage = ({ data }) => {
    if (Array.isArray(data)) sync(data);
  };
  notice('Keep the Crew sharing window open to receive updates.');
  render();
});
setInterval(() => {
  if (pairing?.closed) {
    unlink();
    notice('Crew unlinked.');
  }
  if (feed && lastUpdate && Date.now() - lastUpdate > 20000) {
    unlink();
    notice('Crew feed expired. Link again to resume.');
  }
}, 1000);

const live = () =>
  !document.hidden || el<HTMLInputElement>('background').checked;
const serial = serialAPI();
if (!serial) {
  button('usb').disabled = true;
  notice('Virtual mode only. For USB use desktop Chrome or Edge over HTTPS.');
}
button('usb').onclick = async () => {
  if (!serial) return;
  if (connection) return connection.abort();
  const controller = new AbortController();
  connection = controller;
  button('usb').textContent = 'Disconnect';
  el('state').textContent = 'Pairing';
  notice('');
  try {
    const port = await serial.requestPort();
    await runDeckhand(port, controller.signal, {
      ready() {
        el('state').textContent = 'USB live';
        el('state').classList.add('live');
      },
      frame: () => (live() ? frame : null),
      press(i) {
        if (live() && !el<HTMLDialogElement>('guide').open && !windows.open)
          select(i);
      },
    });
  } catch (error) {
    if (
      !controller.signal.aborted &&
      !(error instanceof DOMException && error.name === 'NotFoundError')
    )
      notice(
        error instanceof Error ? error.message : 'Could not open the port.',
      );
  } finally {
    connection = null;
    el('state').textContent = 'Virtual';
    el('state').classList.remove('live');
    button('usb').textContent = 'Connect Keybow';
  }
};
window.addEventListener('pagehide', () => {
  connection?.abort();
  unlink();
});
for (const name of decks)
  button(name).onclick = () => {
    deck = name;
    render();
  };
button('edit').onclick = () => {
  editing = true;
  render();
};
button('play').onclick = () => {
  editing = false;
  render();
};
button('launch').onclick = () => activate(index);
button('setup').onclick = () => el<HTMLDialogElement>('guide').showModal();
games.onchange = save;
hold.onchange = () => update({ hold: hold.value });
double.onchange = () => update({ double: double.value });
button('tray').onclick = () => windows.showModal();
button('export').onclick = () => {
  try {
    save();
    const config = profile(layout, brightness.valueAsNumber, games.value);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }),
    );
    a.download = 'deckhand.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    el('result').textContent =
      'In the tray menu, choose Import profile and select this file.';
  } catch (error) {
    el('result').textContent = String(error);
  }
};
action.onchange = () => update({ action: action.value });
pulse.onchange = () => update({ pulse: pulse.checked });
brightness.oninput = save;
render();

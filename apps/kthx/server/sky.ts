export const SKY_TOPIC = 'kthx:apex:sky';
export const MAX_SKY_PILOTS = 64;
export const MAX_SKY_PER_ADDRESS = 4;
export const MAX_SKY_FRAME_BYTES = 256;
export const SKY_COLORS = 6;
const FRAMES_PER_SECOND = 20;

export interface PilotFrame {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly a: number;
  readonly th: 0 | 1;
  readonly st: 0 | 1 | 2;
  readonly sc: number;
}

export interface SkyPilot extends PilotFrame {
  readonly id: string;
  readonly c: number;
}

export interface SkySocketData {
  readonly kind: 'sky';
  readonly id: string;
  readonly color: number;
  readonly address: string | null;
  budget: { tokens: number; at: number };
}

const pilots = new Map<string, SkyPilot>();
const byAddress = new Map<string, number>();

export function resetSkyForTest(): void {
  pilots.clear();
  byAddress.clear();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, scale: number): number {
  return Math.round(value * scale) / scale;
}

export function sanitizePilotFrame(input: unknown): PilotFrame | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }
  const rec = input as Record<string, unknown>;
  const { x, y, vx, vy, a, th, st, sc } = rec;
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof vx !== 'number' ||
    !Number.isFinite(vx) ||
    typeof vy !== 'number' ||
    !Number.isFinite(vy) ||
    typeof a !== 'number' ||
    !Number.isFinite(a)
  ) {
    return null;
  }
  const score =
    typeof sc === 'number' && Number.isFinite(sc)
      ? Math.trunc(clamp(sc, 0, 99_999))
      : 0;
  return {
    x: round(clamp(x, 0, 1), 10_000),
    y: round(clamp(y, 0, 1), 10_000),
    vx: round(clamp(vx, -2, 2), 10_000),
    vy: round(clamp(vy, -2, 2), 10_000),
    a: round(clamp(a, -1.6, 1.6), 1_000),
    th: th === 1 || th === true ? 1 : 0,
    st: st === 1 ? 1 : st === 2 ? 2 : 0,
    sc: score,
  };
}

function bumpAddress(address: string | null, delta: number): void {
  if (address === null) return;
  const next = (byAddress.get(address) ?? 0) + delta;
  if (next <= 0) byAddress.delete(address);
  else byAddress.set(address, next);
}

export function skyFull(address: string | null): boolean {
  if (pilots.size >= MAX_SKY_PILOTS) return true;
  return (
    address !== null && (byAddress.get(address) ?? 0) >= MAX_SKY_PER_ADDRESS
  );
}

let colorCursor = 0;

export function createSkySocketData(address: string | null): SkySocketData {
  let id = `p-${crypto.randomUUID().slice(0, 4)}`;
  while (pilots.has(id)) {
    id = `p-${crypto.randomUUID().slice(0, 4)}`;
  }
  const color = colorCursor % SKY_COLORS;
  colorCursor += 1;
  return {
    kind: 'sky',
    id,
    color,
    address,
    budget: { tokens: FRAMES_PER_SECOND, at: Date.now() },
  };
}

function affordable(state: SkySocketData, now = Date.now()): boolean {
  const budget = state.budget;
  budget.tokens = Math.min(
    FRAMES_PER_SECOND,
    budget.tokens + ((now - budget.at) / 1000) * FRAMES_PER_SECOND,
  );
  budget.at = now;
  if (budget.tokens < 1) return false;
  budget.tokens -= 1;
  return true;
}

export function skyOpen(socket: Bun.ServerWebSocket<SkySocketData>): void {
  const { id, color, address } = socket.data;
  bumpAddress(address, 1);
  const initial: SkyPilot = {
    id,
    c: color,
    x: 0.5,
    y: 0.22,
    vx: 0,
    vy: 0,
    a: 0,
    th: 0,
    st: 0,
    sc: 0,
  };
  const existing = [...pilots.values()].filter((pilot) => pilot.id !== id);
  pilots.set(id, initial);
  socket.subscribe(SKY_TOPIC);
  socket.send(
    JSON.stringify({
      t: 'hello',
      id,
      c: color,
      pilots: existing,
    }),
  );
  socket.publish(SKY_TOPIC, JSON.stringify({ t: 'join', id, c: color }));
}

export function skyMessage(
  socket: Bun.ServerWebSocket<SkySocketData>,
  raw: string | Buffer,
): void {
  if (raw.length > MAX_SKY_FRAME_BYTES || !affordable(socket.data)) return;
  let frame: unknown;
  try {
    frame = JSON.parse(String(raw));
  } catch {
    return;
  }
  if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) {
    return;
  }
  const { t } = frame as Record<string, unknown>;
  if (t === 'ping') {
    socket.send('{"t":"pong"}');
    return;
  }
  if (t !== 's') return;
  const sanitized = sanitizePilotFrame(frame);
  if (sanitized === null) return;
  const { id, color } = socket.data;
  const next: SkyPilot = { id, c: color, ...sanitized };
  pilots.set(id, next);
  socket.publish(SKY_TOPIC, JSON.stringify({ t: 's', ...next }));
}

export function skyClose(socket: Bun.ServerWebSocket<SkySocketData>): void {
  const { id, address } = socket.data;
  socket.unsubscribe(SKY_TOPIC);
  pilots.delete(id);
  bumpAddress(address, -1);
  socket.publish(SKY_TOPIC, JSON.stringify({ t: 'leave', id }));
}

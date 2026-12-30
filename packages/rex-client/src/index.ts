export type Target = { id: string; label?: string };
export const REX_PROTOCOL = 'rex.control.v1';
const revision = 31;
const failure = () => new Error('Rex request failed');

type Reply = {
  type: string;
  id?: string;
  error?: unknown;
  payload?: unknown;
  protocol?: string;
  api_revision?: number;
};

interface ControlSocket {
  readonly protocol: string;
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void;
  addEventListener(
    type: 'open' | 'error' | 'close',
    listener: () => void,
  ): void;
}

export function connectRex(
  ws: ControlSocket,
  timeout: number,
  signal: AbortSignal,
  onDisconnect: () => void = () => {},
) {
  let connected = false;
  let closed = false;
  let outstanding = 0;
  let sequence = 0;
  let queue = Promise.resolve();
  let pending: ((message: Reply | null) => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    ws.close();
    pending?.(null);
    if (connected && !signal.aborted) onDisconnect();
  };
  const receive = (ms: number) =>
    new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(close, ms);
      pending = (message) => {
        clearTimeout(timer);
        pending = undefined;
        if (message) resolve(message);
        else reject(failure());
      };
    });
  async function call<T = void>(method: string, payload?: object): Promise<T> {
    if (closed || outstanding >= 128) {
      close();
      throw failure();
    }
    outstanding++;
    const result = queue.then(async () => {
      if (closed || ws.readyState !== WebSocket.OPEN) throw failure();
      const id = String(++sequence);
      ws.send(JSON.stringify({ type: 'request', id, method, payload }));
      const reply = await receive(15000);
      if (reply.type !== 'response' || reply.id !== id || reply.error)
        throw failure();
      return reply.payload as T;
    });
    queue = result.then(
      () => {},
      () => {},
    );
    try {
      return await result;
    } finally {
      outstanding--;
    }
  }
  ws.addEventListener('message', ({ data }) => {
    try {
      if (typeof data !== 'string' || data.length > 1048576) return close();
      const msg: Reply = JSON.parse(data);
      if (msg.type !== 'event') pending?.(msg);
    } catch {
      close();
    }
  });
  ws.addEventListener('error', close);
  ws.addEventListener('close', close);
  ws.addEventListener('open', () => {
    if (ws.protocol !== REX_PROTOCOL) return close();
    ws.send(
      JSON.stringify({
        type: 'hello',
        api_revision: revision,
        client: { kind: 'cli', platform: 'web', name: 'kthx', version: '1' },
      }),
    );
  });
  const welcome = receive(timeout);
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  return welcome.then((msg) => {
    if (
      closed ||
      msg.type !== 'welcome' ||
      msg.protocol !== REX_PROTOCOL ||
      msg.api_revision !== revision
    ) {
      close();
      throw failure();
    }
    connected = true;
    return new Rex(call, close);
  });
}

type Block = { block_id: string; creator_name: string; label?: string };
type Created = {
  session_id: string;
  initial_windows: { block_ids: string[] }[];
};
export class Rex {
  private session = '';
  constructor(
    private call: <T = void>(method: string, payload?: object) => Promise<T>,
    readonly close: () => void,
  ) {}
  async sessions(): Promise<Target[]> {
    if (this.session) {
      const session_id = this.session;
      this.session = '';
      await this.call('session.detach', { session_id }).catch(() => {});
    }
    const { sessions } = await this.call<{
      sessions?: { session_id: string; label?: string }[];
    }>('session.list');
    return (sessions ?? []).map(({ session_id: id, label }) => ({ id, label }));
  }
  private async attach(session_id: string) {
    if (this.session === session_id) return;
    if (this.session)
      await this.call('session.detach', { session_id: this.session });
    this.session = '';
    await this.call('session.attach', { session_id });
    this.session = session_id;
  }
  async blocks(session_id: string): Promise<Target[]> {
    await this.attach(session_id);
    const { blocks } = await this.call<{ blocks?: Block[] }>(
      'session.list_blocks',
      { session_id },
    );
    return (blocks ?? [])
      .filter((b) => b.creator_name === 'com.superlogical.terminal')
      .map(({ block_id: id, label }) => ({ id, label }));
  }
  async create(command: string) {
    if (command.length > 4096 || /\p{Cc}/u.test(command)) throw failure();
    const { id, session } = await this.start({});
    if (command.trim()) await this.write(id, `${command}\r`);
    return { id, session };
  }
  private async start(options: object) {
    const created = await this.call<Created>('session.create', {
      initial_windows: [
        {
          layout: {
            block: { flavor: 'com.superlogical.terminal.shell', options },
          },
        },
      ],
    });
    const id = created.initial_windows[0]?.block_ids[0];
    if (!id) throw failure();
    await this.attach(created.session_id);
    return { id, session: created.session_id };
  }
  async account() {
    const { account } = await this.call<{ account?: string }>('server.whoami');
    return account;
  }
  async runIsolated(command: string[], capture: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    const { id, session } = await this.start({
      command,
      exit: { on_completion: false },
    });
    try {
      while (true) {
        signal.throwIfAborted();
        const { last_exit } = await this.block<{
          last_exit: { exit_code: number } | null;
        }>(id, 'process', {});
        if (last_exit) {
          if (!Number.isInteger(last_exit.exit_code)) throw failure();
          const output = capture
            ? (
                await this.block<{ content: string }>(id, 'format', {
                  format: 'text',
                  trim: true,
                  max_bytes: 1024,
                })
              ).content
            : undefined;
          return { exitCode: last_exit.exit_code, output };
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      await this.call('session.destroy', { session_id: session });
      this.session = '';
    }
  }
  private block<T = void>(block_id: string, method: string, args: object) {
    return this.call<T>('block.method', {
      session_id: this.session,
      block_id,
      method,
      args,
    });
  }
  resize(id: string, columns: number, rows: number) {
    return this.block(id, 'resize', { columns, rows });
  }
  write(id: string, data: string) {
    return this.block(id, 'write', { data });
  }
  async screen(id: string) {
    const frame = await this.block<{
      content: string;
      id?: string;
      total: number;
    }>(id, 'format', {
      format: 'vt',
      extra_cursor: true,
      extra_modes: true,
      max_bytes: 128000,
    });
    if (!frame.id) return frame.content;
    const { data } = await this.block<{ data: string }>(id, 'blob_read', {
      id: frame.id,
      offset: Math.max(0, frame.total - 96000),
      max_bytes: 128000,
    });
    return data.slice(data.indexOf('\n') + 1);
  }
}

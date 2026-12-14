import { KthxError } from './error.ts';

type Invoke = (args: string[], input?: string) => Promise<string>;

const invoke: Invoke = async (args, input) => {
  const child = Bun.spawn(['rex', ...args], {
    stdin: input === undefined ? 'ignore' : new Blob([input]),
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: 15_000,
  });
  const [output, status] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error('Rex request failed');
  return output;
};

const sessionId = /^session:[0-9a-f-]{36}$/i;
const blockId = /^block:[0-9a-f-]{36}$/i;

export function rexClient(run: Invoke = invoke) {
  let attached = '';
  let previous = '';
  const call = async (method: string, args: object) =>
    JSON.parse(
      await run(
        ['block', 'call', '-b', attached, method, '-'],
        JSON.stringify(args),
      ),
    );
  return async (raw: string) => {
    const msg = JSON.parse(raw);
    switch (msg.type) {
      case 'list': {
        const { sessions } = JSON.parse(await run(['ls', '--json']));
        return {
          type: 'sessions',
          sessions: sessions.map(
            ({ session_id, label }: { session_id: string; label: string }) => ({
              id: session_id,
              label,
            }),
          ),
        };
      }
      case 'blocks': {
        if (typeof msg.id !== 'string' || !sessionId.test(msg.id)) break;
        const { blocks } = JSON.parse(
          await run(['block', 'ls', '-s', msg.id, '--json']),
        );
        return {
          type: 'blocks',
          session: msg.id,
          blocks: blocks
            .filter(
              (b: { creator_name: string }) =>
                b.creator_name === 'com.superlogical.terminal',
            )
            .map(
              ({ block_id, label }: { block_id: string; label: string }) => ({
                id: block_id,
                label,
              }),
            ),
        };
      }
      case 'create': {
        if (
          typeof msg.command !== 'string' ||
          msg.command.length > 4096 ||
          /[\r\n\0]/.test(msg.command)
        )
          break;
        const created = JSON.parse(await run(['new', '--json']));
        const id = created.initial_windows[0].block_ids[0];
        if (!blockId.test(id)) break;
        if (msg.command.trim())
          await run(['send', '-b', id], `${msg.command}\r`);
        return { type: 'created', id, session: created.session_id };
      }
      case 'attach':
        if (typeof msg.id !== 'string' || !blockId.test(msg.id)) break;
        attached = msg.id;
        previous = '';
        return;
      case 'detach':
        attached = previous = '';
        return;
    }
    if (!attached || msg.id !== attached) throw new Error('No such attachment');
    switch (msg.type) {
      case 'resize':
        if (
          !Number.isInteger(msg.columns) ||
          !Number.isInteger(msg.rows) ||
          msg.columns < 1 ||
          msg.columns > 500 ||
          msg.rows < 1 ||
          msg.rows > 200
        )
          break;
        await call('resize', { columns: msg.columns, rows: msg.rows });
        return;
      case 'input':
        if (typeof msg.data !== 'string' || msg.data.length > 16384) break;
        await call('write', { data: msg.data });
        return;
      case 'read': {
        const frame = await call('format', {
          format: 'vt',
          extra_cursor: true,
          extra_modes: true,
          max_bytes: 48000,
        });
        let content: string = frame.content;
        if (frame.id) {
          const tail = await call('blob_read', {
            id: frame.id,
            offset: Math.max(0, frame.total - 10000),
            max_bytes: 62000,
          });
          content = tail.data;
          const start = content.indexOf('\n');
          if (start >= 0) content = content.slice(start + 1);
        }
        const changed = content !== previous;
        previous = content;
        return {
          type: 'screen',
          id: attached,
          content: changed ? content : null,
        };
      }
    }
    throw new Error('Invalid Rex request');
  };
}

export function rexUrl(origin?: string): string {
  if (!origin || !/^https:\/\/kthx\.[a-z0-9-]+\.ts\.net\/?$/.test(origin))
    throw new KthxError(
      'REX',
      'Use kthx rex https://kthx.<your-tailnet>.ts.net',
    );
  return `wss://${new URL(origin).host}/api/mate/rex`;
}

export async function connectRex(origin?: string) {
  const url = rexUrl(origin);
  if (!Bun.which('rex'))
    throw new KthxError('REX', 'The Rex CLI must be on PATH.');
  if (
    !process.stdin.isTTY ||
    prompt(
      `Allow your account at ${origin} to read and control Rex sessions and run commands until you press Ctrl+C? Type yes:`,
    ) !== 'yes'
  )
    throw new KthxError('REX', 'Connection cancelled.');
  let handle = rexClient();
  const socket = new WebSocket(url, {
    headers: { 'X-Kthx-Rex': 'host' },
  } as never);
  let queue = Promise.resolve();
  let pending = 0;
  socket.onopen = () =>
    console.log('Rex connected. Open Terminal in kthx. Ctrl+C disconnects.');
  socket.onmessage = ({ data }) => {
    if (++pending > 128 || typeof data !== 'string')
      return socket.close(4000, 'Invalid queue');
    if (data === '{"type":"detach"}') handle = rexClient();
    const current = handle;
    queue = queue.then(async () => {
      try {
        if (socket.readyState !== WebSocket.OPEN || current !== handle) return;
        const reply = await current(data);
        if (current !== handle || socket.readyState !== WebSocket.OPEN) return;
        if (reply) {
          const frame = JSON.stringify(reply);
          if (Buffer.byteLength(frame) > 65536)
            throw new Error('Frame too large');
          socket.send(frame);
        }
      } catch {
        if (current === handle && socket.readyState === WebSocket.OPEN)
          socket.send('{"type":"error"}');
      } finally {
        pending--;
      }
    });
  };
  const code = await new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve(event.code);
  });
  if (code !== 1000)
    throw new KthxError(
      'REX',
      code === 4409
        ? 'Another Rex host is connected.'
        : 'Disconnected. Check the console address and your tailnet sign-in.',
    );
}

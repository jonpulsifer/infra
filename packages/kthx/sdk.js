(() => {
  const me = { id: null, person: null };
  const site = { name: null, url: null };
  const embedded = () => {
    try {
      return (
        typeof window !== 'undefined' &&
        window.parent &&
        window.parent !== window &&
        typeof window.parent.postMessage === 'function'
      );
    } catch {
      return false;
    }
  };
  const postToParent = (payload) => {
    if (!embedded()) return;
    try {
      window.parent.postMessage(payload, '*');
    } catch {}
  };
  if (typeof window.addEventListener === 'function' && embedded()) {
    window.addEventListener('error', (event) => {
      postToParent({
        type: 'kthx:error',
        site: site.name,
        message: String(
          event?.message || event?.error?.message || 'Uncaught error',
        ),
        stack: typeof event?.error?.stack === 'string' ? event.error.stack : '',
      });
    });
    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      const message =
        reason instanceof Error
          ? reason.message
          : String(reason ?? 'Unhandled promise rejection');
      const stack =
        reason instanceof Error && typeof reason.stack === 'string'
          ? reason.stack
          : '';
      postToParent({
        type: 'kthx:error',
        site: site.name,
        message,
        stack,
      });
    });
  }
  const ready = fetch('/api/me')
    .then((response) => {
      if (!response.ok) {
        if (response.status === 401) {
          postToParent({ type: 'kthx:auth-expired', site: site.name });
        }
        throw new Error(`kthx: /api/me answered ${response.status}`);
      }
      return response.json();
    })
    .then((body) => {
      me.id = body.id;
      me.person = body.person ?? null;
      site.name = body.site.name;
      site.url = body.site.url;
    });

  const JSON_BODY = { 'content-type': 'application/json' };

  async function failed(response) {
    if (response.status === 401) {
      postToParent({ type: 'kthx:auth-expired', site: site.name });
    }
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.message || response.statusText);
    error.code = body.code;
    error.status = response.status;
    const wait = response.headers.get('retry-after');
    if (wait !== null) error.retryAfter = Number(wait);
    return error;
  }

  async function call(path, init = {}) {
    const response = await fetch(path, init);
    if (!response.ok) throw await failed(response);
    if (response.status === 204) return undefined;
    return response.json();
  }

  const send = (method, path, body, headers) =>
    call(path, {
      method,
      headers: { ...JSON_BODY, ...headers },
      body: JSON.stringify(body),
    });

  const path = (collection, id) =>
    `/api/db/${encodeURIComponent(collection)}${
      id === undefined ? '' : `/${encodeURIComponent(id)}`
    }`;

  function query(collection, spec) {
    return {
      where: (where) => query(collection, { ...spec, where }),
      orderBy: (field, direction) =>
        query(collection, {
          ...spec,
          orderBy: direction === 'desc' ? `${field} desc` : field,
        }),
      limit: (limit) => query(collection, { ...spec, limit }),
      offset: (offset) => query(collection, { ...spec, offset }),
      find: async () =>
        (await send('POST', `${path(collection)}/query`, spec)).items,
      count: async () =>
        (
          await send('POST', `${path(collection)}/query`, {
            ...spec,
            limit: 0,
            count: true,
          })
        ).count,
    };
  }

  function collection(name) {
    const runner = query(name, {});
    const get = async (id) => {
      const response = await fetch(path(name, id));
      if (response.status === 404) return null;
      if (!response.ok) throw await failed(response);
      return response.json();
    };
    return {
      name,

      async create(document) {
        const answer = await send('POST', path(name), document);
        return Array.isArray(document) ? answer.items : answer;
      },

      get,
      findById: get,

      update(id, patch, options = {}) {
        const url = options.overwrite
          ? `${path(name, id)}?overwrite=1`
          : path(name, id);
        return send('PATCH', url, patch, ifHeaders(options));
      },

      put(id, document, options = {}) {
        return send('PUT', path(name, id), document, ifHeaders(options));
      },

      delete(id, options = {}) {
        return call(path(name, id), {
          method: 'DELETE',
          headers: ifHeaders(options),
        });
      },

      list: (spec = {}) =>
        send('POST', `${path(name)}/query`, spec).then((b) => b.items),
      find: (spec = {}) =>
        send('POST', `${path(name)}/query`, spec).then((b) => b.items),
      count: (where) =>
        send('POST', `${path(name)}/query`, {
          where,
          limit: 0,
          count: true,
        }).then((b) => b.count),

      where: runner.where,
      orderBy: runner.orderBy,
      limit: runner.limit,
      offset: runner.offset,

      subscribe(handlers) {
        const watcher = { collection: name, handlers };
        watchers.add(watcher);
        frame({ t: 'sub', collection: name });
        return () => {
          watchers.delete(watcher);
          if (![...watchers].some((w) => w.collection === name)) {
            frame({ t: 'unsub', collection: name });
          }
        };
      },
    };
  }

  function ifHeaders({ ifMatch, ifNoneMatch }) {
    const headers = {};
    if (ifMatch) headers['if-match'] = ifMatch;
    if (ifNoneMatch)
      headers['if-none-match'] = ifNoneMatch === true ? '*' : ifNoneMatch;
    return headers;
  }

  const db = {
    collection,
    collections: () => call('/api/db').then((body) => body.collections),
    getCollections: () => call('/api/db').then((body) => body.collections),
  };

  const watchers = new Set();
  const rooms = new Map();
  let socket = null;
  let backoff = 500;
  let heartbeat = null;
  const pending = [];

  function connect() {
    if (socket !== null) return;
    socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`,
    );
    socket.onopen = () => {
      backoff = 500;
      for (const name of new Set([...watchers].map((w) => w.collection))) {
        socket.send(JSON.stringify({ t: 'sub', collection: name }));
      }
      for (const room of rooms.keys()) {
        socket.send(JSON.stringify({ t: 'join', room }));
      }
      for (const queued of pending.splice(0)) socket.send(queued);
      clearInterval(heartbeat);
      heartbeat = setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send('{"t":"ping"}');
        }
      }, 30000);
    };
    socket.onmessage = (event) => dispatch(JSON.parse(event.data));
    socket.onclose = () => {
      socket = null;
      clearInterval(heartbeat);
      if (watchers.size === 0 && rooms.size === 0) return;
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15000);
    };
  }

  function frame(body) {
    ready.then(
      () => {
        connect();
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(body));
        } else if (
          body.t === 'send' ||
          body.t === 'leave' ||
          body.t === 'unsub'
        ) {
          pending.push(JSON.stringify(body));
        }
      },
      (cause) => console.error('kthx: the socket cannot open', cause),
    );
  }

  function dispatch(body) {
    if (body.t === 'pong') return;
    if (body.t === 'create' || body.t === 'update' || body.t === 'delete') {
      for (const { collection: name, handlers } of watchers) {
        if (name !== body.collection) continue;
        if (body.t === 'delete') {
          handlers.onDelete?.(body.id);
        } else if (body.doc !== undefined) {
          (body.t === 'create' ? handlers.onCreate : handlers.onUpdate)?.(
            body.doc,
          );
        } else {
          db.collection(name)
            .get(body.id)
            .then((document) => {
              if (document !== null) {
                (body.t === 'create' ? handlers.onCreate : handlers.onUpdate)?.(
                  document,
                );
              }
            })
            .catch(() => {});
        }
      }
      return;
    }
    const room = rooms.get(body.room);
    if (room === undefined) return;
    if (body.t === 'peers') {
      room.members = body.peers;
      room.peerInfo.clear();
      if (body.peerInfo && typeof body.peerInfo === 'object') {
        for (const [id, person] of Object.entries(body.peerInfo)) {
          if (person) room.peerInfo.set(id, person);
        }
      }
    }
    if (body.t === 'join') {
      if (!room.members.includes(body.peer)) room.members.push(body.peer);
      if (body.person) room.peerInfo.set(body.peer, body.person);
    }
    if (body.t === 'leave') {
      room.members = room.members.filter((peer) => peer !== body.peer);
      room.peerInfo.delete(body.peer);
    }
    if (body.t === 'msg' && body.person) {
      room.peerInfo.set(body.from, body.person);
    }
    const event = body.t === 'msg' ? 'message' : body.t;
    const person =
      body.t === 'msg'
        ? (body.person ?? room.peerInfo.get(body.from) ?? null)
        : (body.person ?? room.peerInfo.get(body.peer) ?? null);
    const payload =
      body.t === 'msg'
        ? { from: body.from, data: body.data, ...(person ? { person } : {}) }
        : body.peer;
    for (const handler of room.handlers[event] ?? []) {
      handler(body.t === 'peers' ? body.peers : payload);
    }
  }

  const live = {
    join(name) {
      const existing = rooms.get(name);
      if (existing !== undefined) return existing.handle;
      const room = { members: [], handlers: {}, peerInfo: new Map() };
      room.handle = {
        send: (data) => frame({ t: 'send', room: name, data }),
        on(event, handler) {
          room.handlers[event] = [...(room.handlers[event] ?? []), handler];
          return room.handle;
        },
        peers: () => [...room.members],
        peerInfo: (id) => room.peerInfo.get(id) ?? null,
        leave() {
          rooms.delete(name);
          frame({ t: 'leave', room: name });
        },
      };
      rooms.set(name, room);
      frame({ t: 'join', room: name });
      return room.handle;
    },
  };

  const filesPath = (name) =>
    `/api/files/${String(name).split('/').map(encodeURIComponent).join('/')}`;

  const files = {
    async upload(path, body, options = {}) {
      if (body === undefined && path && typeof path.name === 'string') {
        body = path;
        path = path.name;
      }
      let type = options.type ?? (body instanceof Blob ? body.type : '');
      if (
        typeof body !== 'string' &&
        !(body instanceof Blob) &&
        !(body instanceof ArrayBuffer) &&
        !ArrayBuffer.isView(body)
      ) {
        body = JSON.stringify(body);
        type ||= 'application/json';
      }
      return call(filesPath(path), {
        method: 'PUT',
        headers: { 'content-type': type || 'text/plain' },
        body,
      });
    },
    list: async () => (await call('/api/files')).items,
    delete: (path) => call(filesPath(path), { method: 'DELETE' }),
    url: (name) => `${location.origin}/files/${name}`,
  };

  const ai = {
    baseURL: `${location.origin}/api/ai/v1`,

    async chat(input, options = {}) {
      const { model, stream, ...rest } = options;
      const body = {
        ...rest,
        messages:
          typeof input === 'string'
            ? [{ role: 'user', content: input }]
            : input,
      };
      if (model) body.model = model;
      if (stream) body.stream = true;
      const response = await fetch('/api/ai/v1/chat/completions', {
        method: 'POST',
        headers: JSON_BODY,
        body: JSON.stringify(body),
      });
      if (!response.ok) throw await failed(response);
      if (!stream) {
        const answer = await response.json();
        return answer.choices?.[0]?.message?.content ?? '';
      }
      return deltas(response);
    },
  };

  async function* deltas(response) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (payload === '' || payload === '[DONE]') continue;
            let parsed;
            try {
              parsed = JSON.parse(payload);
            } catch {
              continue;
            }
            const delta = parsed.choices?.[0]?.delta?.content;
            if (delta) yield delta;
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  window.kthx = { db, live, ai, files, me, site, ready };
})();

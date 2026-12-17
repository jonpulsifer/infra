import { GatewayOpcodes } from 'discord-api-types/v10';
import type { ChannelListener } from './channel.ts';
import { systemClock } from './clock.ts';
import {
  ConfigError,
  type EdgeConfig,
  readConfig,
  readEdgeConfig,
  readMateRole,
  type SlackConfig,
  type WebConfig,
} from './config.ts';
import { Crew, type SlackSide } from './crew.ts';
import {
  DISCORD_WEB_REPLY_LABEL,
  discordListener,
  discordOver,
  discordWebReply,
  subtext,
} from './discord.ts';
import { startEdge } from './edge.ts';
import { createGateway, INTENTS } from './gateway.ts';
import { Health } from './health.ts';
import { Routes } from './http.ts';
import { discoverKube } from './kube.ts';
import { jsonLog as log, plain } from './log.ts';
import { getInstruments, lazyInstruments } from './metrics.ts';
import { type People, readPeople } from './people.ts';
import { memorySessionStore, postgresSessionStore } from './session.ts';
import {
  decodeSlack,
  openSocket,
  slackChannel,
  slackEvents,
  slackWeb,
  slackWebReply,
  spokenSlack,
} from './slack.ts';
import { SocketMode } from './socket.ts';
import {
  refuseSpeechEngine,
  SPEECH_ENGINE_PATH,
  SpeechEngine,
  type SpeechEngineSocketData,
  speechEngineHandlers,
} from './speech-engine.ts';
import { openDatabase, PostgresEventClaims } from './store.ts';
import {
  EXPORT_TIMEOUT_MS,
  startTelemetry,
  stopTelemetry,
} from './telemetry.ts';
import {
  VOICE_PATH,
  Voice,
  type VoiceSocketData,
  voiceHandlers,
} from './voice.ts';
import { webSide } from './web-api.ts';
import { type ArchiveSource, OwnerArchive } from './web-archive.ts';

const EXIT_CONFIG = 64;
const FLUSH_BUDGET_MS = EXPORT_TIMEOUT_MS + 1_000;

function exitOnConfigError(error: unknown): void {
  if (error instanceof ConfigError) {
    log.error('config error', { error: error.message });
    process.exit(EXIT_CONFIG);
  }
}

function loadConfig() {
  try {
    const config = readConfig(process.env);
    return { config, people: loadPeople(config.web) };
  } catch (error) {
    exitOnConfigError(error);
    throw error;
  }
}

function loadPeople(web: WebConfig): People | null {
  if (!web.peopleFile) {
    log.info('no MATE_PEOPLE_FILE; the web channel is off');
    return null;
  }
  if (web.trustedProxies.length === 0) {
    log.error(
      'MATE_WEB_TRUSTED_PROXIES is empty, so no login header can be believed; the web channel is off',
    );
    return null;
  }
  return readPeople(web.peopleFile, undefined, web.ownerLogin);
}

function exitAfterFlush(code: number): void {
  const done = () => process.exit(code);
  const timer = setTimeout(done, FLUSH_BUDGET_MS);
  void stopTelemetry().then(
    () => {
      clearTimeout(timer);
      done();
    },
    () => {
      clearTimeout(timer);
      done();
    },
  );
}

let role: 'primary' | 'edge';
try {
  role = readMateRole(process.env);
} catch (error) {
  exitOnConfigError(error);
  throw error;
}

if (role === 'edge') {
  let edgeConfig: EdgeConfig;
  try {
    edgeConfig = readEdgeConfig(process.env);
  } catch (error) {
    exitOnConfigError(error);
    throw error;
  }
  startTelemetry(process.env, log);
  const edge = startEdge(edgeConfig, { log });
  const shutdownEdge = async (signal: string) => {
    log.info('shutting down', { signal });
    await edge.stop();
    exitAfterFlush(0);
  };
  process.on('SIGINT', () => void shutdownEdge('SIGINT'));
  process.on('SIGTERM', () => void shutdownEdge('SIGTERM'));
} else {
  await runPrimary();
}

async function runPrimary(): Promise<void> {
  const { config, people } = loadConfig();
  startTelemetry(process.env, log);

  if (
    process.env.MATE_KTHX_MCP_URL?.trim() &&
    !config.brain.mcpServers.some((server) => server.name === 'kthx')
  ) {
    log.warn(
      'MATE_KTHX_MCP_URL is set without KTHX_AGENT_TOKEN or MATE_KTHX_ENGINE_TOKEN_FILE; no kthx tools',
    );
  }

  const health = new Health();
  const routes = new Routes();
  routes.set('/healthz', (request) => health.fetch(request));
  const database = await openDatabase(config.brain, log, {
    metrics: lazyInstruments(),
  });
  const store = database.sql
    ? postgresSessionStore(database, log, { intents: INTENTS })
    : memorySessionStore();
  const { client, manager, budget, leave } = createGateway({
    token: config.token,
    store,
    log,
    health,
    clock: systemClock,
    onLimit: (limit) => getInstruments().identifyLimit(limit),
    onClose: (code, fatal) => getInstruments().gatewayClosed(code, fatal),
    exit: exitAfterFlush,
  });

  const archiveSources = new Map<string, ArchiveSource>();

  async function openSlack(slack: SlackConfig): Promise<SlackSide> {
    const api = slackWeb(slack.botToken, { clock: systemClock, log });
    const identity = await api.identity();
    if (identity.teamId !== slack.teamId) {
      throw new Error(
        `MATE_SLACK_TEAM_ID is ${slack.teamId} but the token belongs to ${identity.teamId}`,
      );
    }
    log.info('slack ready', {
      teamId: identity.teamId,
      userId: identity.userId,
      allowedUsers: slack.allowedUserIds.size,
      allowedChannels: [...slack.allowedChannelIds],
    });
    const archiveTitles = new Map<string, string>();
    archiveSources.set('slack', {
      botId: identity.userId,
      postFromWeb: (row, author, text) =>
        api.post(row.ref.chat, row.ref.thread, text, author),
      rootAuthor: async (row) => {
        if (!slack.allowedChannelIds.has(row.ref.chat)) return null;
        const root = await api.rootMessage(row.ref.chat, row.ref.thread);
        if (!root) return null;
        archiveTitles.set(row.key, decodeSlack(root.text ?? '').slice(0, 60));
        return root.user ?? null;
      },
      title: (row) => archiveTitles.get(row.key) || 'Slack conversation',
      messages: async (row, before, limit) => {
        const all = await api.replies(row.ref.chat, row.ref.thread);
        const end = before
          ? all.findIndex((message) => message.ts === before)
          : all.length;
        return all
          .slice(0, Math.max(end, 0))
          .reverse()
          .slice(0, limit)
          .map((message) => {
            const web = slackWebReply(message, identity.appBotId);
            if (web)
              return {
                id: message.ts,
                ...web,
                authorName: web.authorId,
                authorIsBot: false,
              };
            return {
              id: message.ts,
              authorId:
                message.bot_id === identity.appBotId
                  ? identity.userId
                  : (message.user ?? ''),
              authorName:
                message.bot_id === identity.appBotId
                  ? 'Crew'
                  : (message.user ?? ''),
              authorIsBot: message.bot_id === identity.appBotId,
              content:
                message.bot_id === identity.appBotId
                  ? spokenSlack(message)
                  : decodeSlack(message.text ?? ''),
            };
          });
      },
    });
    const channel = slackChannel({
      api,
      me: identity.userId,
      appBotId: identity.appBotId,
      teamId: slack.teamId,
      allowedUserIds: slack.allowedUserIds,
      allowedChannelIds: slack.allowedChannelIds,
      log,
      clock: systemClock,
    });
    let socket: SocketMode | null = null;
    const listener: ChannelListener = {
      async start(threads) {
        await threads.add(channel);
        const events = slackEvents({
          me: identity.userId,
          allowedUserIds: slack.allowedUserIds,
          threads,
          metrics: lazyInstruments(),
          log,
        });
        const claims = database.sql
          ? new PostgresEventClaims(database.sql)
          : null;
        socket = new SocketMode({
          open: () => openSocket(slack.appToken),
          connect: (url) => new WebSocket(url) as Bun.WebSocket,
          clock: systemClock,
          log,
          since: Date.now(),
          claim: claims
            ? async (id, at) => {
                if (!database.up()) throw new Error('the store is not up');
                return claims.claim(id, at);
              }
            : undefined,
          answers: events.answers,
          onEvent: events.onEvent,
          onStale: events.onStale,
        });
        void socket.run();
      },
      stop() {
        socket?.stop();
      },
      async close() {},
    };
    return { api, listener };
  }

  async function shutdown(signal: string): Promise<void> {
    log.info('shutting down', { signal });
    await crew.stop();
    await stopTelemetry().catch((error) =>
      log.warn('metrics shutdown failed', { error: plain(error) }),
    );
    bookmarks?.stop(true);
    server.stop(true);
    process.exit(0);
  }

  const kube = await discoverKube();
  const { slack } = config;
  const discordApi = discordOver(client.api);
  const discordIdentity = await discordApi.whoAmI().catch(() => null);
  const archivePeople = [...(people?.ids ?? [])]
    .map((id) => people?.get(id))
    .filter(
      (person) =>
        person &&
        ((person.discordId && config.allowedUserIds.has(person.discordId)) ||
          (person.slackId && slack?.allowedUserIds.has(person.slackId))),
    );
  const archivePerson = archivePeople.length === 1 ? archivePeople[0] : null;
  if (discordIdentity)
    archiveSources.set('discord', {
      botId: discordIdentity.userId,
      postFromWeb: (row, _author, text) =>
        discordApi.createMessage(row.ref.thread, {
          content: `${DISCORD_WEB_REPLY_LABEL}${text}`,
        }),
      rootAuthor: async (row) =>
        config.allowedChannelIds.has(row.ref.chat)
          ? ((await discordApi.rootAuthor?.(row.ref.chat, row.ref.thread)) ??
            null)
          : null,
      messages: async (row, before, limit) => {
        const page = await discordApi.history(row.ref.thread, {
          limit,
          ...(before ? { before } : {}),
        });
        return page.map((message) => {
          if (message.authorId === discordIdentity.userId) {
            const web = discordWebReply(message.content);
            if (web !== null) {
              return {
                ...message,
                authorId: archivePerson?.discordId ?? message.authorId,
                authorIsBot: false,
                content: web,
              };
            }
          }
          return message;
        });
      },
    });
  const archive = archivePerson
    ? new OwnerArchive(
        archivePerson.id,
        new Map([
          ...(archivePerson.discordId &&
          config.allowedUserIds.has(archivePerson.discordId)
            ? [['discord', archivePerson.discordId] as const]
            : []),
          ...(archivePerson.slackId &&
          slack?.allowedUserIds.has(archivePerson.slackId)
            ? [['slack', archivePerson.slackId] as const]
            : []),
        ]),
        archiveSources,
      )
    : undefined;
  const voice = new Voice({
    guildId: config.guildId,
    voiceGuildIds: config.voiceGuildIds,
    transcripts: config.voiceTranscripts,
    voices: config.voice.voices,
    realtime: config.voice.realtime,
    allowedUserIds: config.allowedUserIds,
    allowedChannelIds: config.allowedChannelIds,
    gateway: {
      send: async (payload) => {
        if (payload.op !== GatewayOpcodes.VoiceStateUpdate) return;
        const shards = await manager.getShardCount();
        await manager.send(
          Number((BigInt(payload.d.guild_id) >> 22n) % BigInt(shards)),
          payload,
        );
      },
    },
    clock: systemClock,
    log,
    post: (channelId, line) =>
      discordApi
        .createMessage(channelId, { content: subtext(line) })
        .then(() => {}),
    voiceChannelOf: (userId, guildId) =>
      discordApi.voiceChannelOf(guildId, userId),
    rootMessage: (channelId, content) =>
      discordApi.createMessage(channelId, { content }),
    openThread: (channelId, messageId, name) =>
      discordApi.createThread(channelId, messageId, name),
    member: async (userId, guildId) => {
      const found = await client.api.guilds.getMember(guildId, userId);
      const roles =
        guildId === config.guildId
          ? await guildRoles()
          : new Map<string, string>();
      return {
        name: found.nick ?? found.user.global_name ?? found.user.username,
        username: found.user.username,
        roles: found.roles
          .map((id) => roles.get(id))
          .filter((name): name is string => Boolean(name)),
      };
    },
    ownerName: (userId) => people?.onChannel('discord', userId)?.name ?? null,
  });
  let rolesOnce: Promise<Map<string, string>> | null = null;
  function guildRoles(): Promise<Map<string, string>> {
    rolesOnce ??= client.api.guilds
      .getRoles(config.guildId)
      .then((list) => new Map(list.map((role) => [role.id, role.name])))
      .catch(() => {
        rolesOnce = null;
        return new Map<string, string>();
      });
    return rolesOnce;
  }
  const speechEngine = new SpeechEngine({
    log,
    call: () => voice.engineCall(),
  });
  type SocketData =
    | ({ kind: 'voice' } & VoiceSocketData)
    | ({ kind: 'engine' } & SpeechEngineSocketData);
  const voiceSocket = voiceHandlers(voice);
  const engineSocket = speechEngineHandlers(speechEngine);
  const server = Bun.serve<SocketData>({
    port: config.port,
    maxRequestBodySize: 1_048_576,
    fetch: (request, server) => {
      const path = new URL(request.url).pathname;
      if (path === VOICE_PATH) {
        return server.upgrade(request, { data: { kind: 'voice', link: null } })
          ? undefined
          : new Response('upgrade required', { status: 426 });
      }
      if (path === SPEECH_ENGINE_PATH) {
        const why = refuseSpeechEngine(
          request.headers,
          config.voice.speechEngineKeySha256,
          Date.now(),
        );
        if (why) {
          log.warn('speech engine: refused', { why });
          return new Response('unauthorized', { status: 401 });
        }
        return server.upgrade(request, {
          data: { kind: 'engine', engine: null },
        })
          ? undefined
          : new Response('upgrade required', { status: 426 });
      }
      return routes.fetch(request);
    },
    websocket: {
      open(ws) {
        if (ws.data.kind === 'engine') engineSocket.open?.(ws as never);
        else voiceSocket.open?.(ws as never);
      },
      message(ws, data) {
        if (ws.data.kind === 'engine') engineSocket.message(ws as never, data);
        else voiceSocket.message(ws as never, data);
      },
      close(ws, code, reason) {
        if (ws.data.kind === 'engine')
          engineSocket.close?.(ws as never, code, reason);
        else voiceSocket.close?.(ws as never, code, reason);
      },
    },
  });
  const { bookmarkUrl } = config.web;
  const bookmarks = bookmarkUrl
    ? Bun.serve({
        port: 8082,
        fetch: (request) =>
          request.method === 'GET' || request.method === 'HEAD'
            ? Response.redirect(bookmarkUrl, 302)
            : new Response(null, {
                status: 405,
                headers: { allow: 'GET, HEAD' },
              }),
      })
    : null;
  const sessionUrl = bookmarkUrl
    ? (key: string) =>
        `${bookmarkUrl.replace(/\/$/, '')}/${encodeURIComponent(key)}`
    : undefined;
  const discord = discordListener({
    gateway: { client, manager, budget, leave },
    api: discordApi,
    commands: client.api.applicationCommands,
    voice,
    voices: config.voice.voices,
    guildId: config.guildId,
    voiceGuildIds: config.voiceGuildIds,
    ownerId: config.discordOwnerId,
    allowedUserIds: config.allowedUserIds,
    allowedChannelIds: config.allowedChannelIds,
    ...(sessionUrl ? { sessionUrl } : {}),
    clock: systemClock,
    log,
  });
  const crew = new Crew({
    config,
    clock: systemClock,
    log,
    metrics: lazyInstruments(),
    kube,
    database,
    channels: {
      discord: {
        ...discord,
        start: (threads) => {
          process.on('SIGINT', () => void shutdown('SIGINT'));
          process.on('SIGTERM', () => void shutdown('SIGTERM'));
          return discord.start(threads);
        },
      },
      slack: slack ? () => openSlack(slack) : null,
      web: people
        ? webSide({
            config: config.web,
            voice: config.voice.web,
            ...(archive ? { archive } : {}),
            people,
            clock: systemClock,
            log,
            metrics: lazyInstruments(),
          })
        : null,
    },
    routes,
    speechEngine,
    voice,
  });

  try {
    await crew.start();
  } catch (error) {
    exitOnConfigError(error);
    throw error;
  }
}

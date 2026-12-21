import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http2 from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTOR_STATE,
  decodeActor,
  decodeEgressPolicyMetadata,
  decodeListActorsResponse,
  decodeMetadata,
  encodeActorTemplate,
  encodeEgressPolicy,
  encodeMetadata,
  GOLDEN_SNAPSHOT_MODE_DISABLED,
  GRPC_STATUS,
  ProtoWriter,
  SNAPSHOT_FIDELITY_MEMORY,
  SubstrateApi,
  SubstrateApiError,
} from '../src/substrate-api.ts';

const dirs: string[] = [];
const servers: http2.Http2SecureServer[] = [];
const sessions: http2.ServerHttp2Session[] = [];
const clients: SubstrateApi[] = [];

afterEach(async () => {
  while (clients.length > 0) clients.pop()?.close();
  while (sessions.length > 0) sessions.pop()?.destroy();
  while (servers.length > 0) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeCerts() {
  const dir = mkdtempSync(join(tmpdir(), 'substrate-api-test-'));
  dirs.push(dir);
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    join(dir, 'ca.key'),
    '-out',
    join(dir, 'ca.crt'),
    '-subj',
    '/CN=test-ca',
    '-days',
    '1',
  ]);
  const ext = join(dir, 'san.cnf');
  writeFileSync(ext, 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync('openssl', [
    'req',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    join(dir, 'srv.key'),
    '-out',
    join(dir, 'srv.csr'),
    '-subj',
    '/CN=localhost',
  ]);
  execFileSync('openssl', [
    'x509',
    '-req',
    '-in',
    join(dir, 'srv.csr'),
    '-CA',
    join(dir, 'ca.crt'),
    '-CAkey',
    join(dir, 'ca.key'),
    '-CAcreateserial',
    '-out',
    join(dir, 'srv.crt'),
    '-days',
    '1',
    '-extfile',
    ext,
  ]);
  const tokenFile = join(dir, 'token');
  writeFileSync(tokenFile, 'test-jwt-token\n');
  return {
    dir,
    caFile: join(dir, 'ca.crt'),
    key: readFileSync(join(dir, 'srv.key')),
    cert: readFileSync(join(dir, 'srv.crt')),
    tokenFile,
  };
}

function frame(payload: Uint8Array): Buffer {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = 0;
  out.writeUInt32BE(payload.length, 1);
  Buffer.from(payload).copy(out, 5);
  return out;
}

describe('substrate-api protobuf and gRPC client', () => {
  test('encodes and decodes metadata, actors, templates, and egress policies', () => {
    const metaBytes = encodeMetadata({
      atespace: 'crew',
      name: 'actor-1',
      uid: 'uid-1',
      version: '9007199254740993',
    });
    expect(decodeMetadata(metaBytes)).toEqual({
      atespace: 'crew',
      name: 'actor-1',
      uid: 'uid-1',
      version: '9007199254740993',
    });

    const templateBytes = encodeActorTemplate({
      atespace: 'crew',
      name: 'tpl-abc',
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      containers: [
        {
          name: 'harness',
          image: 'ghcr.io/jonpulsifer/mate-sandbox:latest',
          command: ['/usr/bin/tini', '--', '/usr/local/bin/mate-hands'],
          env: [{ name: 'HOME', value: '/home/agent' }],
          wakeupProbe: { path: '/healthz', port: 8080, timeoutSeconds: 30 },
          volumeMounts: [{ name: 'workspace', mountPath: '/workspace' }],
          securityContext: { runAsUser: 1337, runAsGroup: 1337 },
          limits: { cpuMillicores: 2000, memoryBytes: 4 * 1024 ** 3 },
        },
      ],
      volumes: [{ name: 'workspace', durableDir: true }],
      snapshotConfig: {
        preferredFidelity: SNAPSHOT_FIDELITY_MEMORY,
        goldenSnapshotMode: GOLDEN_SNAPSHOT_MODE_DISABLED,
      },
      limits: { cpuMillicores: 2000, memoryBytes: 4 * 1024 ** 3 },
    });
    expect(templateBytes.length).toBeGreaterThan(50);

    const policyBytes = encodeEgressPolicy(
      [
        { kind: 'http', hostnames: ['*'], ports: { numbers: [80] } },
        {
          kind: 'tls_passthrough',
          hostnames: ['*'],
          ports: { numbers: [443] },
        },
      ],
      'crew',
    );
    expect(policyBytes.length).toBeGreaterThan(10);
    expect(decodeEgressPolicyMetadata(policyBytes)).toEqual({
      atespace: 'crew',
      name: 'default',
    });

    const actorBytes = new ProtoWriter()
      .message(1, encodeMetadata({ atespace: 'crew', name: 'a1', uid: 'u1' }))
      .message(
        5,
        new ProtoWriter()
          .varint(1, ACTOR_STATE.RUNNING)
          .message(
            2,
            new ProtoWriter()
              .string(1, 'ate-workers')
              .string(2, 'crew')
              .string(3, 'crew-pod-1')
              .string(4, 'pod-uid-1')
              .finish(),
          )
          .finish(),
      )
      .finish();
    expect(decodeActor(actorBytes)).toEqual({
      metadata: { atespace: 'crew', name: 'a1', uid: 'u1' },
      state: ACTOR_STATE.RUNNING,
      assignment: {
        workerNamespace: 'ate-workers',
        workerPool: 'crew',
        workerPod: 'crew-pod-1',
        workerPodUid: 'pod-uid-1',
      },
    });

    const listBytes = new ProtoWriter()
      .message(1, actorBytes)
      .string(2, 'page-2')
      .finish();
    const list = decodeListActorsResponse(listBytes);
    expect(list.actors).toHaveLength(1);
    expect(list.nextPageToken).toBe('page-2');
  });

  test('calls Control RPCs over TLS HTTP/2 with bearer auth and handles gRPC statuses', async () => {
    const certs = makeCerts();
    const seen: {
      path: string;
      auth: string | undefined;
      ct: string | undefined;
    }[] = [];
    let listCalls = 0;

    const server = http2.createSecureServer({
      key: certs.key,
      cert: certs.cert,
    });
    server.on('session', (session) => {
      sessions.push(session);
    });
    server.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
      const path = String(headers[':path'] ?? '');
      seen.push({
        path,
        auth: headers.authorization as string | undefined,
        ct: headers['content-type'] as string | undefined,
      });
      stream.on('end', () => {
        if (path.endsWith('/CreateAtespace')) {
          stream.respond(
            {
              ':status': 200,
              'content-type': 'application/grpc',
              'grpc-status': String(GRPC_STATUS.ALREADY_EXISTS),
              'grpc-message': 'already%20exists',
            },
            { endStream: true },
          );
          return;
        }
        if (path.endsWith('/GetActor')) {
          stream.respond(
            {
              ':status': 200,
              'content-type': 'application/grpc',
              'grpc-status': String(GRPC_STATUS.NOT_FOUND),
              'grpc-message': 'missing',
            },
            { endStream: true },
          );
          return;
        }
        if (path.endsWith('/ListActors')) {
          listCalls += 1;
          const actor = new ProtoWriter()
            .message(
              1,
              encodeMetadata({
                atespace: 'crew',
                name: listCalls === 1 ? 'a1' : 'a2',
              }),
            )
            .finish();
          const body = new ProtoWriter()
            .message(1, actor)
            .string(2, listCalls === 1 ? 'next' : undefined)
            .finish();
          stream.respond(
            { ':status': 200, 'content-type': 'application/grpc' },
            { waitForTrailers: true },
          );
          stream.write(frame(body));
          stream.on('wantTrailers', () => {
            stream.sendTrailers({ 'grpc-status': '0' });
          });
          stream.end();
          return;
        }
        stream.respond(
          {
            ':status': 200,
            'content-type': 'application/grpc',
            'grpc-status': String(GRPC_STATUS.PERMISSION_DENIED),
            'grpc-message': 'denied',
          },
          { endStream: true },
        );
      });
      stream.resume();
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const api = new SubstrateApi({
      apiUrl: `https://127.0.0.1:${port}`,
      caFile: certs.caFile,
      tokenFile: certs.tokenFile,
      timeoutMs: 3_000,
    });
    clients.push(api);

    await api.ensureAtespace('crew');
    expect(await api.getActor('crew', 'missing')).toBeNull();
    const actors = await api.listActors('crew');
    expect(actors.map((a) => a.metadata.name)).toEqual(['a1', 'a2']);
    await expect(
      api.createActor({ atespace: 'crew', name: 'x', template: 'tpl' }),
    ).rejects.toThrow(SubstrateApiError);

    expect(seen[0]).toEqual({
      path: '/substrate.ateapi.v1.Control/CreateAtespace',
      auth: 'Bearer test-jwt-token',
      ct: 'application/grpc',
    });
  });
});

import { describe, expect, test } from 'bun:test';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import {
  readBrainConfig,
  readConfig,
  readSandboxConfig,
} from '../src/config.ts';
import { TTL_MS } from '../src/lease.ts';

const catalogSol = openaiCodexProvider()
  .getModels()
  .map((model) => model.id)
  .filter((id) => /^gpt-\d+(?:\.\d+)*-sol$/.test(id))
  .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
const expectedSol = `openai-codex/${catalogSol[0]}`;

const minimal = {
  DISCORD_TOKEN: 'token',
  MATE_GUILD_ID: '1509024936717455381',
  MATE_ALLOWED_USER_IDS: '308072071949320204',
  MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532, 1509024937422356533',
  MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
};

describe('config from the environment', () => {
  test('applies the contract defaults', () => {
    const config = readConfig(minimal);
    expect(config.quietMs).toBe(30 * 60_000);
    expect(config.maxConcurrent).toBeNull();
    expect(config.maxSandboxes).toBeNull();
    expect(config.port).toBe(8080);
    expect([...config.allowedChannelIds]).toEqual([
      '1509024937422356532',
      '1509024937422356533',
    ]);
  });

  test('ignores retired turn settings even when their values are invalid', () => {
    const config = readConfig({
      ...minimal,
      MATE_MAX_TURNS_PER_THREAD: '0',
      MATE_MAX_TURNS_PER_DAY: 'invalid',
    });
    expect(config).not.toHaveProperty('maxTurnsPerThread');
    expect(config).not.toHaveProperty('maxTurnsPerDay');
  });

  test('refuses a missing token, an empty allowlist, and a non-snowflake id', () => {
    expect(() => readConfig({ ...minimal, DISCORD_TOKEN: '' })).toThrow(
      'DISCORD_TOKEN is required',
    );
    expect(() =>
      readConfig({ ...minimal, MATE_ALLOWED_USER_IDS: ' , ' }),
    ).toThrow('MATE_ALLOWED_USER_IDS is empty');
    expect(() =>
      readConfig({ ...minimal, MATE_ALLOWED_CHANNEL_IDS: 'general' }),
    ).toThrow('non-snowflake');
  });

  test('the voice lane has its own model, thinking off, and takes the engine key as a hex hash', () => {
    const voice = readConfig(minimal).voice;
    expect(voice).toEqual({
      model: 'openai-codex/gpt-6-luna',
      thinking: 'off',
      timeoutMs: 20_000,
      fillerMs: 1_200,
      speechEngineKeySha256: null,
      voices: [],
      realtime: null,
      web: null,
    });
    expect(
      readConfig({
        ...minimal,
        MATE_VOICE_MODEL: 'faux/fast',
        MATE_VOICE_THINKING: 'low',
        MATE_VOICE_FILLER_MS: '0',
        MATE_SPEECH_ENGINE_KEY_SHA256: `${'AB'.repeat(32)} `,
      }).voice,
    ).toMatchObject({
      model: 'faux/fast',
      thinking: 'low',
      fillerMs: 0,
      speechEngineKeySha256: 'ab'.repeat(32),
    });
    expect(() =>
      readConfig({ ...minimal, MATE_SPEECH_ENGINE_KEY_SHA256: 'not-hex' }),
    ).toThrow('MATE_SPEECH_ENGINE_KEY_SHA256');
    expect(() =>
      readConfig({ ...minimal, MATE_VOICE_FILLER_MS: '-1' }),
    ).toThrow('MATE_VOICE_FILLER_MS');
  });

  test('browser calls are off without the ElevenLabs key file, and need a default voice with it', () => {
    const key = { ...minimal, MATE_ELEVENLABS_KEY_FILE: '/run/key' };
    expect(() => readConfig(key)).toThrow('MATE_WEB_VOICE_ID is required');
    expect(
      readConfig({ ...key, MATE_WEB_VOICE_ID: 'B3MaEpg3jVTwjxbDmLJE' }).voice
        .web,
    ).toEqual({
      api: 'https://api.elevenlabs.io',
      keyFile: '/run/key',
      voiceId: 'B3MaEpg3jVTwjxbDmLJE',
      voices: [],
      ttsModel: 'eleven_v4_turbo',
      connectTimeoutMs: 10_000,
      scribeRedialCap: 5,
      idleMs: 300_000,
      realtime: null,
    });
    expect(() =>
      readConfig({ ...key, MATE_WEB_VOICE_ID: 'no spaces' }),
    ).toThrow('MATE_WEB_VOICE_ID must be a voice id');
    expect(() =>
      readConfig({
        ...key,
        MATE_WEB_VOICE_ID: 'B3MaEpg3jVTwjxbDmLJE',
        MATE_ELEVENLABS_API: 'http://api.test',
      }),
    ).toThrow('MATE_ELEVENLABS_API');
  });

  test('reads and validates MATE_VOICES for web and discord voice switching', () => {
    const env = {
      ...minimal,
      MATE_ELEVENLABS_KEY_FILE: '/run/key',
      MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
      MATE_VOICES:
        'pvc:PVC=WxSn1mAg3IRQM6KmJoAQ,spuds:Spuds Oxley=NOpBlnGInO9m6vDvFkFC,vector:Vector=NoiYxL9g25M4orC8Q0ls',
    };
    const voice = readConfig(env).voice;
    expect(voice.voices).toEqual([
      { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
      { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
      { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
    ]);
    expect(voice.web?.voices).toEqual(voice.voices);
    expect(() =>
      readConfig({
        ...env,
        MATE_VOICES: 'spuds:Spuds Oxley=not-valid',
      }),
    ).toThrow('MATE_VOICES:');
  });

  test('validates ElevenLabs Realtime voice config when flagged on', () => {
    const base = {
      ...minimal,
      MATE_ELEVENLABS_KEY_FILE: '/run/key',
      MATE_WEB_VOICE_ID: 'DefaultVoice0001',
    };
    const enabled = readConfig({
      ...base,
      MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
    }).voice;
    expect(enabled.realtime).toEqual({
      api: 'https://api.elevenlabs.io',
      keyFile: '/run/key',
      model: 'eleven_realtime_v1_max',
      voiceId: 'DefaultVoice0001',
      voices: [],
      connectTimeoutMs: 10_000,
      maxDurationSecs: 3_600,
    });
    expect(enabled.web?.realtime).toEqual({
      model: 'eleven_realtime_v1_max',
      maxDurationSecs: 3_600,
    });
    expect(
      readConfig({
        ...base,
        MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_mini',
        MATE_DISCORD_VOICE_ID: 'DiscordVoice0001',
        MATE_VOICE_REALTIME_MAX_DURATION_SECS: '1200',
      }).voice.realtime,
    ).toMatchObject({
      model: 'eleven_realtime_v1_mini',
      voiceId: 'DiscordVoice0001',
      maxDurationSecs: 1_200,
    });
    expect(() =>
      readConfig({ ...base, MATE_VOICE_REALTIME_MODEL: 'gpt-realtime' }),
    ).toThrow('MATE_VOICE_REALTIME_MODEL');
    expect(() =>
      readConfig({
        ...minimal,
        MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      }),
    ).toThrow('MATE_ELEVENLABS_KEY_FILE');
    expect(() =>
      readConfig({
        ...base,
        MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
        MATE_VOICE_REALTIME_MAX_DURATION_SECS: '9000',
      }),
    ).toThrow('MATE_VOICE_REALTIME_MAX_DURATION_SECS');
  });

  test('refuses a non-positive number', () => {
    expect(() => readConfig({ ...minimal, MATE_QUIET_MINUTES: '0' })).toThrow(
      'MATE_QUIET_MINUTES',
    );
    expect(() =>
      readConfig({ ...minimal, MATE_MAX_CONCURRENT: 'three' }),
    ).toThrow('MATE_MAX_CONCURRENT');
    expect(() => readConfig({ ...minimal, MATE_MAX_SANDBOXES: '0' })).toThrow(
      'MATE_MAX_SANDBOXES',
    );
  });

  test('the sandbox cap is its own knob, apart from the running turns', () => {
    const config = readConfig({
      ...minimal,
      MATE_MAX_CONCURRENT: '4',
      MATE_MAX_SANDBOXES: '1',
    });
    expect(config.maxConcurrent).toBe(4);
    expect(config.maxSandboxes).toBe(1);
  });

  test('the sandbox runtimes and the checkout mirror come from the environment', () => {
    const config = readConfig({
      ...minimal,
      MATE_SANDBOX_RUNTIME_CLASSES: 'kata-clh, gvisor,kata-clh',
      MATE_CHECKOUT_MIRROR:
        'git' + '://mate-git-mirror.mate.svc.cluster.local/infra.git',
    });
    expect(config.sandbox.runtimeClasses).toEqual(['kata-clh', 'gvisor']);
    expect(config.sandbox.checkoutMirror).toBe(
      'git' + '://mate-git-mirror.mate.svc.cluster.local/infra.git',
    );
    expect(() =>
      readConfig({ ...minimal, MATE_SANDBOX_RUNTIME_CLASSES: 'Kata_CLH' }),
    ).toThrow('non-RuntimeClass name');
    expect(() =>
      readConfig({ ...minimal, MATE_CHECKOUT_MIRROR: 'file:///srv/infra' }),
    ).toThrow('MATE_CHECKOUT_MIRROR');
  });

  test('opts in to operator Actions writes through the environment', () => {
    expect(
      readSandboxConfig({
        ...minimal,
        MATE_GITHUB_OPERATOR_ACTIONS_WRITE: 'true',
      }).githubCheckoutActionsWrite,
    ).toBe(true);
  });

  test('needs a harness image and takes the sandbox defaults', () => {
    expect(() =>
      readConfig({ ...minimal, MATE_SANDBOX_IMAGE_FILE: ' ' }),
    ).toThrow('MATE_SANDBOX_IMAGE_FILE is required');
    const { sandbox, brain, githubApp, sshKeyFile, talosconfigFile } =
      readConfig(minimal);
    expect({ sandbox, brain, githubApp, sshKeyFile, talosconfigFile }).toEqual({
      sandbox: {
        backend: 'kube',
        imageFile: '/var/run/mate/sandbox-image/image',
        runtimeClasses: [],
        nodeLabel: null,
        namespace: null,
        checkoutRepo: 'https://github.com/jonpulsifer/infra',
        checkoutRef: 'main',
        checkoutMirror: null,
        turnTimeoutMs: 45 * 60_000,
        spares: 0,
        vault: null,
        github: false,
        crewBrokerShadow: false,
        githubCheckoutActionsWrite: false,
        kubeServiceAccount: null,
        kubeReaderServiceAccount: null,
        kubeContext: 'cluster',
        kubePeers: [],
        labJump: 'capsule.lolwtf.ca',
        kthx: {
          origin: null,
          gcp: null,
        },
        switchboard: null,
        snapshots: {
          storageClass: null,
          homeSize: '5Gi',
          workspaceSize: '15Gi',
          suspendTimeoutMinutes: 30,
          maxSuspendMinutes: 1440,
          retentionDays: 30,
          maxSnapshotsPerThread: 10,
          maxArchiveBytes: 256 * 1024 * 1024,
          s3: null,
        },
        cache: {
          npmRegistry: null,
          turboApi: null,
          turboReadOnlyApi: null,
          turboTeam: 'infra',
          turboToken: 'crew-local',
          testDatabaseUrl: null,
        },
      },
      brain: {
        model: expectedSol,
        thinking: 'medium',
        fallbackModel: 'aperture/gpt-6-luna',
        fallbackThinking: null,
        chatModel: 'openai-codex/gpt-6-luna',
        databaseUrl: null,
        databaseCaFile: '/var/run/mate/db-ca/ca.crt',
        mcp: null,
        mcpServers: {
          weatherUrl: null,
          kthxUrl: null,
          kthxTokenFile: null,
        },
        profileRoot: null,
        sessionRetentionDays: 0,
      },
      githubApp: null,
      sshKeyFile: null,
      talosconfigFile: null,
    });
    expect(() => readConfig({ ...minimal, MATE_TURN_MINUTES: '0' })).toThrow(
      'MATE_TURN_MINUTES',
    );
    expect(() =>
      readConfig({ ...minimal, MATE_TURN_MINUTES: String(TTL_MS / 60_000) }),
    ).toThrow('must be under the sandbox TTL');
  });

  test('read-only profiles get a cluster account only once one is named, and never the admin', () => {
    const admin = { ...minimal, MATE_SANDBOX_KUBE_SA: 'mate-sandbox-admin' };
    expect(readSandboxConfig(admin).kubeReaderServiceAccount).toBeNull();
    expect(
      readSandboxConfig({ ...admin, MATE_SANDBOX_KUBE_READER_SA: ' ' })
        .kubeReaderServiceAccount,
    ).toBeNull();
    expect(
      readSandboxConfig({
        ...admin,
        MATE_SANDBOX_KUBE_READER_SA: ' mate-sandbox-reader ',
      }),
    ).toMatchObject({
      kubeServiceAccount: 'mate-sandbox-admin',
      kubeReaderServiceAccount: 'mate-sandbox-reader',
    });
    expect(() =>
      readSandboxConfig({
        ...admin,
        MATE_SANDBOX_KUBE_READER_SA: 'mate-sandbox-admin',
      }),
    ).toThrow(
      'MATE_SANDBOX_KUBE_READER_SA must differ from MATE_SANDBOX_KUBE_SA',
    );
  });

  test('reads snapshot PVC and S3 settings and validates storage quantities', () => {
    const configured = readSandboxConfig({
      ...minimal,
      MATE_SANDBOX_STORAGE_CLASS: 'local-path',
      MATE_SANDBOX_HOME_SIZE: '4Gi',
      MATE_SANDBOX_WORKSPACE_SIZE: '20Gi',
      MATE_SNAPSHOT_SUSPEND_MINUTES: '10',
      MATE_SNAPSHOT_MAX_SUSPEND_MINUTES: '720',
      MATE_SNAPSHOT_RETENTION_DAYS: '14',
      MATE_SNAPSHOT_MAX_PER_THREAD: '5',
      MATE_SNAPSHOT_MAX_ARCHIVE_MB: '128',
      MATE_SNAPSHOT_S3_ENDPOINT: 'http://oldschool.lolwtf.ca:3900/',
      MATE_SNAPSHOT_S3_BUCKET: 'crew-snapshots',
      MATE_SNAPSHOT_S3_REGION: 'garage',
      MATE_SNAPSHOT_S3_ACCESS_KEY_ID: 'ak',
      MATE_SNAPSHOT_S3_SECRET_ACCESS_KEY: 'sk',
    });
    expect(configured.snapshots).toEqual({
      storageClass: 'local-path',
      homeSize: '4Gi',
      workspaceSize: '20Gi',
      suspendTimeoutMinutes: 10,
      maxSuspendMinutes: 720,
      retentionDays: 14,
      maxSnapshotsPerThread: 5,
      maxArchiveBytes: 128 * 1024 * 1024,
      s3: {
        endpoint: 'http://oldschool.lolwtf.ca:3900',
        bucket: 'crew-snapshots',
        region: 'garage',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      },
    });
    expect(() =>
      readSandboxConfig({ ...minimal, MATE_SANDBOX_HOME_SIZE: 'invalid' }),
    ).toThrow('MATE_SANDBOX_HOME_SIZE');
  });

  test('reads sandbox cache and test database settings and rejects invalid URLs', () => {
    const configured = readSandboxConfig({
      ...minimal,
      MATE_SANDBOX_NPM_REGISTRY:
        'http://mate-npm-cache.mate.svc.cluster.local:4873/',
      MATE_SANDBOX_TURBO_API:
        'http://mate-turbo-cache.mate.svc.cluster.local:3000/',
      MATE_SANDBOX_TURBO_RO_API:
        'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001/',
      MATE_SANDBOX_TURBO_TEAM: 'homelab',
      MATE_SANDBOX_TURBO_TOKEN: 'tok',
      MATE_SANDBOX_TEST_DATABASE_URL:
        'postgres://postgres:postgres@mate-test-db.mate.svc.cluster.local:5432/spindrift',
    });
    expect(configured.cache).toEqual({
      npmRegistry: 'http://mate-npm-cache.mate.svc.cluster.local:4873',
      turboApi: 'http://mate-turbo-cache.mate.svc.cluster.local:3000',
      turboReadOnlyApi:
        'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001',
      turboTeam: 'homelab',
      turboToken: 'tok',
      testDatabaseUrl:
        'postgres://postgres:postgres@mate-test-db.mate.svc.cluster.local:5432/spindrift',
    });
    expect(() =>
      readSandboxConfig({
        ...minimal,
        MATE_SANDBOX_NPM_REGISTRY: 'ftp://bad.example',
      }),
    ).toThrow('MATE_SANDBOX_NPM_REGISTRY');
    expect(() =>
      readSandboxConfig({
        ...minimal,
        MATE_SANDBOX_TEST_DATABASE_URL: 'http://not-postgres:5432',
      }),
    ).toThrow('MATE_SANDBOX_TEST_DATABASE_URL');
  });

  test('the Anchor network is reached through capsule unless another host is named, and only a host name', () => {
    expect(readSandboxConfig(minimal).labJump).toBe('capsule.lolwtf.ca');
    expect(
      readSandboxConfig({
        ...minimal,
        MATE_SANDBOX_LAB_JUMP: ' spore.lolwtf.ca ',
      }).labJump,
    ).toBe('spore.lolwtf.ca');
    for (const bad of [
      'root@spore',
      'spore:2222',
      'spore\n  ProxyCommand x',
      '-oFoo',
    ]) {
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_SANDBOX_LAB_JUMP: bad }),
      ).toThrow('MATE_SANDBOX_LAB_JUMP is not a host name');
    }
  });

  test('sandboxes take a node label as key=value, and refuse any other shape', () => {
    expect(readSandboxConfig(minimal).nodeLabel).toBeNull();
    expect(
      readSandboxConfig({
        ...minimal,
        MATE_SANDBOX_NODE_LABEL: ' lolwtf.ca/sandbox=true ',
      }).nodeLabel,
    ).toEqual({ key: 'lolwtf.ca/sandbox', value: 'true' });
    for (const bad of ['sandbox', 'sandbox=', '=true', 'a b=c', 'k=v=w']) {
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_SANDBOX_NODE_LABEL: bad }),
      ).toThrow('MATE_SANDBOX_NODE_LABEL is not a key=value node label');
    }
  });

  test('a talosconfig is read only once a file is named, outside the sandbox config', () => {
    expect(readConfig(minimal).talosconfigFile).toBeNull();
    expect(
      readConfig({
        ...minimal,
        MATE_TALOSCONFIG_FILE: ' /var/run/mate/talos/config ',
      }).talosconfigFile,
    ).toBe('/var/run/mate/talos/config');
    expect(
      Object.keys(readSandboxConfig(minimal)).some((key) => /talos/i.test(key)),
    ).toBe(false);
  });

  test('a sandbox reaches its vault only once a Secret names one', () => {
    expect(readSandboxConfig(minimal).vault).toBeNull();
    expect(
      readSandboxConfig({ ...minimal, MATE_CONNECT_SECRET: 'mate-onepassword' })
        .vault,
    ).toEqual({
      connectHost:
        'http://onepassword-connect.external-secrets.svc.cluster.local:8080',
      connectSecret: 'mate-onepassword',
    });
  });

  test('a sandbox can ring the owner only once a switchboard URL is set', () => {
    expect(readSandboxConfig(minimal).switchboard).toBeNull();
    expect(
      readSandboxConfig({ ...minimal, MATE_SWITCHBOARD_SECRET: 'ring' })
        .switchboard,
    ).toBeNull();
    expect(
      readSandboxConfig({
        ...minimal,
        MATE_SWITCHBOARD_URL:
          ' http://switchboard.elevenlabs.svc.cluster.local:8080 ',
      }).switchboard,
    ).toEqual({
      url: 'http://switchboard.elevenlabs.svc.cluster.local:8080',
      secret: 'mate-switchboard',
    });
    expect(
      readSandboxConfig({
        ...minimal,
        MATE_SWITCHBOARD_URL: 'http://switchboard:8080',
        MATE_SWITCHBOARD_SECRET: 'ring',
      }).switchboard,
    ).toEqual({ url: 'http://switchboard:8080', secret: 'ring' });
  });

  test('the GitHub App is off until an id is set, and is never on the sandbox config', () => {
    expect(readConfig(minimal).githubApp).toBeNull();
    expect(readSandboxConfig(minimal).github).toBe(false);

    expect(
      readConfig({ ...minimal, MATE_GITHUB_APP_ID: '334190' }).githubApp,
    ).toEqual({
      appId: '334190',
      keyFile: '/var/run/mate/github-app/private-key',
      owner: 'jonpulsifer',
      repo: 'infra',
    });
    expect(
      readSandboxConfig({ ...minimal, MATE_GITHUB_APP_ID: '334190' }).github,
    ).toBe(true);
    expect(
      Object.keys(
        readSandboxConfig({ ...minimal, MATE_GITHUB_APP_ID: '334190' }),
      ).some((key) => /key|app/i.test(key)),
    ).toBe(false);

    expect(() =>
      readConfig({
        ...minimal,
        MATE_GITHUB_APP_ID: '334190',
        MATE_TURN_MINUTES: '55',
      }),
    ).toThrow('while a GitHub App is configured');
  });

  test('a stale extra repository setting cannot extend the checkout', () => {
    const env = { ...minimal, MATE_GITHUB_APP_ID: '334190' };
    expect(
      readConfig({ ...env, MATE_GITHUB_EXTRA_REPOS: 'wishlist' }).githubApp,
    ).toEqual(readConfig(env).githubApp);
  });

  test('kthx is two independent halves, each off until its URL is set', () => {
    const url = 'http://agentgateway.agentgateway.svc.cluster.local:3000/mcp';
    const halves = (env: Record<string, string>) => {
      const config = readConfig(env);
      return { cli: config.sandbox.kthx, mcp: config.brain.mcp };
    };
    expect(halves(minimal)).toEqual({
      cli: { origin: null, gcp: null },
      mcp: null,
    });

    expect(
      halves({
        ...minimal,
        MATE_KTHX_ORIGIN: ' https://kthx.example.test/// ',
      }),
    ).toEqual({
      cli: { origin: 'https://kthx.example.test', gcp: null },
      mcp: null,
    });

    expect(
      halves({
        ...minimal,
        MATE_KTHX_API_URL: ' https://kthx.example.test/// ',
      }).cli,
    ).toEqual({
      origin: null,
      apiUrl: 'https://kthx.example.test',
      gcp: null,
    });

    expect(
      halves({
        ...minimal,
        MATE_KTHX_ORIGIN: 'https://kthx.example.test',
        MATE_KTHX_INTERNAL_URL: 'http://kthx.kthx.svc.cluster.local:8080',
      }).cli,
    ).toEqual({
      origin: 'https://kthx.example.test',
      apiUrl: 'https://kthx.example.test',
      gcp: null,
    });

    expect(
      halves({ ...minimal, MATE_KTHX_GCP_AUDIENCE: ' //iam/pool/provider ' })
        .cli.gcp,
    ).toEqual({
      audience: '//iam/pool/provider',
      serviceAccount: 'mate-sandbox-kthx',
      credentialsConfigMap: 'mate-kthx-gcp',
    });
    expect(
      halves({
        ...minimal,
        MATE_KTHX_GCP_AUDIENCE: '//iam/pool/provider',
        MATE_KTHX_GCP_SERVICE_ACCOUNT: 'other-sa',
        MATE_KTHX_GCP_CONFIGMAP: 'other-cm',
      }).cli.gcp,
    ).toEqual({
      audience: '//iam/pool/provider',
      serviceAccount: 'other-sa',
      credentialsConfigMap: 'other-cm',
    });

    expect(
      halves({
        ...minimal,
        MATE_MCP_URL: url,
        MATE_MCP_TOKEN_FILE: '/var/run/mate/mcp-token/token',
      }),
    ).toEqual({
      cli: { origin: null, gcp: null },
      mcp: { url, tokenFile: '/var/run/mate/mcp-token/token' },
    });

    for (const bad of ['kthx.example.test', 'ftp://kthx.example.test', ':']) {
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_KTHX_ORIGIN: bad }),
      ).toThrow('MATE_KTHX_ORIGIN must be an http(s) URL');
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_KTHX_API_URL: bad }),
      ).toThrow('MATE_KTHX_API_URL must be an http(s) URL');
      expect(() => readConfig({ ...minimal, MATE_MCP_URL: bad })).toThrow(
        'MATE_MCP_URL must be an http(s) URL',
      );
    }
  });

  test('keeps no warm spares unless a number is given', () => {
    const spares = (env: Record<string, string>) =>
      readConfig(env).sandbox.spares;
    expect(spares(minimal)).toBe(0);
    expect(spares({ ...minimal, MATE_SPARES: '1' })).toBe(1);
    expect(spares({ ...minimal, MATE_SPARES: '0' })).toBe(0);
    expect(() => readConfig({ ...minimal, MATE_SPARES: '-1' })).toThrow(
      'MATE_SPARES',
    );
  });

  test('the model is provider/model, and the newest catalog Sol unless told otherwise', () => {
    expect(catalogSol.length).toBeGreaterThan(0);
    expect(readBrainConfig({}).model).toBe(expectedSol);
    expect(
      readBrainConfig({ MATE_MODEL: ' openai-codex/gpt-6-luna ' }).model,
    ).toBe('openai-codex/gpt-6-luna');
    for (const bad of ['gpt-6-luna', '/luna', 'aperture/', 'a b/c']) {
      expect(() => readBrainConfig({ MATE_MODEL: bad })).toThrow(
        'MATE_MODEL must be provider/model',
      );
    }
  });

  test('the fallback is gpt-6-luna unless told otherwise, and none turns it off', () => {
    expect(readBrainConfig({}).fallbackModel).toBe('aperture/gpt-6-luna');
    expect(
      readBrainConfig({ MATE_FALLBACK_MODEL: ' openai-codex/gpt-6-luna ' })
        .fallbackModel,
    ).toBe('openai-codex/gpt-6-luna');
    expect(
      readBrainConfig({
        MATE_MODEL: 'aperture/gpt-6-luna',
        MATE_FALLBACK_MODEL: 'none',
      }).fallbackModel,
    ).toBeNull();
    for (const bad of ['gpt-6-luna', 'aperture/', 'None']) {
      expect(() => readBrainConfig({ MATE_FALLBACK_MODEL: bad })).toThrow(
        'MATE_FALLBACK_MODEL must be provider/model',
      );
    }
  });

  test('the fallback must differ from the model', () => {
    expect(() =>
      readBrainConfig({ MATE_MODEL: 'aperture/gpt-6-luna' }),
    ).toThrow('MATE_FALLBACK_MODEL must differ from MATE_MODEL');
  });

  test("the fallback's thinking level is one of pi's, or unset", () => {
    expect(readBrainConfig({}).fallbackThinking).toBeNull();
    expect(
      readBrainConfig({ MATE_FALLBACK_THINKING: 'low' }).fallbackThinking,
    ).toBe('low');
    expect(() => readBrainConfig({ MATE_FALLBACK_THINKING: 'loud' })).toThrow(
      'MATE_FALLBACK_THINKING must be one of',
    );
  });

  test("the thinking level is one of pi's, medium unless told otherwise", () => {
    expect(readBrainConfig({}).thinking).toBe('medium');
    expect(readBrainConfig({ MATE_THINKING: 'xhigh' }).thinking).toBe('xhigh');
    expect(() => readBrainConfig({ MATE_THINKING: 'loud' })).toThrow(
      'MATE_THINKING must be one of',
    );
  });

  test('a setting that moved into mate names its replacement', () => {
    expect(() =>
      readConfig({ ...minimal, MATE_SANDBOX_MODEL: 'aperture/x' }),
    ).toThrow('MATE_SANDBOX_MODEL is no longer read; set MATE_MODEL');
    expect(() => readBrainConfig({ MATE_SANDBOX_MODEL: 'x/y' })).toThrow(
      'MATE_MODEL',
    );
  });

  test('without a database URL mate boots with the store down', () => {
    expect(readConfig(minimal).brain.databaseUrl).toBeNull();
    const on = readConfig({
      ...minimal,
      DATABASE_URL: ' postgresql://app@mate-db-rw.mate:5432/app ',
      MATE_DB_CA_FILE: '/etc/ca.crt',
    });
    expect(on.brain).toMatchObject({
      databaseUrl: 'postgresql://app@mate-db-rw.mate:5432/app',
      databaseCaFile: '/etc/ca.crt',
    });
  });

  test('reads direct MCP URLs, sandboxd backend, remote hosts, and webhook token', () => {
    const url = 'http://weather.weather.svc.cluster.local:8080/mcp';
    expect(readBrainConfig({}).mcp).toBeNull();
    expect(
      readSandboxConfig({
        MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
        MATE_SANDBOXES: 'sandboxd',
      }).backend,
    ).toBe('sandboxd');
    expect(
      readSandboxConfig({
        MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
        MATE_SANDBOXES: 'kube',
      }).backend,
    ).toBe('kube');
    expect(() =>
      readSandboxConfig({
        MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
        MATE_SANDBOXES: 'docker',
      }),
    ).toThrow('MATE_SANDBOXES');
    expect(
      readBrainConfig({
        MATE_MCP_WEATHER_URL:
          'http://weather.weather.svc.cluster.local:8080/mcp',
        MATE_MCP_KTHX_URL: 'http://crew-web.crew.svc.cluster.local:3000/mcp',
        MATE_MCP_KTHX_TOKEN_FILE: '/var/run/secrets/kthx-token',
      }).mcpServers,
    ).toEqual({
      weatherUrl: 'http://weather.weather.svc.cluster.local:8080/mcp',
      kthxUrl: 'http://crew-web.crew.svc.cluster.local:3000/mcp',
      kthxTokenFile: '/var/run/secrets/kthx-token',
    });
    const parsed = readConfig({
      ...minimal,
      MATE_SANDBOXD_HOSTS: JSON.stringify([
        { name: 'forge', host: '100.64.0.10', restPort: 8080, grpcPort: 9090 },
      ]),
      MATE_TEAM_WEBHOOK_TOKEN: 'hook-secret',
    });
    expect(parsed.remoteHosts).toEqual([
      { name: 'forge', host: '100.64.0.10', restPort: 8080, grpcPort: 9090 },
    ]);
    expect(parsed.teamWebhookToken).toBe('hook-secret');
    expect(readBrainConfig({ MATE_MCP_URL: url }).mcp).toEqual({
      url,
      tokenFile: null,
    });
    expect(
      readBrainConfig({
        MATE_MCP_URL: url,
        MATE_MCP_TOKEN_FILE: ' /var/run/mate/mcp-token/token ',
      }).mcp,
    ).toEqual({
      url,
      tokenFile: '/var/run/mate/mcp-token/token',
    });
    expect(() => readBrainConfig({ MATE_MCP_URL: 'spindrift' })).toThrow(
      'MATE_MCP_URL must be an http(s) URL',
    );
  });

  test('sessions are kept for good unless a retention is set', () => {
    expect(readBrainConfig({}).sessionRetentionDays).toBe(0);
    expect(
      readBrainConfig({ MATE_SESSION_RETENTION_DAYS: '30' })
        .sessionRetentionDays,
    ).toBe(30);
    expect(() =>
      readBrainConfig({ MATE_SESSION_RETENTION_DAYS: '-1' }),
    ).toThrow('MATE_SESSION_RETENTION_DAYS');
  });

  test('the obsolete key path is ignored', () => {
    expect(
      readBrainConfig({
        MATE_PROFILE_DIR: '/app',
        MATE_MODEL_KEY_FILE: '/run/key',
      }),
    ).toEqual(readBrainConfig({ MATE_PROFILE_DIR: '/app' }));
  });
});

describe('web and optional services', () => {
  test('leaves the web channel off without a people file and reads MATE_PROXY_* config', () => {
    const off = readConfig(minimal);
    expect(off.web).toEqual({
      port: 8081,
      peopleFile: null,
      memberDomains: ['pulsifer.ca'],
    });
    const on = readConfig({
      ...minimal,
      MATE_OWNER_LOGIN: ' Owner@Example.test ',
      MATE_WEB_PORT: '9091',
      MATE_PEOPLE_FILE: ' /var/run/mate/people/people.json ',
      MATE_PROXY_ISSUER: ' https://oidc.example.test/offsite/ ',
      MATE_PROXY_JWKS_FILE: ' /var/run/secrets/mate-jwks/jwks.json ',
    });
    expect(on.web).toEqual({
      ownerLogin: 'owner@example.test',
      port: 9091,
      peopleFile: '/var/run/mate/people/people.json',
      memberDomains: ['pulsifer.ca'],
      proxyAuth: {
        issuer: 'https://oidc.example.test/offsite',
        audience: 'mate',
        subject: 'system:serviceaccount:kthx-engine:kthx-engine',
        jwksFile: '/var/run/secrets/mate-jwks/jwks.json',
      },
    });
  });

  test('leetify is optional and validates MATE_LEETIFY_API as https when enabled', () => {
    expect(readConfig(minimal).leetify).toBeNull();
    expect(
      readConfig({
        ...minimal,
        MATE_LEETIFY_KEY_FILE: ' /var/run/mate/leetify/key ',
      }).leetify,
    ).toEqual({
      api: 'https://api-public.cs-prod.leetify.com',
      keyFile: '/var/run/mate/leetify/key',
    });
    expect(() =>
      readConfig({
        ...minimal,
        MATE_LEETIFY_KEY_FILE: '/var/run/mate/leetify/key',
        MATE_LEETIFY_API: 'http://insecure.local',
      }),
    ).toThrow('MATE_LEETIFY_API must be an https URL');
  });

  test('accepts CREW_* env vars as aliases with precedence over MATE_*', () => {
    const crewOnly = readConfig({
      DISCORD_TOKEN: 'token',
      CREW_GUILD_ID: '1509024936717455381',
      CREW_ALLOWED_USER_IDS: '308072071949320204',
      CREW_ALLOWED_CHANNEL_IDS: '1509024937422356532',
      CREW_SANDBOX_IMAGE_FILE: '/var/run/crew/sandbox-image/image',
      CREW_PORT: '9090',
      CREW_OWNER_LOGIN: 'OWNER@example.test',
      CREW_CHAT_MODEL: 'aperture/gpt-6-luna',
    });
    expect(crewOnly.guildId).toBe('1509024936717455381');
    expect(crewOnly.port).toBe(9090);
    expect(crewOnly.web.ownerLogin).toBe('owner@example.test');
    expect(crewOnly.brain.chatModel).toBe('aperture/gpt-6-luna');
    expect(crewOnly.sandbox.imageFile).toBe(
      '/var/run/crew/sandbox-image/image',
    );

    const mixed = readConfig({
      ...minimal,
      MATE_PORT: '8080',
      CREW_PORT: '9092',
      CREW_OWNER_LOGIN: '',
      MATE_OWNER_LOGIN: 'fallback@example.test',
    });
    expect(mixed.port).toBe(9092);
    expect(mixed.web.ownerLogin).toBe('fallback@example.test');

    const withServiceLinks = readConfig({
      ...minimal,
      MATE_PORT: '8080',
      CREW_PORT: 'tcp://10.11.239.140:3000',
      CREW_SERVICE_HOST: '10.11.239.140',
      CREW_SERVICE_PORT: '3000',
      CREW_SERVICE_PORT_HTTP: '3000',
      CREW_PORT_3000_TCP: 'tcp://10.11.239.140:3000',
    });
    expect(withServiceLinks.port).toBe(8080);
  });
});

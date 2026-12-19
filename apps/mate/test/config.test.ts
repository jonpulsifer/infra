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
    expect(config.maxTurnsPerThread).toBe(30);
    expect(config.maxTurnsPerDay).toBe(120);
    expect(config.maxConcurrent).toBeNull();
    expect(config.maxSandboxes).toBeNull();
    expect(config.port).toBe(8080);
    expect([...config.allowedChannelIds]).toEqual([
      '1509024937422356532',
      '1509024937422356533',
    ]);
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

  test('the slack surface is off unless both of its tokens are set', () => {
    expect(readConfig(minimal).slack).toBeNull();
    expect(() =>
      readConfig({ ...minimal, MATE_SLACK_BOT_TOKEN: 'xoxb' }),
    ).toThrow('MATE_SLACK_APP_TOKEN is required');
    const slack = {
      ...minimal,
      MATE_SLACK_BOT_TOKEN: 'xoxb',
      MATE_SLACK_APP_TOKEN: 'xapp',
      MATE_SLACK_TEAM_ID: 'TAR78LS82',
      MATE_SLACK_ALLOWED_USER_IDS: 'UAR78LSKC',
      MATE_SLACK_ALLOWED_CHANNEL_IDS: 'CARBAMA05, C062BS4GADR',
    };
    expect(readConfig(slack).slack).toEqual({
      botToken: 'xoxb',
      appToken: 'xapp',
      teamId: 'TAR78LS82',
      allowedUserIds: new Set(['UAR78LSKC']),
      allowedChannelIds: new Set(['CARBAMA05', 'C062BS4GADR']),
    });
    expect(() =>
      readConfig({ ...slack, MATE_SLACK_ALLOWED_CHANNEL_IDS: 'general' }),
    ).toThrow('non-Slack id');
  });

  test('needs a harness image and takes the sandbox defaults', () => {
    expect(() =>
      readConfig({ ...minimal, MATE_SANDBOX_IMAGE_FILE: ' ' }),
    ).toThrow('MATE_SANDBOX_IMAGE_FILE is required');
    const { sandbox, brain, githubApp, sshKeyFile, talosconfigFile } =
      readConfig(minimal);
    expect({ sandbox, brain, githubApp, sshKeyFile, talosconfigFile }).toEqual({
      sandbox: {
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
        modelKeyFile: '/var/run/mate/opencode/api-key',
        databaseUrl: null,
        databaseCaFile: '/var/run/mate/db-ca/ca.crt',
        mcpServers: [],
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
      extraRepos: [],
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

  test("the token's extra repositories are the checkout owner's, named once", () => {
    const extra = (value: string) =>
      readConfig({
        ...minimal,
        MATE_GITHUB_APP_ID: '334190',
        MATE_GITHUB_EXTRA_REPOS: value,
      }).githubApp?.extraRepos;
    expect(extra(' wishlist, infra ,wishlist,')).toEqual(['wishlist']);
    expect(() => extra('jonpulsifer/wishlist')).toThrow(
      "repository names of the checkout's owner",
    );
  });

  test('kthx is two independent halves, each off until its URL is set', () => {
    const url = 'http://spindrift.spindrift.svc.cluster.local:3000/mcp';
    const halves = (env: Record<string, string>) => {
      const config = readConfig(env);
      return { cli: config.sandbox.kthx, mcp: config.brain.mcpServers };
    };
    expect(halves(minimal)).toEqual({
      cli: { origin: null, gcp: null },
      mcp: [],
    });

    expect(
      halves({
        ...minimal,
        MATE_KTHX_ORIGIN: ' https://kthx.example.test/// ',
      }),
    ).toEqual({
      cli: { origin: 'https://kthx.example.test', gcp: null },
      mcp: [],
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
        MATE_KTHX_MCP_URL: url,
        KTHX_AGENT_TOKEN: 'kthx_a',
      }),
    ).toEqual({
      cli: { origin: null, gcp: null },
      mcp: [{ name: 'kthx', url, token: 'kthx_a' }],
    });

    for (const bad of ['kthx.example.test', 'ftp://kthx.example.test', ':']) {
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_KTHX_ORIGIN: bad }),
      ).toThrow('MATE_KTHX_ORIGIN must be an http(s) URL');
      expect(() =>
        readSandboxConfig({ ...minimal, MATE_KTHX_API_URL: bad }),
      ).toThrow('MATE_KTHX_API_URL must be an http(s) URL');
      expect(() => readConfig({ ...minimal, MATE_KTHX_MCP_URL: bad })).toThrow(
        'MATE_KTHX_MCP_URL must be an http(s) URL',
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
      readBrainConfig({ MATE_MODEL: ' opencode-go/qwen3.8-flash ' }).model,
    ).toBe('opencode-go/qwen3.8-flash');
    for (const bad of ['qwen3.8-max', '/qwen', 'opencode-go/', 'a b/c']) {
      expect(() => readBrainConfig({ MATE_MODEL: bad })).toThrow(
        'MATE_MODEL must be provider/model',
      );
    }
  });

  test('the fallback is gpt-6-luna unless told otherwise, and none turns it off', () => {
    expect(readBrainConfig({}).fallbackModel).toBe('aperture/gpt-6-luna');
    expect(
      readBrainConfig({ MATE_FALLBACK_MODEL: ' opencode-go/glm-5.1 ' })
        .fallbackModel,
    ).toBe('opencode-go/glm-5.1');
    expect(
      readBrainConfig({
        MATE_MODEL: 'aperture/gpt-6-luna',
        MATE_FALLBACK_MODEL: 'none',
      }).fallbackModel,
    ).toBeNull();
    for (const bad of ['gpt-6-luna', 'opencode-go/', 'None']) {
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
      readConfig({ ...minimal, MATE_SANDBOX_MODEL: 'opencode-go/x' }),
    ).toThrow('MATE_SANDBOX_MODEL is no longer read; set MATE_MODEL');
    expect(() =>
      readConfig({ ...minimal, MATE_OPENCODE_SECRET: 'mate-opencode' }),
    ).toThrow(
      'MATE_OPENCODE_SECRET is no longer read; set MATE_MODEL_KEY_FILE',
    );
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

  test('the kthx tools need both the MCP URL and the agent token', () => {
    const url = 'http://spindrift.spindrift.svc.cluster.local:3000/mcp';
    expect(readBrainConfig({ MATE_KTHX_MCP_URL: url }).mcpServers).toEqual([]);
    expect(readBrainConfig({ KTHX_AGENT_TOKEN: 'kthx_a' }).mcpServers).toEqual(
      [],
    );
    expect(
      readBrainConfig({ MATE_KTHX_MCP_URL: url, KTHX_AGENT_TOKEN: ' kthx_a\n' })
        .mcpServers,
    ).toEqual([{ name: 'kthx', url, token: 'kthx_a' }]);
    expect(() =>
      readBrainConfig({
        MATE_KTHX_MCP_URL: 'spindrift',
        KTHX_AGENT_TOKEN: 'a',
      }),
    ).toThrow('MATE_KTHX_MCP_URL must be an http(s) URL');
  });

  test('custom servers follow kthx and do not inherit its credentials', () => {
    const custom: import('../src/config.ts').CustomMcpServer[] = [
      {
        name: 'weather',
        url: 'http://weather.test/mcp',
        access: 'read-only',
        voice: '*',
        speaker: ['forecast'],
      },
      {
        name: 'tides',
        label: 'Tides',
        url: 'https://tides.test/mcp',
        access: 'owner',
      },
    ];
    const env = { MATE_MCP_SERVERS: JSON.stringify(custom) };
    const servers = custom.map((server) => ({
      name: server.name,
      url: server.url,
      token: null,
      custom: server,
    }));
    expect(readBrainConfig(env).mcpServers).toEqual(servers);
    const url = 'https://engine.test/mcp';
    expect(
      readBrainConfig({
        ...env,
        MATE_KTHX_MCP_URL: url,
        KTHX_AGENT_TOKEN: 'kthx_a',
      }).mcpServers,
    ).toEqual([{ name: 'kthx', url, token: 'kthx_a' }, ...servers]);
    const one = custom[0];
    for (const invalid of [
      '{',
      'null',
      JSON.stringify(custom.concat(custom)),
      ...[
        ...[
          'crew',
          'site',
          'elevenlabs',
          'kthx',
          'recall',
          'subagent',
          'bad_prefix',
          'constructor',
        ].map((name) => ({ name })),
        { access: 'owner' },
        { access: undefined },
        { url: 'file:///not-http' },
        { url: 'https://example.test/?token=hidden' },
        { url: 'https://me:private@example.test' },
        { speaker: ['*'] },
        { unknown: true },
      ].map((patch) => JSON.stringify([{ ...one, ...patch }])),
    ]) {
      expect(() => readBrainConfig({ MATE_MCP_SERVERS: invalid })).toThrow(
        'MATE_MCP_SERVERS',
      );
    }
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

  test('the profile and the key file have their own paths', () => {
    expect(
      readBrainConfig({
        MATE_PROFILE_DIR: '/app',
        MATE_MODEL_KEY_FILE: '/run/key',
      }),
    ).toMatchObject({ profileRoot: '/app', modelKeyFile: '/run/key' });
  });
});

describe('web and optional services', () => {
  test('leaves the web channel off without a people file, and reads its trusted peers as a list', () => {
    const off = readConfig(minimal);
    expect(off.web).toEqual({
      port: 8081,
      peopleFile: null,
      trustedProxies: [],
    });
    const on = readConfig({
      ...minimal,
      MATE_OWNER_LOGIN: ' Owner@Example.test ',
      MATE_WEB_PORT: '9091',
      MATE_PEOPLE_FILE: ' /var/run/mate/people/people.json ',
      MATE_WEB_TRUSTED_PROXIES: ' 10.101.0.0/20 , ,127.0.0.1 ',
    });
    expect(on.web).toEqual({
      ownerLogin: 'owner@example.test',
      port: 9091,
      peopleFile: '/var/run/mate/people/people.json',
      trustedProxies: ['10.101.0.0/20', '127.0.0.1'],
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
});

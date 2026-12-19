import { expect, test } from 'bun:test';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  DEFAULT_LIMIT_SETTINGS,
  PostgresSettingsStore,
  RuntimeSettings,
} from '../src/settings.ts';
import { withDatabase } from './db.ts';
import { RecordingLog } from './support.ts';

const database = withDatabase();

function runtime() {
  return new RuntimeSettings(
    new PostgresSettingsStore(database().sql),
    {
      ...DEFAULT_LIMIT_SETTINGS,
      principalModels: {},
      voiceTranscripts: false,
      discordVoiceName: '',
      voicePrompt: '',
      dreamMemory: '',
      chatgptPausedUntil: null,
      sandboxShape: DEFAULT_SHAPE,
      turnCap: null,
      sandboxCap: null,
    },
    new RecordingLog(),
  );
}

test('stores per-person sprites across settings reloads and persists a reset', async () => {
  const first = runtime();
  await first.load();
  expect(first.get().principalSprites).toEqual({});
  const sprite = {
    role: 'Coder',
    body: 'Rust',
    color: 'Mint',
    seed: 1,
  } as const;
  const other = { ...sprite, seed: 2 };
  await Promise.all([
    first.setDefaultSprite('jo', sprite),
    first.setDefaultSprite('kid', other),
  ]);

  const restarted = runtime();
  await restarted.load();
  expect(restarted.defaultSpriteFor('jo')).toEqual(sprite);
  expect(restarted.defaultSpriteFor('kid')).toEqual(other);
  expect(restarted.defaultSpriteFor('constructor')).toBeUndefined();
  await restarted.setDefaultSprite('jo', null);

  const afterReset = runtime();
  await afterReset.load();
  expect(afterReset.get().principalSprites).toEqual({ kid: other });
});

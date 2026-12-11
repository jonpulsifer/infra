import { describe, expect, test } from 'bun:test';
import {
  findVoiceById,
  formatVoiceList,
  parseVoicesEnv,
  resolveVoice,
  type VoiceOption,
  voiceIdToOption,
} from '../src/voices.ts';

const VOICES: VoiceOption[] = [
  { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
  { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
  { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
];

describe('voices catalog', () => {
  test('parses id:Label=voiceId and Label=voiceId entries', () => {
    expect(
      parseVoicesEnv(
        'pvc:PVC=WxSn1mAg3IRQM6KmJoAQ, spuds:Spuds Oxley=NOpBlnGInO9m6vDvFkFC, Vector=NoiYxL9g25M4orC8Q0ls',
      ),
    ).toEqual(VOICES);
    expect(parseVoicesEnv('   ')).toEqual([]);
  });

  test('rejects invalid slugs, empty labels, bad voice ids, and duplicates', () => {
    expect(() => parseVoicesEnv('bad-entry')).toThrow(
      'expected [id:]Label=voiceId',
    );
    expect(() => parseVoicesEnv('BAD!:Label=WxSn1mAg3IRQM6KmJoAQ')).toThrow(
      'invalid voice id slug',
    );
    expect(() => parseVoicesEnv('pvc:=WxSn1mAg3IRQM6KmJoAQ')).toThrow(
      'empty voice label',
    );
    expect(() => parseVoicesEnv('pvc:PVC=too-short')).toThrow(
      'invalid ElevenLabs voice id',
    );
    expect(() =>
      parseVoicesEnv(
        'pvc:PVC=WxSn1mAg3IRQM6KmJoAQ,pvc:Other=NOpBlnGInO9m6vDvFkFC',
      ),
    ).toThrow('duplicate voice slug');
  });

  test('finds by id and reverse-maps by voiceId', () => {
    expect(findVoiceById(VOICES, 'SPUDS')?.voiceId).toBe(
      'NOpBlnGInO9m6vDvFkFC',
    );
    expect(findVoiceById(VOICES, 'unknown')).toBeNull();
    expect(voiceIdToOption(VOICES, 'NoiYxL9g25M4orC8Q0ls')?.id).toBe('vector');
    expect(voiceIdToOption(VOICES, 'missing')).toBeNull();
  });

  test('resolves natural-language voice names and default keywords', () => {
    expect(resolveVoice(VOICES, 'spuds')?.id).toBe('spuds');
    expect(resolveVoice(VOICES, 'Spuds Oxley')?.id).toBe('spuds');
    expect(resolveVoice(VOICES, 'oxley')?.id).toBe('spuds');
    expect(resolveVoice(VOICES, 'switch to spuds oxley voice')?.id).toBe(
      'spuds',
    );
    expect(resolveVoice(VOICES, 'Vector')?.id).toBe('vector');
    expect(resolveVoice(VOICES, 'PVC')?.id).toBe('pvc');
    expect(resolveVoice(VOICES, 'default', 'WxSn1mAg3IRQM6KmJoAQ')?.id).toBe(
      'pvc',
    );
    expect(resolveVoice(VOICES, 'reset', 'NoiYxL9g25M4orC8Q0ls')?.id).toBe(
      'vector',
    );
    expect(resolveVoice(VOICES, 'someone else')).toBeNull();
    expect(resolveVoice(VOICES, '')).toBeNull();
  });

  test('formats voice list for prompts and messages', () => {
    expect(formatVoiceList(VOICES)).toBe(
      'PVC (pvc), Spuds Oxley (spuds), Vector (vector)',
    );
  });
});

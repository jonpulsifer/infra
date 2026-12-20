import { expect, test } from 'bun:test';
import { modelDisplayName } from '../../src/web/views/mate/lib/models.ts';

test('model labels distinguish versions and variants without shortening unknown IDs', () => {
  for (const [spec, label] of Object.entries({
    'openai-codex/gpt-6.3-astra': 'Astra 6.3',
    'openai-codex/gpt-6-luna': 'Luna 6',
    'aperture/gpt-6-luna': 'Luna 6 (Aperture)',
    'aperture/gpt-6.2-sol': 'Sol 6.2 (Aperture)',
    'retired/legacy-model': 'legacy-model',
  }))
    expect(modelDisplayName(spec)).toBe(label);
});

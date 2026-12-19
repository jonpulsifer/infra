import { expect, test } from 'bun:test';
import { modelDisplayName } from '../../src/web/views/mate/lib/models.ts';

test('model labels distinguish versions and variants without shortening unknown IDs', () => {
  for (const [spec, label] of Object.entries({
    'openai-codex/gpt-6.3-astra': 'Astra 6.3',
    'opencode-go/gpt-6-luna': 'Luna 6',
    'aperture/gpt-6-luna': 'Luna 6 (Aperture)',
    'opencode-go/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
    'opencode-go/deepseek-v4-pro': 'DeepSeek V4 Pro',
    'opencode-go/claude-haiku-5-5': 'Claude Haiku 5.5',
    'opencode-go/deepseek-future': 'deepseek-future',
  }))
    expect(modelDisplayName(spec)).toBe(label);
});

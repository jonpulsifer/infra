import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { E164 } from './config.ts';
import type { Log } from './log.ts';

export function readTargets(dir: string, log?: Log): Map<string, string> {
  const targets = new Map<string, string>();
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return targets;
  }
  for (const name of names) {
    if (name.startsWith('.') || name === 'token') continue;
    let content: string;
    try {
      content = readFileSync(join(dir, name), 'utf8').trim();
    } catch {
      continue;
    }
    if (!E164.test(content)) {
      log?.warn('mission target skipped', { target: name });
      continue;
    }
    targets.set(name, content);
  }
  return targets;
}

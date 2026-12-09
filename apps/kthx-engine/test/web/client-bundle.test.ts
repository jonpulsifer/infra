import { describe, expect, test } from 'bun:test';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MONACO_BASE } from '../../src/web/monaco-path.ts';

const APP = join(import.meta.dir, '../..');

async function buildClient(): Promise<{ readonly stdout: string }> {
  const proc = Bun.spawn(['bun', 'run', 'build.ts'], {
    cwd: APP,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`bun run build.ts exited ${exitCode}\n${stderr}`);
  }
  return { stdout };
}

const built = await buildClient();
const DIST = join(APP, 'dist');

describe('the client bundle', () => {
  test('does not depend on the Bun runtime in a browser', async () => {
    const files = await readdir(DIST);
    const entry = files.find((file) => file.endsWith('.js'));
    expect(entry).toBeDefined();
    const text = await Bun.file(join(DIST, entry!)).text();

    expect(text).not.toMatch(/\bBun\./);
  });

  test('carries no fingerprint of the command layer it used to pull in', async () => {
    const files = await readdir(DIST);
    const entry = files.find((file) => file.endsWith('.js'));
    expect(entry).toBeDefined();
    const text = await Bun.file(join(DIST, entry!)).text();

    expect(text).not.toContain('commands/registry.ts');
    expect(text).not.toContain('config/manifest-store.ts');
  });

  test('carries no fingerprint of the streaming transport it used to pull in', async () => {
    const files = await readdir(DIST);
    const entry = files.find((file) => file.endsWith('.js'));
    expect(entry).toBeDefined();
    const text = await Bun.file(join(DIST, entry!)).text();

    expect(text).not.toContain('web/streams.ts');
    expect(text).not.toContain('db/notify.ts');
  });

  test('carries no fingerprint of the database layer the auth client used to pull in', async () => {
    const files = await readdir(DIST);
    const entry = files.find((file) => file.endsWith('.js'));
    expect(entry).toBeDefined();
    const text = await Bun.file(join(DIST, entry!)).text();

    expect(text).not.toContain('db/schema.ts');
    expect(text).not.toContain('drizzle-orm');
  });

  test('stays within the ceiling cutting that edge bought back', async () => {
    const files = (await readdir(DIST, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    const sizes = await Promise.all(
      files.map(async (file) => (await stat(join(DIST, file))).size),
    );
    const bytes = sizes.reduce((total, size) => total + size, 0);

    expect(built.stdout).toContain(`${files.length} files`);

    const CEILING_BYTES = 10.5 * 1024 * 1024;
    expect(bytes).toBeLessThan(CEILING_BYTES);
  });

  test('carries Monaco at the path the console loads it from', async () => {
    expect(await Bun.file(join(DIST, MONACO_BASE, 'loader.js')).exists()).toBe(
      true,
    );
    expect(
      await Bun.file(join(DIST, MONACO_BASE, 'editor/editor.main.js')).exists(),
    ).toBe(true);
  });

  test('loads nothing from a CDN', async () => {
    const files = await readdir(DIST);
    for (const file of files.filter((name) => /\.(js|html|css)$/.test(name))) {
      const text = await Bun.file(join(DIST, file)).text();
      expect(text).not.toContain('cdn.jsdelivr.net');
    }
  });
});

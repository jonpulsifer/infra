import { describe, expect, test } from 'bun:test';
import {
  contentRefusal,
  countRefusal,
  looksLikeText,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
  mediaType,
  refusal,
} from '../../../src/web/views/mate/lib/attachments.ts';

const file = (name: string, type: string, size = 10) => ({ name, type, size });

describe('text attachments', () => {
  test.each([
    ['notes.txt', 'text/plain'],
    ['values.yaml', 'application/x-yaml'],
    ['data.json', 'application/json'],
    ['main.tf', ''],
    ['flake.nix', 'application/octet-stream'],
    ['Dockerfile', ''],
  ])('accepts %s (%s)', (name, type) => {
    expect(looksLikeText({ name, type })).toBe(true);
    expect(refusal(file(name, type))).toBeNull();
  });

  test.each([
    ['photo.gif', 'image/gif'],
    ['report.pdf', 'application/pdf'],
    ['archive.zip', 'application/zip'],
    ['mystery', ''],
    ['notes.txt.exe', 'application/x-msdownload'],
  ])('refuses %s (%s)', (name, type) => {
    expect(refusal(file(name, type))).toContain('not a supported');
  });

  test('refuses a text file over 256 KiB and takes one at exactly 256 KiB', () => {
    expect(
      refusal(file('big.log', 'text/plain', MAX_ATTACHMENT_BYTES + 1)),
    ).toContain('256 KiB');
    expect(
      refusal(file('edge.log', 'text/plain', MAX_ATTACHMENT_BYTES)),
    ).toBeNull();
  });

  test('takes screenshots up to 4 MiB', () => {
    expect(refusal(file('paste.png', 'image/png', MAX_IMAGE_BYTES))).toBeNull();
    expect(
      refusal(file('paste.webp', 'image/webp', MAX_IMAGE_BYTES + 1)),
    ).toContain('4 MiB');
  });

  test('refuses contents that do not decode as text', () => {
    expect(contentRefusal('x.txt', 'ok\u0000')).not.toBeNull();
    expect(contentRefusal('x.txt', 'bad � byte')).not.toBeNull();
    expect(contentRefusal('x.txt', 'plain words')).toBeNull();
  });

  test('allows four files to a message, not five', () => {
    expect(countRefusal(4)).toBeNull();
    expect(countRefusal(5)).toContain('at most 4');
  });

  test('sends text/plain when the browser names no type', () => {
    expect(mediaType({ type: '' })).toBe('text/plain');
    expect(mediaType({ type: 'application/json' })).toBe('application/json');
  });
});

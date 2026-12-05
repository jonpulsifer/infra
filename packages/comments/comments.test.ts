// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the fixtures are source text in other languages
import { describe, expect, test } from 'bun:test';
import { findComments, strip } from './comments.ts';

const texts = (path: string, src: string) =>
  findComments(path, src).map((c) => c.text);
const stripped = (path: string, src: string) =>
  strip(src, findComments(path, src));

describe('findComments', () => {
  test('typescript: comments, not strings, regexes or JSX text', () => {
    const src = [
      '// lead',
      "const url = 'http://x'; // tail",
      'const re = /\\/\\/ not/;',
      'const t = `a ${"// no"} /* no */`;',
      'const el = <p>see http://x and /* text */</p>;',
      'const jsx = <div>{/* real */}</div>;',
      '/** doc */',
      'export const x = 1;',
    ].join('\n');
    expect(texts('a.tsx', src)).toEqual([
      '// lead',
      '// tail',
      '/* real */',
      '/** doc */',
    ]);
  });

  test('typescript: finds comments despite recoverable syntax errors', () => {
    const src = 'const value = 1; const value = 2; // duplicate';
    expect(texts('a.ts', src)).toEqual(['// duplicate']);
  });

  test('keeps tool directives', () => {
    const ts =
      '// @ts-expect-error\n// biome-ignore lint: x\n/// <reference types="bun" />\nconst a = 1;';
    expect(texts('a.ts', ts)).toEqual([]);
    expect(
      texts('s.sh', '#!/usr/bin/env bash\n# shellcheck disable=SC2034\nx=1'),
    ).toEqual([]);
    expect(
      texts(
        'c.yaml',
        '# yaml-language-server: $schema=x\n# renovate: datasource=docker\nv: 1',
      ),
    ).toEqual([]);
    expect(texts('m.go', '//go:build linux\n\npackage m')).toEqual([]);
  });

  test('keeps the version label after a pinned digest', () => {
    const src =
      '- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n- run: x # why';
    expect(texts('w.yml', src)).toEqual(['# why']);
  });

  test('go: skips strings, runes and example output', () => {
    const src =
      'package p\n// Doc.\nvar s = "// no" + `/* no */` + string(\'/\')\n\n// Output:\n// 1\nfunc Example() {}';
    expect(texts('p_test.go', src)).toEqual(['// Doc.']);
  });

  test('shell: word-start hashes outside quotes and heredocs', () => {
    const src = [
      'echo "a # no" \'b # no\' ${x#y} $# # yes',
      'cat <<EOF',
      '# heredoc',
      'EOF',
      'echo "$(printf "%s" x) # no"',
    ].join('\n');
    expect(texts('s.sh', src)).toEqual(['# yes']);
  });

  test('yaml: skips block scalars and quoted hashes', () => {
    const src = [
      'a: "x # no" # yes',
      'b: |',
      '  # content',
      'c: x#y',
      '# top',
    ].join('\n');
    expect(texts('a.yaml', src)).toEqual(['# yes', '# top']);
  });

  test('nix: skips interpolated and indented strings', () => {
    const src =
      '{ a = "# no ${"#"}"; # yes\n  b = \'\'\n    # content ${x}\n  \'\';\n  /* block */ }';
    expect(texts('a.nix', src)).toEqual(['# yes', '/* block */']);
  });

  test('hcl: skips heredocs and interpolation', () => {
    const src =
      'a = "${b} # no" // yes\nc = <<-EOT\n  # content\n  EOT\n# also';
    expect(texts('a.tf', src)).toEqual(['// yes', '# also']);
  });

  test('python and toml: skip strings', () => {
    expect(texts('a.py', 's = "# no"  # yes\nt = """\n# no\n"""')).toEqual([
      '# yes',
    ]);
    expect(texts('m.toml', 'run = """\n# no\n"""\n# yes')).toEqual(['# yes']);
  });

  test('c#: skips raw and verbatim strings', () => {
    const src =
      'var a = $"""\n  <a href="http://x">\n  """; // yes\nvar b = @"c:\\// no";';
    expect(texts('a.cs', src)).toEqual(['// yes']);
  });

  test('ignores excluded paths', () => {
    expect(texts('apps/x/db/migrations/0001.sql', '-- note')).toEqual([]);
    expect(texts('docs/a.md', '<!-- x -->')).toEqual([]);
  });
});

describe('strip', () => {
  test('removes own-line comments and the blank line they leave', () => {
    const src = 'function f() {\n  // why\n\n  return 1;\n}\n';
    expect(stripped('a.ts', src)).toBe('function f() {\n  return 1;\n}\n');
  });

  test('preserves non-ASCII source before a JavaScript comment', () => {
    const src = 'module.exports = "🙂"; // trailing\r\n';
    expect(stripped('a.cjs', src)).toBe('module.exports = "🙂";\r\n');
  });

  test('removes trailing comments and JSX comment expressions', () => {
    expect(stripped('a.ts', 'const a = 1; // tail\n')).toBe('const a = 1;\n');
    expect(
      stripped(
        'a.tsx',
        'const e = (\n  <div>\n    {/* note */}\n    <p />\n  </div>\n);\n',
      ),
    ).toBe('const e = (\n  <div>\n    <p />\n  </div>\n);\n');
  });

  test('collapses the blank lines around a removed paragraph', () => {
    const src = 'a: 1\n\n# note\n# more\n\nb: 2\n';
    expect(stripped('a.yaml', src)).toBe('a: 1\n\nb: 2\n');
  });

  test('keeps directives in place', () => {
    const src = '#!/usr/bin/env bash\n# says hi\necho hi # loud\n';
    expect(stripped('a.sh', src)).toBe('#!/usr/bin/env bash\necho hi\n');
  });
});

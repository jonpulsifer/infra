import { basename, extname } from 'node:path';
import {
  cLikeComments,
  cssComments,
  goComments,
  hashQuotedComments,
  hclComments,
  lineHashComments,
  nixComments,
  pythonComments,
  type Range,
  shellComments,
  sqlComments,
  tomlComments,
  typescriptComments,
  yamlComments,
} from './lexers.ts';

export type Comment = Range & { line: number; endLine: number; text: string };

const EXCLUDED = [
  /^docs\//,
  /(^|\/)node_modules\//,
  /(^|\/)migrations\//,
  /(^|\/)testdata\//,
  /\.md$/,
  /\.tpl$/,
  /\.ps1$/,
  /(^|\/)(bun|flake|package-lock)\.lock$|\.lock\.hcl$/,
];

type Lexer = (text: string, ext: string) => Range[];

const BY_EXT: Record<string, Lexer> = {
  '.ts': typescriptComments,
  '.mts': typescriptComments,
  '.cts': typescriptComments,
  '.tsx': typescriptComments,
  '.js': typescriptComments,
  '.mjs': typescriptComments,
  '.cjs': typescriptComments,
  '.jsx': typescriptComments,
  '.go': goComments,
  '.cs': (t) => cLikeComments(t, { verbatim: true }),
  '.rs': (t) => cLikeComments(t, { nested: true }),
  '.json5': (t) => cLikeComments(t),
  '.css': cssComments,
  '.py': pythonComments,
  '.star': pythonComments,
  '.sh': shellComments,
  '.bash': shellComments,
  '.yaml': yamlComments,
  '.yml': yamlComments,
  '.nix': nixComments,
  '.tf': hclComments,
  '.tfvars': hclComments,
  '.hcl': hclComments,
  '.toml': tomlComments,
  '.sql': sqlComments,
  '.rego': (t) => hashQuotedComments(t, '"`'),
  '.d2': (t) => hashQuotedComments(t, '"\''),
  '.awk': (t) => hashQuotedComments(t, '"'),
  '.conf': lineHashComments,
  '.env': lineHashComments,
};

export function lexerFor(path: string, text: string): Lexer | undefined {
  if (EXCLUDED.some((r) => r.test(path))) return undefined;
  const name = basename(path);
  const ext = extname(name);
  if (BY_EXT[ext]) return BY_EXT[ext];
  if (
    name.startsWith('Dockerfile') ||
    name.startsWith('Containerfile') ||
    name === '.gitignore' ||
    name === '.dockerignore'
  )
    return lineHashComments;
  if (ext === '' && /^#!.*\b(ba)?sh\b/.test(text)) return shellComments;
  return undefined;
}

const DIRECTIVES = [
  /^#!/,
  /^#\s*(shellcheck|shfmt:|renovate:|yaml-language-server:|@schema|kubeconform|yamllint|trivy:ignore|checkov:|nosemgrep|kics-scan|tflint-ignore|tfsec:|zizmor:|actionlint|hadolint|x-release-please)/i,
  /^#\s*(noqa|type:|pragma|pyright:|mypy:|fmt:|ruff:|isort:|-\*-)/,
  /^#\s*(syntax|escape|check)=/,
  /^#\s*\{"\$imagepolicy"/,
  /^#(cloud-config|include|tryinclude|exec|Requires)\b/,
  /^\/\/\s*(@ts-|biome-ignore|eslint-|prettier-ignore|c8 |@vitest-|@jest-|Code generated|Deprecated:|Output:|Unordered output:)/,
  /^\/\/(go:|line |export |nolint|lint:)/,
  /^\/\/\s*\+(build|kubebuilder|k8s:|genclient|groupName|optional|required)/,
  /^\/\/\/\s*<reference/,
  /^\/\*[*!#]?\s*(@__PURE__|#__PURE__|biome-ignore|eslint-|c8 |@license|@preserve|@jsx|webpack|@ts-)/,
  /^\/\*\*?\s*@deprecated/,
  /^\/\*!/,
  /^--\s*(migrate:|\+goose|>\s*statement-breakpoint)/,
  /^-->\s*statement-breakpoint/,
];

const JS_TYPES =
  /@(type|param\s*\{|returns?\s*\{|typedef|template|satisfies|import|callback|extends|implements)\b/;
const PINNED = /(@[0-9a-f]{40}|@sha256:[0-9a-f]{64}|\bsha256:[0-9a-f]{64})\s*$/;

export function isDirective(
  path: string,
  text: string,
  src: string,
  c: Range,
): boolean {
  const body = text.trim();
  if (DIRECTIVES.some((r) => r.test(body))) return true;
  if (/\.(c|m)?js$/.test(path) && body.startsWith('/**') && JS_TYPES.test(body))
    return true;
  const before = src.slice(src.lastIndexOf('\n', c.start - 1) + 1, c.start);
  return PINNED.test(before.trimEnd());
}

export function findComments(path: string, src: string): Comment[] {
  const lex = lexerFor(path, src);
  if (!lex) return [];
  const lineOf = lineIndex(src);
  const out: Comment[] = [];
  let exampleOutput = -2;
  for (const r of lex(src, extname(path))) {
    const text = src.slice(r.start, r.end);
    const line = lineOf(r.start);
    if (
      /^\/\/\s*(Unordered output|Output):/.test(text) ||
      (line === exampleOutput + 1 && text.startsWith('//'))
    ) {
      exampleOutput = line;
      continue;
    }
    if (isDirective(path, text, src, r)) continue;
    out.push({ ...r, text, line, endLine: lineOf(r.end) });
  }
  return out;
}

function lineEnd(src: string, i: number): number {
  const j = src.indexOf('\n', i);
  return j === -1 ? src.length : j;
}

function lineIndex(src: string): (offset: number) => number {
  const starts = [0];
  for (let i = src.indexOf('\n'); i !== -1; i = src.indexOf('\n', i + 1))
    starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export function countLines(comments: Comment[]): number {
  const lines = new Set<number>();
  for (const c of comments)
    for (let l = c.line; l <= c.endLine; l++) lines.add(l);
  return lines.size;
}

function startOfLine(src: string, i: number) {
  return src.lastIndexOf('\n', i - 1) + 1;
}

function removalSpan(src: string, c: Range): Range & { whole: boolean } {
  let { start, end } = c;
  const before = src.slice(startOfLine(src, start), start);
  const after = src.slice(end, lineEnd(src, end));
  const jsx = /\{\s*$/.exec(before) && /^\s*\}/.exec(after);
  if (jsx) {
    start = src.lastIndexOf('{', start);
    end = src.indexOf('}', end) + 1;
  }
  const lead = src.slice(startOfLine(src, start), start);
  const tail = src.slice(end, lineEnd(src, end));
  if (lead.trim() === '' && tail.trim() === '') {
    const s = startOfLine(src, start);
    const e = lineEnd(src, end);
    return { start: s, end: e < src.length ? e + 1 : e, whole: true };
  }
  if (tail.trim() === '') {
    let s = start;
    while (s > 0 && (src.charAt(s - 1) === ' ' || src.charAt(s - 1) === '\t'))
      s--;
    return { start: s, end, whole: false };
  }
  const e =
    src.charAt(end) === ' ' && (start === 0 || src.charAt(start - 1) === ' ')
      ? end + 1
      : end;
  return { start, end: e, whole: false };
}

const OPENS = /[{([:]\s*$|^\s*$/;
const CLOSES = /^\s*[})\]]/;

export function strip(src: string, comments: Comment[]): string {
  let out = src;
  for (const c of [...comments].sort((a, b) => b.start - a.start)) {
    const span = removalSpan(out, c);
    out = out.slice(0, span.start) + out.slice(span.end);
    if (!span.whole) continue;
    const prevStart = startOfLine(out, Math.max(0, span.start - 1));
    const prev = span.start === 0 ? '' : out.slice(prevStart, span.start - 1);
    const nextEnd = lineEnd(out, span.start);
    const next = out.slice(span.start, nextEnd);
    const nextBlank = next.trim() === '' && nextEnd < out.length;
    if (nextBlank && (span.start === 0 || OPENS.test(prev)))
      out = out.slice(0, span.start) + out.slice(nextEnd + 1);
    else if (
      span.start > 0 &&
      prev.trim() === '' &&
      CLOSES.test(next) &&
      prevStart > 0
    )
      out = out.slice(0, prevStart) + out.slice(span.start);
  }
  return out;
}

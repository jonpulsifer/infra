import ts from 'typescript-compiler-api';

export type Range = { start: number; end: number };

const scriptKinds: Record<string, ts.ScriptKind> = {
  '.ts': ts.ScriptKind.TS,
  '.mts': ts.ScriptKind.TS,
  '.cts': ts.ScriptKind.TS,
  '.tsx': ts.ScriptKind.TSX,
  '.js': ts.ScriptKind.JS,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
  '.jsx': ts.ScriptKind.JSX,
};

export function typescriptComments(text: string, ext: string): Range[] {
  const kind = scriptKinds[ext] ?? ts.ScriptKind.TS;
  const file = ts.createSourceFile(
    `x${ext}`,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const found = new Map<number, Range>();
  const jsxText: Range[] = [];
  const add = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? [])
      found.set(r.pos, { start: r.pos, end: r.end });
  };
  const visit = (node: ts.Node) => {
    if (
      node.kind >= ts.SyntaxKind.FirstJSDocNode &&
      node.kind <= ts.SyntaxKind.LastJSDocNode
    )
      return;
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push({ start: node.pos, end: node.end });
      return;
    }
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  return [...found.values()]
    .filter((c) => !jsxText.some((j) => c.start >= j.start && c.start < j.end))
    .sort((a, b) => a.start - b.start);
}

type Scan = { text: string; i: number; out: Range[] };

function lineEnd(text: string, i: number): number {
  const j = text.indexOf('\n', i);
  return j === -1 ? text.length : j;
}

function blockEnd(
  text: string,
  i: number,
  close = '*/',
  nested = false,
): number {
  let depth = 1;
  let j = i + 2;
  while (j < text.length) {
    if (nested && text.startsWith('/*', j)) {
      depth++;
      j += 2;
    } else if (text.startsWith(close, j)) {
      if (--depth === 0) return j + close.length;
      j += close.length;
    } else j++;
  }
  return text.length;
}

function quoted(
  text: string,
  i: number,
  q: string,
  escapes = true,
  multiline = true,
): number {
  let j = i + 1;
  while (j < text.length) {
    const ch = text.charAt(j);
    if (escapes && ch === '\\') j += 2;
    else if (ch === q) return j + 1;
    else if (ch === '\n' && !multiline) return j;
    else j++;
  }
  return text.length;
}

export function goComments(text: string): Range[] {
  const s: Scan = { text, i: 0, out: [] };
  while (s.i < text.length) {
    const ch = text.charAt(s.i);
    if (text.startsWith('//', s.i)) {
      const end = lineEnd(text, s.i);
      s.out.push({ start: s.i, end });
      s.i = end;
    } else if (text.startsWith('/*', s.i)) {
      const end = blockEnd(text, s.i);
      s.out.push({ start: s.i, end });
      s.i = end;
    } else if (ch === '`') s.i = quoted(text, s.i, '`', false);
    else if (ch === '"' || ch === "'") s.i = quoted(text, s.i, ch, true, false);
    else s.i++;
  }
  return s.out;
}

export function cLikeComments(
  text: string,
  opts: { verbatim?: boolean; nested?: boolean; line?: boolean } = {},
): Range[] {
  const out: Range[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (opts.line !== false && text.startsWith('//', i)) {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (text.startsWith('/*', i)) {
      const end = blockEnd(text, i, '*/', opts.nested);
      out.push({ start: i, end });
      i = end;
    } else if (opts.verbatim && /^\$*"""/.test(text.slice(i, i + 8))) {
      const quotes = /^\$*("{3,})/.exec(text.slice(i, i + 16))?.[1] ?? '"""';
      const open = text.indexOf(quotes, i) + quotes.length;
      const close = text.indexOf(quotes, open);
      i = close === -1 ? text.length : close + quotes.length;
    } else if (
      opts.verbatim &&
      (text.startsWith('@"', i) ||
        text.startsWith('$@"', i) ||
        text.startsWith('@$"', i))
    ) {
      let j = text.indexOf('"', i) + 1;
      while (
        j < text.length &&
        !(text.charAt(j) === '"' && text.charAt(j + 1) !== '"')
      )
        j += text.charAt(j) === '"' ? 2 : 1;
      i = j + 1;
    } else if (
      opts.nested &&
      ch === 'r' &&
      /^r#*"/.test(text.slice(i, i + 8))
    ) {
      const hashes = /^r(#*)"/.exec(text.slice(i, i + 8))?.[1] ?? '';
      const close = `"${hashes}`;
      const j = text.indexOf(close, i + 2 + hashes.length);
      i = j === -1 ? text.length : j + close.length;
    } else if (
      opts.nested &&
      ch === "'" &&
      /^'[A-Za-z_][A-Za-z0-9_]*[^'A-Za-z0-9_]/.test(text.slice(i, i + 40)) &&
      text.charAt(i + 2) !== "'"
    ) {
      i++;
    } else if (ch === '"' || ch === "'" || (ch === '`' && !opts.nested))
      i = quoted(text, i, ch);
    else i++;
  }
  return out;
}

export function pythonComments(text: string): Range[] {
  const out: Range[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '#') {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (ch === '"' || ch === "'") {
      const triple = text.startsWith(ch.repeat(3), i);
      if (triple) {
        let j = i + 3;
        while (j < text.length && !text.startsWith(ch.repeat(3), j))
          j += text.charAt(j) === '\\' ? 2 : 1;
        i = Math.min(text.length, j + 3);
      } else i = quoted(text, i, ch, true, false);
    } else i++;
  }
  return out;
}

const wordStart = (text: string, i: number) =>
  i === 0 || /[\s;&|()]/.test(text.charAt(i - 1));

export function shellComments(text: string): Range[] {
  const out: Range[] = [];
  const stack: Array<'code' | 'dq' | 'sub'> = ['code'];
  const depth: number[] = [0];
  const heredocs: Array<{ word: string; strip: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const mode = stack[stack.length - 1]!;
    const ch = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (mode === 'dq') {
      if (ch === '"') stack.pop();
      else if (text.startsWith('$(', i) && !text.startsWith('$((', i)) {
        stack.push('sub');
        depth.push(0);
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (ch === '\n' && heredocs.length) {
      let j = i + 1;
      while (heredocs.length && j < text.length) {
        const { word, strip } = heredocs[0]!;
        const end = lineEnd(text, j);
        const line = text.slice(j, end);
        if ((strip ? line.replace(/^\t+/, '') : line) === word)
          heredocs.shift();
        j = end + 1;
      }
      i = j;
      continue;
    }
    if (ch === '#' && wordStart(text, i) && text.charAt(i - 1) !== '$') {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
      continue;
    }
    if (ch === "'") {
      const ansi = text.charAt(i - 1) === '$';
      i = ansi
        ? quoted(text, i, "'")
        : text.indexOf("'", i + 1) + 1 || text.length;
      continue;
    }
    if (ch === '"') {
      stack.push('dq');
      i++;
      continue;
    }
    if (ch === '`') {
      const j = quoted(text, i, '`');
      i = j;
      continue;
    }
    if (text.startsWith('<<', i) && !text.startsWith('<<<', i)) {
      const m = /^<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/.exec(
        text.slice(i, i + 80),
      );
      if (m) {
        heredocs.push({ word: m[3]!, strip: m[1] === '-' });
        i += m[0].length;
        continue;
      }
    }
    if (text.startsWith('$(', i)) {
      stack.push('sub');
      depth.push(0);
      i += 2;
      continue;
    }
    const level = depth.length - 1;
    if (ch === '(') depth[level] = depth[level]! + 1;
    if (ch === ')') {
      if (depth[level] === 0 && stack.length > 1) {
        stack.pop();
        depth.pop();
      } else if (depth[level]! > 0) depth[level] = depth[level]! - 1;
    }
    i++;
  }
  return out;
}

export function yamlComments(text: string): Range[] {
  const out: Range[] = [];
  let offset = 0;
  let block: number | undefined;
  for (const raw of text.split('\n')) {
    const indent = raw.length - raw.trimStart().length;
    const inBlock =
      block !== undefined && (raw.trim() === '' || indent > block);
    if (!inBlock) {
      block = undefined;
      let q: string | undefined;
      let k = 0;
      let code = raw;
      while (k < raw.length) {
        const ch = raw.charAt(k);
        if (q) {
          if (q === '"' && ch === '\\') k++;
          else if (ch === q) q = undefined;
        } else if (
          (ch === '"' || ch === "'") &&
          (k === 0 || ' :-[{,'.includes(raw.charAt(k - 1)))
        )
          q = ch;
        else if (
          ch === '#' &&
          (k === 0 || raw.charAt(k - 1) === ' ' || raw.charAt(k - 1) === '\t')
        ) {
          out.push({ start: offset + k, end: offset + raw.length });
          code = raw.slice(0, k);
          break;
        }
        k++;
      }
      if (
        /(?:^|[:-]\s)\s*[|>][+-]?\d*\s*$/.test(code.trimEnd()) ||
        /^\s*[|>][+-]?\d*\s*$/.test(code)
      )
        block = indent;
    }
    offset += raw.length + 1;
  }
  return out;
}

export function lineHashComments(text: string): Range[] {
  const out: Range[] = [];
  let offset = 0;
  for (const raw of text.split('\n')) {
    const k = raw.length - raw.trimStart().length;
    if (raw.charAt(k) === '#')
      out.push({ start: offset + k, end: offset + raw.length });
    offset += raw.length + 1;
  }
  return out;
}

type Interp = {
  open: string;
  strings: string[];
  hash: boolean;
  slash: boolean;
  heredoc: boolean;
};

function interpolating(text: string, cfg: Interp): Range[] {
  const out: Range[] = [];
  const stack: Array<
    { kind: 'code'; depth: number } | { kind: 'str'; q: string }
  > = [{ kind: 'code', depth: 0 }];
  let i = 0;
  while (i < text.length) {
    const top = stack[stack.length - 1]!;
    const ch = text.charAt(i);
    if (top.kind === 'str') {
      if (top.q === "''") {
        if (
          text.startsWith("'''", i) ||
          text.startsWith("''$", i) ||
          text.startsWith("''\\", i)
        )
          i += 3;
        else if (text.startsWith("''", i)) {
          stack.pop();
          i += 2;
        } else if (text.startsWith('${', i)) {
          stack.push({ kind: 'code', depth: 0 });
          i += 2;
        } else i++;
      } else if (ch === '\\') i += 2;
      else if (ch === top.q) {
        stack.pop();
        i++;
      } else if (
        text.startsWith(cfg.open, i) ||
        (cfg.heredoc && text.startsWith('%{', i))
      ) {
        stack.push({ kind: 'code', depth: 0 });
        i += 2;
      } else i++;
      continue;
    }
    if ((cfg.hash && ch === '#') || (cfg.slash && text.startsWith('//', i))) {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (text.startsWith('/*', i)) {
      const end = blockEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (
      cfg.heredoc &&
      /^<<-?([A-Za-z_]\w*)/.test(text.slice(i, i + 64))
    ) {
      const word = /^<<-?([A-Za-z_]\w*)/.exec(text.slice(i, i + 64))?.[1] ?? '';
      let j = lineEnd(text, i) + 1;
      while (j < text.length) {
        const end = lineEnd(text, j);
        if (text.slice(j, end).trim() === word) break;
        j = end + 1;
      }
      i = lineEnd(text, j);
    } else if (cfg.strings.some((q) => text.startsWith(q, i))) {
      const q = cfg.strings.find((s) => text.startsWith(s, i)) as string;
      stack.push({ kind: 'str', q });
      i += q.length;
    } else if (ch === '{') {
      top.depth++;
      i++;
    } else if (ch === '}') {
      if (top.depth === 0 && stack.length > 1) stack.pop();
      else top.depth--;
      i++;
    } else i++;
  }
  return out;
}

export const nixComments = (text: string) =>
  interpolating(text, {
    open: '${',
    strings: ["''", '"'],
    hash: true,
    slash: false,
    heredoc: false,
  });

export const hclComments = (text: string) =>
  interpolating(text, {
    open: '${',
    strings: ['"'],
    hash: true,
    slash: true,
    heredoc: true,
  });

export function tomlComments(text: string): Range[] {
  const out: Range[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '#') {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const close = text.indexOf(text.slice(i, i + 3), i + 3);
      i = close === -1 ? text.length : close + 3;
    } else if (ch === '"') i = quoted(text, i, '"', true, false);
    else if (ch === "'") i = quoted(text, i, "'", false, false);
    else i++;
  }
  return out;
}

export function hashQuotedComments(text: string, quotes = '"\''): Range[] {
  const out: Range[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '#' && (i === 0 || /\s/.test(text.charAt(i - 1)))) {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (quotes.includes(ch))
      i = quoted(text, i, ch, ch !== '`', ch === '`');
    else i++;
  }
  return out;
}

export function sqlComments(text: string): Range[] {
  const out: Range[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (text.startsWith('--', i)) {
      const end = lineEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (text.startsWith('/*', i)) {
      const end = blockEnd(text, i);
      out.push({ start: i, end });
      i = end;
    } else if (ch === '$' && /^\$\w*\$/.test(text.slice(i, i + 32))) {
      const tag = /^\$\w*\$/.exec(text.slice(i, i + 32))?.[0] ?? '$$';
      const close = text.indexOf(tag, i + tag.length);
      i = close === -1 ? text.length : close + tag.length;
    } else if (ch === "'" || ch === '"') i = quoted(text, i, ch, false);
    else i++;
  }
  return out;
}

export function cssComments(text: string): Range[] {
  return cLikeComments(text, { line: false });
}

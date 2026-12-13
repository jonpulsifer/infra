import { MONACO_BASE, monacoLoaderBase } from '../monaco-path.ts';

export interface MonacoModel {
  dispose(): void;
}

export interface MonacoRange {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}

export interface MonacoEditorInstance {
  getValue(): string;
  setValue(value: string): void;
  onDidChangeModelContent(listener: () => void): MonacoModel;
  updateOptions(options: Record<string, unknown>): void;
  layout(dimension?: { readonly width: number; readonly height: number }): void;
  addCommand(keybinding: number, handler: () => void): void;
  getSelection(): MonacoRange;
  executeEdits(
    source: string,
    edits: readonly {
      readonly range: MonacoRange;
      readonly text: string;
      readonly forceMoveMarkers?: boolean;
    }[],
  ): boolean;
  focus(): void;
  getAction(id: string): { run(): Promise<void> } | null;
  dispose(): void;
}

interface EditorThemeData {
  readonly base: 'vs' | 'vs-dark';
  readonly inherit: boolean;
  readonly colors: Record<string, string>;
  readonly rules: readonly {
    readonly token: string;
    readonly foreground?: string;
    readonly fontStyle?: string;
  }[];
}

export interface MonacoLanguage {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly extensions?: readonly string[];
  readonly filenames?: readonly string[];
}

export interface MonacoNamespace {
  readonly languages: {
    getLanguages(): readonly MonacoLanguage[];
  };
  readonly editor: {
    colorizeElement(
      node: HTMLElement,
      options: { mimeType: string; theme: string },
    ): Promise<void>;
    create(
      container: HTMLElement,
      options: Record<string, unknown>,
    ): MonacoEditorInstance;
    defineTheme(name: string, data: EditorThemeData): void;
    setTheme(theme: string): void;
  };
  readonly typescript: {
    readonly javascriptDefaults: {
      setCompilerOptions(options: Record<string, unknown>): void;
      addExtraLib(content: string, filePath?: string): MonacoModel;
      setDiagnosticsOptions(options: Record<string, unknown>): void;
    };
    readonly ScriptTarget: { readonly ESNext: number };
    readonly ModuleKind: { readonly ESNext: number };
    readonly ModuleResolutionKind: { readonly NodeJs: number };
  };
  readonly KeyMod: { readonly CtrlCmd: number };
  readonly KeyCode: { readonly KeyS: number };
}

const ENV_DTS = `
interface FunctionEnv {
  readonly [name: string]: string | undefined;
}
interface FunctionContext {
  waitUntil(promise: Promise<unknown>): void;
}
interface FunctionHandler {
  fetch(request: Request, env: FunctionEnv, ctx: FunctionContext): Response | Promise<Response>;
}
`;

interface AmdRequire {
  (deps: readonly string[], callback: () => void): void;
  config(options: { paths: Record<string, string> }): void;
}

function amdWindow(): { require: AmdRequire; monaco: MonacoNamespace } {
  return window as unknown as {
    require: AmdRequire;
    monaco: MonacoNamespace;
  };
}

function loadScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${MONACO_BASE}/loader.js`;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error('Failed to load the Monaco loader script'));
    document.head.append(script);
  });
}

function readTokens(ctx: CanvasRenderingContext2D) {
  const style = getComputedStyle(document.documentElement);
  const hex = (byte: number) => byte.toString(16).padStart(2, '0');
  const get = (name: string) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = style.getPropertyValue(name).trim();
    ctx.fillRect(0, 0, 1, 1);
    const rgba = ctx.getImageData(0, 0, 1, 1).data;
    return `#${Array.from(rgba.slice(0, rgba[3] === 255 ? 3 : 4), hex).join('')}`;
  };
  return {
    surface: get('--background'),
    surface2: get('--secondary'),
    ink: get('--foreground'),
    muted: get('--muted-foreground'),
    line: get('--border'),
    ring: get('--ring'),
    accent: get('--brand'),
    accentSoft: get('--sidebar-accent'),
    good: get('--status-live'),
    warn: get('--status-building'),
  };
}

function applyTheme(ns: MonacoNamespace): void {
  const dark = document.documentElement.classList.contains('dark');
  const ctx = document.createElement('canvas').getContext('2d', {
    willReadFrequently: true,
  });
  if (ctx === null) {
    ns.editor.setTheme(dark ? 'vs-dark' : 'vs');
    return;
  }
  const t = readTokens(ctx);
  ns.editor.defineTheme('kthx', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    colors: {
      'editor.background': t.surface,
      'editor.foreground': t.ink,
      'editorLineNumber.foreground': t.muted,
      'editorLineNumber.activeForeground': t.ink,
      'editorCursor.foreground': t.accent,
      'editor.selectionBackground': t.accentSoft,
      'editor.lineHighlightBackground': t.surface2,
      'editorIndentGuide.background1': t.line,
      'editorWidget.background': t.surface,
      'editorWidget.border': t.line,
      'editorSuggestWidget.background': t.surface,
      'editorSuggestWidget.selectedBackground': t.accentSoft,
      'editorHoverWidget.background': t.surface,
      'editorGutter.background': t.surface,
      'scrollbarSlider.background': `${t.ring}80`,
      focusBorder: t.accent,
      'editorBracketMatch.border': t.accent,
    },
    rules: [
      { token: 'comment', foreground: t.muted.slice(1), fontStyle: 'italic' },
      { token: 'keyword', foreground: t.accent.slice(1) },
      { token: 'string', foreground: t.good.slice(1) },
      { token: 'number', foreground: t.warn.slice(1) },
      { token: 'type', foreground: t.accent.slice(1) },
      { token: 'identifier', foreground: t.ink.slice(1) },
      { token: 'delimiter', foreground: t.ink.slice(1) },
    ],
  });
  ns.editor.setTheme('kthx');
}

function installDefaultOptions(ns: MonacoNamespace): void {
  const fontFamily =
    getComputedStyle(document.body).getPropertyValue('--font-mono').trim() ||
    'ui-monospace, SFMono-Regular, Menlo, monospace';
  const defaults: Record<string, unknown> = {
    fontFamily,
    fontSize: 13,
    lineHeight: 20,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderLineHighlight: 'line',
    padding: { top: 12, bottom: 12 },
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    bracketPairColorization: { enabled: true },
    tabSize: 2,
    formatOnType: true,
    formatOnPaste: true,
  };
  const create = ns.editor.create.bind(ns.editor);
  ns.editor.create = (container, options) =>
    create(container, { ...defaults, ...options });
}

function configure(ns: MonacoNamespace): void {
  const ts = ns.typescript;
  ts.javascriptDefaults.setCompilerOptions({
    allowJs: true,
    checkJs: true,
    allowNonTsExtensions: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    lib: ['esnext', 'dom', 'dom.iterable'],
    noEmit: true,
  });
  ts.javascriptDefaults.addExtraLib(ENV_DTS, 'file:///functions.d.ts');

  installDefaultOptions(ns);
  applyTheme(ns);
  new MutationObserver(() => applyTheme(ns)).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
}

let loading: Promise<MonacoNamespace> | null = null;

export async function loadMonaco(): Promise<MonacoNamespace> {
  if (loading) return loading;
  loading = loadScript().then(
    () =>
      new Promise<MonacoNamespace>((resolve) => {
        const { require } = amdWindow();
        require.config({ paths: { vs: monacoLoaderBase(location.origin) } });
        require(['vs/editor/editor.main'], () => {
          const { monaco } = amdWindow();
          configure(monaco);
          resolve(monaco);
        });
      }),
  );
  return loading;
}

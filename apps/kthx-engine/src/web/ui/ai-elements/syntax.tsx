import { refractor } from 'refractor';
import docker from 'refractor/docker';
import hcl from 'refractor/hcl';
import jsx from 'refractor/jsx';
import nix from 'refractor/nix';
import toml from 'refractor/toml';
import tsx from 'refractor/tsx';

for (const grammar of [docker, hcl, jsx, nix, toml, tsx]) {
  refractor.register(grammar);
}

const aliases = new Map([
  ['cjs', 'javascript'],
  ['mjs', 'javascript'],
  ['cts', 'typescript'],
  ['mts', 'typescript'],
  ['rs', 'rust'],
  ['shell', 'bash'],
  ['zsh', 'bash'],
  ['tf', 'hcl'],
  ['tfvars', 'hcl'],
]);

export function languageForPath(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (/^(dockerfile|containerfile)(\.|$)/.test(name)) return 'docker';
  if (name === 'makefile') return 'makefile';
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1) : undefined;
}

type Token = ReturnType<typeof refractor.highlight>['children'][number];

function renderTokens(tokens: Token[]) {
  return tokens.map((token, index) => {
    if (token.type === 'text') return token.value;
    if (token.type !== 'element') return null;
    const classes = token.properties.className;
    return (
      <span
        key={index}
        className={Array.isArray(classes) ? classes.join(' ') : undefined}
      >
        {renderTokens(token.children)}
      </span>
    );
  });
}

export function highlightCode(code: string, language: string | undefined) {
  if (!language || code.length > 50_000) return code;
  const label = language.toLowerCase();
  const grammar = aliases.get(label) ?? label;
  if (!refractor.registered(grammar)) return code;
  try {
    return (
      <span>{renderTokens(refractor.highlight(code, grammar).children)}</span>
    );
  } catch {
    return code;
  }
}

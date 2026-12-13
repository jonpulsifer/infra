import { useEffect, useRef } from 'react';
import { loadMonaco, type MonacoLanguage } from '../../client/monaco.ts';

export function resolveLanguage(
  languages: readonly MonacoLanguage[],
  label: string | undefined,
  filename: string | undefined,
): string | undefined {
  const language = label?.toLowerCase();
  const name = filename?.split('/').at(-1)?.toLowerCase() ?? '';
  return languages.find(({ id, aliases, filenames, extensions }) =>
    language
      ? id === language ||
        aliases?.some((alias) => alias.toLowerCase() === language)
      : filenames?.some((file) => file.toLowerCase() === name) ||
        extensions?.some((ext) => name.endsWith(ext)),
  )?.id;
}

export function HighlightedCode({
  code,
  language,
  filename,
}: {
  code: string;
  language?: string;
  filename?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    void loadMonaco()
      .then((monaco) => {
        if (!node?.isConnected) return;
        const mimeType = resolveLanguage(
          monaco.languages.getLanguages(),
          language,
          filename,
        );
        if (mimeType)
          return monaco.editor.colorizeElement(node, {
            mimeType,
            theme: 'kthx',
          });
      })
      .catch(() => {});
  }, [language, filename]);
  return <span ref={ref}>{code}</span>;
}

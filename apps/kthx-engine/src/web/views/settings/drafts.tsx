import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
} from 'react';
import { type SettingsPage, settingsRoute } from '../../settings-path.ts';
import { Button } from '../../ui/button.tsx';

type Page = SettingsPage['id'];
const Drafts = createContext<((id: string, page: Page | null) => void) | null>(
  null,
);

export function useSettingsDraft(page: Page, dirty: boolean) {
  const update = useContext(Drafts);
  const id = useId();
  useEffect(() => {
    if (!update || !dirty) return;
    update(id, page);
    return () => update(id, null);
  }, [dirty, id, page, update]);
}

export function SettingsDrafts({
  pages,
  onNavigate,
  children,
}: {
  pages: readonly SettingsPage[];
  onNavigate(path: string): void;
  children: ReactNode;
}) {
  const [entries, setEntries] = useState<Record<string, Page>>({});
  const update = useCallback((id: string, page: Page | null) => {
    setEntries((prev) => {
      const next = { ...prev };
      if (page) next[id] = page;
      else delete next[id];
      return next;
    });
  }, []);
  const unsaved = pages.filter((page) =>
    Object.values(entries).includes(page.id),
  );
  const dirty = unsaved.length > 0;
  useEffect(() => {
    if (!dirty || typeof location === 'undefined') return;
    let last = location.href;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const check = () => {
      const next = settingsRoute(location.pathname)?.page;
      if (
        next &&
        next.group !== 'kthx platform' &&
        pages.includes(next) &&
        !location.search
      ) {
        last = location.href;
        return;
      }
      if (!window.confirm('Leave settings and discard unsaved edits?'))
        history.pushState(null, '', last);
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('popstate', check, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('popstate', check, true);
    };
  }, [dirty, pages]);
  return (
    <Drafts.Provider value={update}>
      {dirty && (
        <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted px-3 py-1 text-sm">
          Unsaved changes:
          {unsaved.map((page) => (
            <Button
              size="sm"
              variant="ghost"
              key={page.id}
              onClick={() => onNavigate(`/settings/${page.id}`)}
            >
              {page.label}
            </Button>
          ))}
        </div>
      )}
      {children}
    </Drafts.Provider>
  );
}

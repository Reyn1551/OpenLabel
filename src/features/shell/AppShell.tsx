import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Moon, Settings, Sun, WifiOff } from 'lucide-react';
import { useSettings } from '@/core/settings';
import { useT } from '@/ui/i18n';
import { IconButton } from '@/ui/primitives';

export function AppShell() {
  const { t } = useT();
  const theme = useSettings((state) => state.theme);
  const update = useSettings((state) => state.update);
  const location = useLocation();
  const navigate = useNavigate();
  const matchExact = useMatch('/projects/:projectId');
  const matchNested = useMatch('/projects/:projectId/*');
  const inProject = Boolean(matchExact || matchNested);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    if (location.pathname === '/') document.title = 'OpenLabel';
  }, [location.pathname]);

  const isDark =
    theme === 'dark' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const toggleTheme = () => {
    void update({ theme: isDark ? 'light' : 'dark' });
  };

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)] text-[var(--fg)]">
      <a href="#main-content" className="skip-link">
        {t('nav.skip')}
      </a>
      {inProject ? null : (
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-5">
          <Link to="/" className="flex items-center gap-2 whitespace-nowrap rounded-md px-1 py-1 font-semibold">
            <span aria-hidden className="grid size-7 place-items-center">
              <img src={`${import.meta.env.BASE_URL}logo-light.svg`} alt="" width={28} height={28} className="size-7 dark:hidden" />
              <img src={`${import.meta.env.BASE_URL}logo-dark.svg`} alt="" width={28} height={28} className="hidden size-7 dark:block" />
            </span>
            <span className="text-[15px] tracking-tight">{t('app.name')}</span>
          </Link>
          <span className="hidden text-xs text-[var(--muted)] md:inline">{t('app.tagline')}</span>

          <nav aria-label="Primary" className="ml-auto flex items-center gap-1">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                `whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${
                  isActive
                    ? 'bg-[var(--accent-subtle)] font-medium text-[var(--accent-subtle-fg)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]'
                }`
              }
            >
              {t('nav.projects')}
            </NavLink>
            <span className="mx-1 hidden items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] sm:flex">
              <WifiOff className="size-3" aria-hidden />
              {online ? 'Local-first' : 'Offline'}
            </span>
            <IconButton label={isDark ? t('settings.theme.light') : t('settings.theme.dark')} onClick={toggleTheme} size="sm">
              {isDark ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
            </IconButton>
            <IconButton label={t('common.settings')} onClick={() => navigate('/settings')} size="sm">
              <Settings className="size-4" aria-hidden />
            </IconButton>
          </nav>
        </header>
      )}
      <main id="main-content" className="min-h-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  );
}

export function Page({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`h-full overflow-y-auto ${className}`}
      tabIndex={0}
      role="region"
      aria-label="Page content"
    >
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">{children}</div>
    </div>
  );
}

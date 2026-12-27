import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, Moon, MoreHorizontal, Pencil, Settings, Sun, Trash2 } from 'lucide-react';
import type { Project } from '@/core/types';
import { deleteProject, getProject, updateProject } from '@/core/repo';
import { useSettings } from '@/core/settings';
import { useT } from '@/ui/i18n';
import { Badge, Button, Field, IconButton, Input, Spinner } from '@/ui/primitives';
import { LazyConfirmDialog, LazyDialog, LazyMenu } from '@/ui/lazy';

export function ProjectShell() {
  const { projectId = '' } = useParams();
  const { t } = useT();
  const navigate = useNavigate();
  const theme = useSettings((state) => state.theme);
  const updateSettings = useSettings((state) => state.update);
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void getProject(projectId).then((found) => {
      if (cancelled) return;
      setProject(found ?? null);
      setName(found?.name ?? '');
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (project) document.title = `${project.name} · OpenLabel`;
  }, [project]);

  // Collaboration is optional and heavy, so it loads after the first paint.
  useEffect(() => {
    let cancelled = false;
    void import('@/collab/runtime')
      .then(({ ensureCollab }) => {
        if (!cancelled) return ensureCollab(projectId);
      })
      .catch(() => {
        // Collaboration is optional; the local studio keeps working without it.
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const isDark =
    theme === 'dark' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const toggleTheme = () => {
    void updateSettings({ theme: isDark ? 'light' : 'dark' });
  };

  if (loading) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6 text-[var(--muted)]" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div className="space-y-3">
          <p className="text-sm">Project not found.</p>
          <Button onClick={() => navigate('/')}>{t('nav.projects')}</Button>
        </div>
      </div>
    );
  }

  const tabs = [
    { to: 'annotate', label: t('studio.images') },
    { to: 'versions', label: t('versions.title') },
    { to: 'health', label: t('health.title') },
    { to: 'deploy', label: t('deploy.title') },
    { to: 'team', label: t('team.title') },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1 sm:h-11 sm:flex-nowrap sm:py-0">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial">
          <Link
            to="/"
            title={t('nav.projects')}
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)]"
          >
            <ChevronLeft className="size-4" aria-hidden />
            <span className="sr-only sm:not-sr-only">{t('nav.projects')}</span>
          </Link>
          <span className="hidden text-xs text-[var(--border-strong)] sm:inline" aria-hidden>
            /
          </span>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold sm:max-w-[26ch] sm:flex-initial">{project.name}</h1>
          <span className="hidden shrink-0 md:inline-flex">
            <Badge tone="accent">{t(`project.type.${project.type}` as const)}</Badge>
          </span>
        </div>

        <nav aria-label="Project sections" className="order-3 flex w-full items-center gap-1.5 overflow-x-auto pb-0.5 sm:order-none sm:ml-auto sm:w-auto sm:gap-0.5 sm:pb-0">
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              className={({ isActive }) =>
                `shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-[13px] transition-colors ${
                  isActive
                    ? 'bg-[var(--accent-subtle)] font-medium text-[var(--accent-subtle-fg)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]'
                }`
              }
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-1 sm:ml-2">
          <IconButton label={isDark ? t('settings.theme.light') : t('settings.theme.dark')} onClick={toggleTheme} size="sm">
            {isDark ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
          </IconButton>
          <IconButton label={t('common.settings')} onClick={() => navigate('/settings')} size="sm">
            <Settings className="size-4" aria-hidden />
          </IconButton>
          <LazyMenu
            label="Project actions"
            trigger={
              <IconButton label="Project actions" size="sm">
                <MoreHorizontal className="size-4" aria-hidden />
              </IconButton>
            }
            items={[
              { label: t('common.rename'), icon: <Pencil className="size-4" aria-hidden />, onSelect: () => setRenaming(true) },
              {
                label: t('common.delete'),
                destructive: true,
                icon: <Trash2 className="size-4" aria-hidden />,
                onSelect: () => setConfirmDelete(true),
              },
            ]}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <Outlet context={{ project, setProject }} />
      </div>

      <LazyDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={t('common.rename')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const clean = name.trim().slice(0, 120);
                void updateProject(project.id, { name: clean || project.name }).then((next) => {
                  setProject(next);
                  setName(next.name);
                  setRenaming(false);
                });
              }}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const clean = name.trim().slice(0, 120);
            void updateProject(project.id, { name: clean || project.name }).then((next) => {
              setProject(next);
              setName(next.name);
              setRenaming(false);
            });
          }}
        >
          <Field label={t('newProject.name')} htmlFor="rename-project">
            <Input id="rename-project" maxLength={120} value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          </Field>
        </form>
      </LazyDialog>

      <LazyConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('common.delete')}
        description={t('dashboard.deleteConfirm')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onConfirm={async () => {
          setDeleting(true);
          try {
            await deleteProject(project.id);
            setConfirmDelete(false);
            navigate('/');
          } finally {
            setDeleting(false);
          }
        }}
      />
    </div>
  );
}

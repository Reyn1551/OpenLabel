import { useEffect, useRef, useState } from 'react';
import { Database, Download, Globe2, Info, Moon, Palette, Sun, Trash2, Upload } from 'lucide-react';
import { useSettings, type Locale, type ThemeMode } from '@/core/settings';
import { deleteProject, listProjects, storageEstimate } from '@/core/repo';
import { exportWorkspaceSnapshot, importWorkspaceSnapshot } from '@/core/workspace';
import { useT, useToast } from '@/ui/i18n';
import { Button, Card, Spinner } from '@/ui/primitives';
import { ConfirmDialog, Select } from '@/ui/heavy';
import { Page } from '@/features/shell/AppShell';
import { downloadBlob, formatBytes } from '@/lib/utils';

const THEMES: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'settings.theme.system', icon: Globe2 },
  { value: 'light', label: 'settings.theme.light', icon: Sun },
  { value: 'dark', label: 'settings.theme.dark', icon: Moon },
];

export function SettingsPage() {
  const { t } = useT();
  const { notify } = useToast();
  const settings = useSettings();
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void storageEstimate().then(setStorage);
  }, [settings.theme]);

  const exportEverything = async () => {
    setBusy(true);
    try {
      const { payload, omittedBlobs } = await exportWorkspaceSnapshot();
      downloadBlob(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'openlabel-workspace.json');
      notify({
        title: t('settings.exportAll'),
        description: omittedBlobs > 0 ? t('settings.exportMetaOnly', { count: omittedBlobs }) : undefined,
        tone: omittedBlobs > 0 ? 'info' : 'success',
      });
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const importEverything = async (file: File) => {
    setBusy(true);
    try {
      const summary = await importWorkspaceSnapshot(file);
      setStorage(await storageEstimate());
      notify({
        title: t('settings.importAll'),
        description: t('settings.importSummary', {
          projects: summary.projects,
          images: summary.images,
          annotations: summary.annotations,
        }),
        tone: 'success',
      });
    } catch (error) {
      notify({
        title: t('settings.importInvalid'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  const deleteEverything = async () => {
    setBusy(true);
    try {
      const projects = await listProjects();
      for (const project of projects) await deleteProject(project.id);
      setStorage(await storageEstimate());
      notify({ title: t('settings.deleteAll'), tone: 'info' });
      setConfirmDeleteAll(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <header className="mb-5">
        <h1 className="text-xl font-semibold">{t('settings.title')}</h1>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
            <Palette className="size-4" aria-hidden />
            {t('settings.appearance')}
          </h2>
          <fieldset className="mb-4">
            <legend className="mb-2 text-[13px] font-medium">{t('settings.theme')}</legend>
            <div className="grid grid-cols-3 gap-2">
              {THEMES.map((theme) => {
                const Icon = theme.icon;
                return (
                  <label
                    key={theme.value}
                    className={`flex cursor-pointer flex-col items-center gap-1 rounded-lg border p-3 text-xs transition-colors ${
                      settings.theme === theme.value
                        ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--accent-subtle-fg)]'
                        : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="theme"
                      className="sr-only"
                      checked={settings.theme === theme.value}
                      onChange={() => void settings.update({ theme: theme.value })}
                    />
                    <Icon className="size-4" aria-hidden />
                    {t(theme.label as 'settings.theme.system')}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <label className="mb-3 block space-y-1">
            <span className="text-[13px] font-medium">{t('settings.language')}</span>
            <Select<Locale>
              label={t('settings.language')}
              value={settings.locale}
              onChange={(value) => void settings.update({ locale: value })}
              options={[
                { value: 'en', label: 'English' },
                { value: 'id', label: 'Bahasa Indonesia' },
              ]}
            />
          </label>

          <label className="mb-3 block space-y-1">
            <span className="text-[13px] font-medium">{t('settings.density')}</span>
            <Select<'comfortable' | 'compact'>
              label={t('settings.density')}
              value={settings.density}
              onChange={(value) => void settings.update({ density: value })}
              options={[
                { value: 'comfortable', label: t('settings.density.comfortable') },
                { value: 'compact', label: t('settings.density.compact') },
              ]}
            />
          </label>

          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t('settings.motion')}</span>
            <input
              type="checkbox"
              checked={settings.reduceMotion === 'on'}
              onChange={(event) => void settings.update({ reduceMotion: event.target.checked ? 'on' : 'system' })}
              className="size-4 accent-[var(--accent)]"
            />
          </label>
        </Card>

        <Card>
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
            <Database className="size-4" aria-hidden />
            {t('settings.data')}
          </h2>
          <p className="mb-3 text-xs text-[var(--muted)]">
            {storage
              ? `${t('settings.storage')}: ${formatBytes(storage.usage)} / ${formatBytes(storage.quota)}`
              : t('common.loading')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              icon={busy ? <Spinner className="size-4" /> : <Download className="size-4" aria-hidden />}
              onClick={() => void exportEverything()}
              disabled={busy}
            >
              {t('settings.exportAll')}
            </Button>
            <Button
              variant="secondary"
              icon={<Upload className="size-4" aria-hidden />}
              onClick={() => restoreInputRef.current?.click()}
              disabled={busy}
            >
              {t('settings.importAll')}
            </Button>
            <input
              ref={restoreInputRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              aria-label={t('settings.importAll')}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void importEverything(file);
              }}
            />
            <Button
              variant="danger"
              icon={<Trash2 className="size-4" aria-hidden />}
              onClick={() => setConfirmDeleteAll(true)}
              disabled={busy}
            >
              {t('settings.deleteAll')}
            </Button>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <Info className="size-4" aria-hidden />
            {t('settings.about')}
          </h2>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-[var(--muted)]">{t('settings.version')}</dt>
              <dd className="font-mono">{__APP_VERSION__}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted)]">{t('app.name')}</dt>
              <dd>{t('app.tagline')}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-[var(--muted)]">
            Apache-2.0 · Local-first: images, annotations and models stay in this browser&apos;s IndexedDB.
          </p>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmDeleteAll}
        onOpenChange={setConfirmDeleteAll}
        title={t('settings.deleteAll')}
        description={t('settings.deleteAllConfirm')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={busy}
        onConfirm={deleteEverything}
      />
    </Page>
  );
}
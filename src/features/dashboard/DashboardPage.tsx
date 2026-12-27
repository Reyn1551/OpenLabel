import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Boxes,
  Database,
  Image as ImageIcon,
  ImagePlus,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Project, ProjectType } from '@/core/types';
import {
  createProject,
  deleteProject,
  projectSummaries,
  putAnnotations,
  storageEstimate,
  uid,
  now,
  type ProjectSummary,
} from '@/core/repo';
import { filesFromDataTransfer, importFiles } from '@/core/import';
import { generateSampleScenes, SAMPLE_CLASSES } from '@/core/samples';
import { useT, useToast } from '@/ui/i18n';
import { Badge, Button, EmptyState, Field, IconButton, Input, Spinner } from '@/ui/primitives';
import { listJoined, type JoinedProject } from '@/collab/remember';
import { LazyConfirmDialog, LazyDialog, LazyMenu } from '@/ui/lazy';
import { Page } from '@/features/shell/AppShell';
import { useThumb } from '@/features/studio/useThumb';
import { dataUrlToBlob, formatBytes, formatDate, formatPercent } from '@/lib/utils';

const PROJECT_TYPES: ProjectType[] = [
  'object-detection',
  'instance-segmentation',
  'keypoint',
  'classification',
];

export function DashboardPage() {
  const { t } = useT();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [joined, setJoined] = useState<JoinedProject[]>([]);
  const [summaries, setSummaries] = useState<ProjectSummary[] | null>(null);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState(false);
  const [importingDrop, setImportingDrop] = useState(false);

  const refresh = async () => {
    setSummaries(await projectSummaries());
    setJoined(await listJoined());
    setStorage(await storageEstimate());
  };

  useEffect(() => {
    void refresh();
  }, []);

  const handleDropFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setImportingDrop(true);
    try {
      const first = files[0]?.name ?? '';
      const inferred = first.includes('/') ? first.split('/')[0] : first.replace(/\.[^.]+$/, '');
      const project = await createProject({
        name: inferred?.trim() || t('dashboard.importedProject'),
        type: 'object-detection',
      });
      const result = await importFiles(project.id, files);
      if (result.added.length === 0) {
        await deleteProject(project.id);
        notify({
          title: result.errors[0]?.message ?? t('studio.noImagesDescription'),
          tone: 'error',
        });
        return;
      }
      notify({ title: t('studio.uploaded', { count: result.added.length }), tone: 'success' });
      for (const error of result.errors.slice(0, 3)) {
        notify({ title: error.name, description: error.message, tone: 'error' });
      }
      navigate(`/projects/${project.id}/annotate`);
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setImportingDrop(false);
    }
  };

  const loadDemo = async () => {
    setLoadingDemo(true);
    try {
      const project = await createProject({
        name: 'Demo: industrial parts',
        type: 'object-detection',
        classes: [...SAMPLE_CLASSES],
        description: 'Synthetic parts generated in the browser. Annotate more, then train Auto Label.',
      });
      const scenes = await generateSampleScenes(16);
      const files: File[] = [];
      for (const scene of scenes) {
        const blob = dataUrlToBlob(scene.pngDataUrl);
        files.push(new File([blob], scene.name, { type: 'image/png' }));
      }
      const result = await importFiles(project.id, files);
      const byName = new Map(scenes.map((scene) => [scene.name, scene]));
      const classByName = new Map(project.classes.map((cls) => [cls.name, cls.id]));
      const annotations = [];
      // Only the first seven images start annotated, so the auto-label loop is visible.
      for (const meta of result.added.slice(0, 7)) {
        const scene = byName.get(meta.name);
        if (!scene) continue;
        for (const label of scene.labels) {
          const classId = classByName.get(label.className);
          if (!classId) continue;
          annotations.push({
            id: uid('ann'),
            projectId: project.id,
            imageId: meta.id,
            classId,
            geometry: { kind: 'bbox' as const, ...label.box },
            attributes: {},
            source: 'human' as const,
            createdAt: now(),
            updatedAt: now(),
          });
        }
      }
      await putAnnotations(annotations);
      await refresh();
      notify({ title: 'Demo dataset ready', description: `${result.added.length} images, ${annotations.length} annotations`, tone: 'success' });
      navigate(`/projects/${project.id}/annotate`);
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setLoadingDemo(false);
    }
  };

  const filteredSummaries = useMemo(() => {
    if (!summaries) return null;
    const term = query.trim().toLowerCase();
    if (!term) return summaries;
    return summaries.filter(
      (summary) =>
        summary.project.name.toLowerCase().includes(term) ||
        summary.project.description.toLowerCase().includes(term),
    );
  }, [summaries, query]);

  const featured = filteredSummaries && filteredSummaries.length > 0 ? filteredSummaries[0] : null;
  const secondary = filteredSummaries && filteredSummaries.length > 1 ? filteredSummaries.slice(1) : [];

  return (
    <div
      className="relative min-h-full"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(false);
        void filesFromDataTransfer(event.dataTransfer).then((files) => handleDropFiles(files));
      }}
    >
    <Page>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('dashboard.title')}</h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--muted)]">{t('dashboard.subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            icon={loadingDemo ? <Spinner className="size-4" /> : <Sparkles className="size-4" aria-hidden />}
            onClick={() => void loadDemo()}
            disabled={loadingDemo || importingDrop}
          >
            {t('dashboard.loadSample')}
          </Button>
          <Button
            variant="primary"
            icon={<Plus className="size-4" aria-hidden />}
            onClick={() => setCreating(true)}
            disabled={importingDrop}
          >
            {t('dashboard.newProject')}
          </Button>
        </div>
      </header>

      {summaries && summaries.length >= 4 ? (
        <div className="relative mb-4 max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('dashboard.searchProjects')}
            aria-label={t('dashboard.searchProjects')}
            className="h-9 pl-8 text-xs"
          />
        </div>
      ) : null}

      {summaries === null || importingDrop ? (
        <div className="grid place-items-center py-20">
          <Spinner className="size-6 text-[var(--muted)]" />
        </div>
      ) : summaries.length === 0 ? (
        <EmptyState
          title={t('dashboard.emptyTitle')}
          description={t('dashboard.emptyDescription')}
          icon={<Boxes className="size-5" aria-hidden />}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)}>
                {t('dashboard.newProject')}
              </Button>
              <Button variant="secondary" onClick={() => void loadDemo()} disabled={loadingDemo}>
                {t('dashboard.loadSample')}
              </Button>
            </div>
          }
        />
      ) : !featured ? (
        <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-8 text-center text-sm text-[var(--muted)]">
          {t('dashboard.noMatches')}
        </p>
      ) : (
        <div className={secondary.length > 0 ? 'grid gap-5 lg:grid-cols-[1.35fr_1fr]' : 'block'}>
          <FeaturedProjectCard
            summary={featured}
            joined={joined.find((entry) => entry.projectId === featured.project.id)}
            wide={secondary.length === 0}
            onDelete={() => setPendingDelete(featured.project)}
          />

          {secondary.length > 0 ? (
            <section
              aria-label={t('nav.projects')}
              className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
            >
              <ul className="divide-y divide-[var(--border)]">
                {secondary.map((summary) => (
                  <li key={summary.project.id}>
                    <CompactProjectRow
                      summary={summary}
                      joined={joined.find((entry) => entry.projectId === summary.project.id)}
                      onDelete={() => setPendingDelete(summary.project)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}

      {storage ? (
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-4 text-xs text-[var(--muted)]">
          <Database className="size-4" aria-hidden />
          <span className="font-medium text-[var(--fg)]">{t('dashboard.storage')}</span>
          <span className="tabular-nums">
            {t('dashboard.storageDetail', {
              used: formatBytes(storage.usage),
              quota: formatBytes(storage.quota),
            })}
          </span>
          <span className="ml-auto">{t('settings.offlineReady')}</span>
        </div>
      ) : null}

      {creating ? (
        <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={(project) => navigate(`/projects/${project.id}/annotate`)} />
      ) : null}

      <LazyConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title={pendingDelete ? `${t('common.delete')} ${pendingDelete.name}` : t('common.delete')}
        description={t('dashboard.deleteConfirm')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onConfirm={async () => {
          if (!pendingDelete) return;
          setDeleting(true);
          try {
            await deleteProject(pendingDelete.id);
            await refresh();
            setPendingDelete(null);
          } finally {
            setDeleting(false);
          }
        }}
      />
    </Page>
    {dragging ? (
      <div
        className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-[var(--scrim)] p-6"
        aria-hidden
      >
        <div className="rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] px-10 py-8 text-center">
          <ImagePlus className="mx-auto mb-2 size-8 text-[var(--accent)]" aria-hidden />
          <p className="text-sm font-semibold">{t('dashboard.dropCreate')}</p>
          <p className="mt-1 text-xs text-[var(--muted)]">{t('studio.dropHint')}</p>
        </div>
      </div>
    ) : null}
    </div>
  );
}

function FeaturedProjectCard({
  summary,
  joined,
  wide,
  onDelete,
}: {
  summary: ProjectSummary;
  joined?: JoinedProject;
  wide: boolean;
  onDelete: () => void;
}) {
  const { t } = useT();
  const { project, imageCount, annotationCount, versionCount, previewImageIds, latestF1 } = summary;
  const minAnnotations = project.autoLabel?.minAnnotations ?? 10;
  const progress = Math.min(100, Math.round((annotationCount / Math.max(1, minAnnotations)) * 100));

  return (
    <article
      className={
        wide
          ? 'grid gap-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-[1.2fr_1fr] sm:p-5'
          : 'flex flex-col justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5'
      }
    >
      <Link
        to={`/projects/${project.id}/annotate`}
        aria-label={`${t('dashboard.open')}: ${project.name}`}
        className="block overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-2)]"
      >
        <ProjectPreviewGrid previewImageIds={previewImageIds} />
      </Link>

      <div className="flex flex-col justify-between gap-3">
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent">{t(`project.type.${project.type}` as const)}</Badge>
              {latestF1 !== undefined ? (
                <Badge tone="success">F1 {formatPercent(latestF1, 0)}</Badge>
              ) : null}
              {joined ? <Badge tone="neutral">{t('dashboard.joined')}</Badge> : null}
            </div>
            <LazyMenu
              label={`Actions for ${project.name}`}
              trigger={
                <IconButton label={`Actions for ${project.name}`} size="sm">
                  <MoreHorizontal className="size-4" aria-hidden />
                </IconButton>
              }
              items={[
                {
                  label: t('common.delete'),
                  destructive: true,
                  icon: <Trash2 className="size-4" aria-hidden />,
                  onSelect: onDelete,
                },
              ]}
            />
          </div>

          <h2 className="mt-2.5 truncate text-lg font-semibold tracking-tight">
            <Link to={`/projects/${project.id}/annotate`} className="hover:text-[var(--accent)] hover:underline">
              {project.name}
            </Link>
          </h2>
          <p className="mt-1 line-clamp-2 text-sm text-[var(--muted)]">
            {project.description || t('dashboard.subtitle')}
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--muted)]">{t('autolabel.progress', { count: annotationCount, required: minAnnotations })}</span>
              <span className="font-mono font-medium tabular-nums text-[var(--fg)]">{progress}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
              <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200" style={{ width: `${progress}%` }} />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[var(--muted)]">
            <span className="font-mono tabular-nums">
              {imageCount} {t('common.images')} · {annotationCount} {t('common.annotations')} · {versionCount} {t('versions.title').toLowerCase()}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs">
            <span className="text-[var(--muted)]">{t('dashboard.lastUpdated', { date: formatDate(project.updatedAt) })}</span>
            <div className="flex items-center gap-3">
              {joined?.room && joined.host ? (
                <Link
                  to={`/join?room=${encodeURIComponent(joined.room)}&host=${encodeURIComponent(joined.host)}&p=${encodeURIComponent(project.id)}&n=${encodeURIComponent(project.name)}`}
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  {t('dashboard.rejoin')}
                </Link>
              ) : null}
              <Link
                to={`/projects/${project.id}/annotate`}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                {t('dashboard.open')}
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}

function CompactProjectRow({
  summary,
  joined,
  onDelete,
}: {
  summary: ProjectSummary;
  joined?: JoinedProject;
  onDelete: () => void;
}) {
  const { t } = useT();
  const { project, imageCount, annotationCount, previewImageIds, latestF1 } = summary;
  const minAnnotations = project.autoLabel?.minAnnotations ?? 10;
  const progress = Math.min(100, Math.round((annotationCount / Math.max(1, minAnnotations)) * 100));

  return (
    <div className="flex items-center gap-3 p-3.5 transition-colors hover:bg-[var(--surface-2)]/50">
      <Link
        to={`/projects/${project.id}/annotate`}
        aria-label={`${t('dashboard.open')}: ${project.name}`}
        className="w-20 shrink-0 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-2)]"
      >
        <ThumbTile imageId={previewImageIds[0] ?? null} aspect="aspect-[4/3]" />
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <h3 className="truncate text-sm font-semibold">
            <Link to={`/projects/${project.id}/annotate`} className="hover:text-[var(--accent)] hover:underline">
              {project.name}
            </Link>
          </h3>
          {latestF1 !== undefined ? (
            <Badge tone="success">F1 {formatPercent(latestF1, 0)}</Badge>
          ) : null}
          {joined ? <Badge tone="neutral">{t('dashboard.joined')}</Badge> : null}
        </div>
        <p className="mt-0.5 truncate text-xs tabular-nums text-[var(--muted)]">
          {imageCount} {t('common.images')} · {annotationCount} {t('common.annotations')} · {progress}%
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Link
          to={`/projects/${project.id}/annotate`}
          className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
        >
          {t('dashboard.open')}
          <ArrowRight className="size-3" aria-hidden />
        </Link>
        <LazyMenu
          label={`Actions for ${project.name}`}
          trigger={
            <IconButton label={`Actions for ${project.name}`} size="sm">
              <MoreHorizontal className="size-4" aria-hidden />
            </IconButton>
          }
          items={[
            {
              label: t('common.delete'),
              destructive: true,
              icon: <Trash2 className="size-4" aria-hidden />,
              onSelect: onDelete,
            },
          ]}
        />
      </div>
    </div>
  );
}

function ProjectPreviewGrid({ previewImageIds }: { previewImageIds: string[] }) {
  if (previewImageIds.length >= 3) {
    return (
      <div className="grid aspect-[16/10] grid-cols-2 grid-rows-2 gap-0.5 bg-[var(--border)]">
        {previewImageIds.slice(0, 4).map((id) => (
          <ThumbTile key={id} imageId={id} aspect="size-full" />
        ))}
        {previewImageIds.length === 3 ? (
          <div className="grid place-items-center bg-[var(--surface-2)] text-[var(--muted)]">
            <ImageIcon className="size-4" aria-hidden />
          </div>
        ) : null}
      </div>
    );
  }
  return <ThumbTile imageId={previewImageIds[0] ?? null} aspect="aspect-[16/10]" />;
}

function ThumbTile({ imageId, aspect }: { imageId: string | null; aspect: string }) {
  const url = useThumb(imageId);
  return (
    <div className={`grid w-full place-items-center overflow-hidden bg-[var(--surface-2)] ${aspect}`}>
      {url ? (
        <img src={url} alt="" className="size-full object-cover" loading="lazy" />
      ) : (
        <ImageIcon className="size-5 text-[var(--muted)]" aria-hidden />
      )}
    </div>
  );
}

function NewProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (project: Project) => void;
}) {
  const { t } = useT();
  const [name, setName] = useState('');
  const [type, setType] = useState<ProjectType>('object-detection');
  const [classes, setClasses] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setName('');
      setClasses('');
      setType('object-detection');
      setError(null);
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim()) {
      setError(t('newProject.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      const project = await createProject({
        name,
        type,
        classes: classes
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      });
      onOpenChange(false);
      onCreated(project);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LazyDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('newProject.title')}
      description={t('newProject.description')}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>
            {t('newProject.create')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t('newProject.name')} htmlFor="project-name" error={error ?? undefined}>
          <Input
            id="project-name"
            autoFocus
            maxLength={120}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            placeholder={t('newProject.namePlaceholder')}
          />
        </Field>

        <fieldset>
          <legend className="mb-2 text-[13px] font-medium">{t('newProject.type')}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PROJECT_TYPES.map((option) => (
              <label
                key={option}
                className={`flex cursor-pointer gap-2 rounded-lg border p-3 text-sm transition-colors ${
                  type === option
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                    : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                }`}
              >
                <input
                  type="radio"
                  name="project-type"
                  value={option}
                  checked={type === option}
                  onChange={() => setType(option)}
                  className="mt-1 accent-[var(--accent)]"
                />
                <span>
                  <span className="block font-medium text-[var(--fg)]">{t(`project.type.${option}` as const)}</span>
                  <span className="mt-0.5 block text-xs text-[var(--muted)]">
                    {t(`project.type.${option}.help` as const)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <Field label={t('newProject.classes')} hint={t('newProject.classesHint')} htmlFor="project-classes">
          <Input
            id="project-classes"
            value={classes}
            onChange={(event) => setClasses(event.target.value)}
            placeholder="pallet, forklift, person"
          />
        </Field>
      </form>
    </LazyDialog>
  );
}

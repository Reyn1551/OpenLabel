import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FolderOpen, ImagePlus, MoreHorizontal, Search, Trash2, Upload } from 'lucide-react';
import type { ImageMeta } from '@/core/types';
import { useStudio } from '@/core/store';
import { useT } from '@/ui/i18n';
import { Button, IconButton, Input, Spinner } from '@/ui/primitives';
import { ConfirmDialog, Menu, Select } from '@/ui/heavy';
import { cn } from '@/lib/utils';
import { useThumb } from './useThumb';

export type ImageRailFilter = 'all' | 'unlabeled' | 'predictions' | 'mine' | 'undone';
type Sort = 'created' | 'name' | 'annotations';

export function ImageRail({
  onUpload,
  uploading,
  onOpenFolder,
  initialFilter = 'all',
  peerId,
  claims,
  done,
  peerNames,
}: {
  onUpload: () => void;
  uploading: boolean;
  onOpenFolder?: () => void;
  initialFilter?: ImageRailFilter;
  peerId?: string;
  claims?: Map<string, string | null>;
  done?: Map<string, boolean>;
  peerNames?: Map<string, string>;
}) {
  const { t } = useT();
  const images = useStudio((state) => state.images);
  const selectedImageId = useStudio((state) => state.selectedImageId);
  const predictions = useStudio((state) => state.predictions);
  const importProgress = useStudio((state) => state.importProgress);
  const selectImage = useStudio((state) => state.selectImage);
  const deleteImage = useStudio((state) => state.deleteImage);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ImageRailFilter>(initialFilter);
  const [sort, setSort] = useState<Sort>('created');
  const [pendingDelete, setPendingDelete] = useState<ImageMeta | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const filtered = images.filter((image) => {
      if (term && !image.name.toLowerCase().includes(term) && !image.tags.some((tag) => tag.toLowerCase().includes(term))) {
        return false;
      }
      if (filter === 'unlabeled') return image.annotationCount === 0;
      if (filter === 'predictions') return (predictions[image.id] ?? []).length > 0;
      if (filter === 'mine') return Boolean(peerId && claims?.get(image.hash) === peerId);
      if (filter === 'undone') return done?.get(image.hash) !== true;
      return true;
    });
    const sorted = [...filtered];
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'annotations') sorted.sort((a, b) => b.annotationCount - a.annotationCount);
    else sorted.sort((a, b) => b.createdAt - a.createdAt);
    return sorted;
  }, [images, predictions, query, filter, sort, peerId, claims, done]);

  const confirmRemoveImage = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteImage(pendingDelete.id);
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section
      aria-label={t('studio.images')}
      className="flex h-full min-h-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="space-y-2 border-b border-[var(--border)] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold">
            {t('studio.images')} <span className="font-normal tabular-nums text-[var(--muted)]">({images.length})</span>
          </h2>
          <Button
            size="sm"
            variant="primary"
            icon={<ImagePlus className="size-3.5" aria-hidden />}
            onClick={onUpload}
            loading={uploading}
          >
            {t('studio.addImages')}
          </Button>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (query) setQuery('');
                else event.currentTarget.blur();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            placeholder={t('studio.filterSearch')}
            aria-label={t('studio.filterSearch')}
            className="h-8 pl-8 text-xs"
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Select<ImageRailFilter>
            label={t('studio.filterAll')}
            value={filter}
            onChange={setFilter}
            className="h-8 px-2 text-xs"
            options={[
              { value: 'all', label: t('studio.filterAll') },
              { value: 'unlabeled', label: t('studio.filterUnlabeled') },
              { value: 'predictions', label: 'Suggestions' },
              { value: 'mine', label: t('studio.filterMine') },
              { value: 'undone', label: t('studio.filterUndone') },
            ]}
          />
          <Select<Sort>
            label={t('studio.sort')}
            value={sort}
            onChange={setSort}
            className="h-8 px-2 text-xs"
            options={[
              { value: 'created', label: t('studio.sort.created') },
              { value: 'name', label: t('studio.sort.name') },
              { value: 'annotations', label: t('studio.sort.annotations') },
            ]}
          />
        </div>
      </div>

      <ul className="grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto p-2.5" aria-label={t('studio.images')}>
        {visible.map((image) => {
          const selected = image.id === selectedImageId;
          const suggestionCount = (predictions[image.id] ?? []).length;
          const owner = claims?.get(image.hash) ?? null;
          const isDone = done?.get(image.hash) === true;
          const ownerLabel =
            owner === null
              ? null
              : owner === peerId
                ? t('team.you')
                : peerNames?.get(owner) || (owner.length > 6 ? `${owner.slice(0, 6)}…` : owner);
          return (
            <li key={image.id} className="group relative">
              <button
                type="button"
                aria-pressed={selected}
                aria-current={selected ? 'true' : undefined}
                onClick={() => selectImage(image.id)}
                className={cn(
                  'flex w-full flex-col overflow-hidden rounded-lg border text-left transition-[border-color,background-color] duration-150',
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] ring-1 ring-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]',
                )}
              >
                <Thumb imageId={image.id} name={image.name} />
                <span className="w-full space-y-0.5 px-2 py-1.5">
                  <span className="block truncate text-[12px] font-medium text-[var(--fg)]">{image.name}</span>
                  <span className="block truncate text-[11px] tabular-nums text-[var(--muted)]">
                    {image.annotationCount} {t(image.annotationCount === 1 ? 'common.annotation.one' : 'common.annotation.other')}
                  </span>
                </span>
              </button>
              <div aria-hidden className="pointer-events-none absolute left-1.5 top-1.5 flex max-w-[calc(100%-2.5rem)] flex-wrap items-center gap-1">
                {isDone ? (
                  <span className="inline-flex items-center rounded bg-[var(--success-bg)] p-0.5 text-[var(--success)] shadow-[var(--elev-1)]">
                    <CheckCircle2 className="size-3" />
                  </span>
                ) : null}
                {ownerLabel ? (
                  <span
                    className={cn(
                      'truncate rounded px-1.5 py-0.5 text-[10px] font-medium shadow-[var(--elev-1)]',
                      owner === peerId
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--surface)] text-[var(--fg)]',
                    )}
                  >
                    {ownerLabel}
                  </span>
                ) : null}
                {suggestionCount > 0 ? (
                  <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-subtle-fg)] shadow-[var(--elev-1)]">
                    {suggestionCount} auto
                  </span>
                ) : null}
              </div>
              <div className="absolute right-1 top-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <Menu
                  label={`Actions for ${image.name}`}
                  trigger={
                    <IconButton
                      label={`Actions for ${image.name}`}
                      size="sm"
                      className="size-7 bg-[var(--surface)] shadow-[var(--elev-1)]"
                    >
                      <MoreHorizontal className="size-3.5" aria-hidden />
                    </IconButton>
                  }
                  items={[
                    {
                      label: t('common.delete'),
                      destructive: true,
                      icon: <Trash2 className="size-4" aria-hidden />,
                      onSelect: () => setPendingDelete(image),
                    },
                  ]}
                />
              </div>
            </li>
          );
        })}
      </ul>

      {visible.length === 0 ? (
        <p className="px-3 pb-4 text-xs text-[var(--muted)]">
          {images.length === 0 ? t('studio.noImagesDescription') : 'No images match this filter.'}
        </p>
      ) : null}

      <div className="space-y-1 border-t border-[var(--border)] p-2">
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-start"
          icon={uploading ? <Spinner className="size-4" /> : <Upload className="size-4" aria-hidden />}
          onClick={onUpload}
          disabled={uploading}
        >
          {uploading && importProgress
            ? t('studio.uploading', { done: importProgress.done, total: importProgress.total })
            : t('studio.addImages')}
        </Button>
        {onOpenFolder ? (
          <Button
            size="sm"
            variant="ghost"
            className="w-full justify-start"
            icon={<FolderOpen className="size-4" aria-hidden />}
            onClick={onOpenFolder}
            title={t('studio.openFolderHint')}
          >
            {t('studio.openFolder')}
          </Button>
        ) : null}
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title={t('common.delete')}
        description={pendingDelete ? `${t('common.delete')} ${pendingDelete.name}?` : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onConfirm={confirmRemoveImage}
      />
    </section>
  );
}

function Thumb({ imageId, name }: { imageId: string; name: string }) {
  const url = useThumb(imageId);
  return (
    <span className="grid aspect-[4/3] w-full place-items-center overflow-hidden bg-[var(--surface-2)]">
      {url ? (
        <img src={url} alt="" className="size-full object-cover" loading="lazy" />
      ) : (
        <span className="text-xs font-medium text-[var(--muted)]" aria-hidden>
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
    </span>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  ImagePlus,
  Images,
  Lock,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { Geometry } from '@/core/types';
import { useStudio, type Tool } from '@/core/store';
import { useCollab } from '@/collab/useCollab';
import { materialize } from '@/collab/state';
import type { Op } from '@/collab/types';
import { filesFromDataTransfer } from '@/core/import';
import { directoryPickerSupport, pickImageFolder } from '@/core/fs-access';
import { useT, useAnnouncer, useToast } from '@/ui/i18n';
import { Button, EmptyState, IconButton, Spinner } from '@/ui/primitives';
import { Dialog } from '@/ui/heavy';
import { cn, formatPercent } from '@/lib/utils';
import { CanvasStage } from './CanvasStage';
import { ImageRail, type ImageRailFilter } from './ImageRail';
import { InspectorPanel } from './InspectorPanel';
import { Toolbar } from './Toolbar';
import { ClassDialog } from './ClassDialog';
import { ShortcutsDialog } from './ShortcutsDialog';
import { useImageBitmap } from './useThumb';

const TOOL_KEYS: Record<string, Tool> = {
  v: 'select',
  b: 'box',
  p: 'polygon',
  k: 'keypoint',
  f: 'freehand',
  w: 'wand',
  h: 'pan',
};

/**
 * Moves the selection by one image and returns whether it moved.
 *
 * Shared by the keyboard handler and the prev/next buttons so both agree on the
 * bounds. `A`/`D` are the primary keys (home row, left hand, on every layout);
 * `[`/`]` still work as an alternative.
 */
function stepImage(delta: number): boolean {
  const { images, selectedImageId, selectImage } = useStudio.getState();
  const index = images.findIndex((item) => item.id === selectedImageId);
  if (index < 0) return false;
  const next = index + delta;
  if (next < 0 || next >= images.length) return false;
  selectImage(images[next].id);
  return true;
}

const VALID_FILTERS = new Set<ImageRailFilter>(['all', 'unlabeled', 'predictions', 'mine', 'undone']);
const VALID_TABS = new Set(['annotations', 'autolabel', 'image']);

export function StudioPage() {
  const { projectId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const requestedImageId = searchParams.get('image') ?? undefined;
  const rawFilter = searchParams.get('filter') ?? '';
  const initialFilter: ImageRailFilter = VALID_FILTERS.has(rawFilter as ImageRailFilter)
    ? (rawFilter as ImageRailFilter)
    : 'all';
  const rawTab = searchParams.get('tab') ?? '';
  const requestedTab = VALID_TABS.has(rawTab) ? rawTab : null;
  const { t } = useT();
  const { notify } = useToast();
  const { announce, region } = useAnnouncer();
  const { runtime: collabRuntime, snapshot: collabSnapshot, blobProgress } = useCollab(projectId);
  const mergedCollab = useMemo(
    () => (collabSnapshot ? materialize(collabSnapshot.state) : null),
    [collabSnapshot],
  );
  const peerId = collabRuntime?.session.peer ?? '';
  const load = useStudio((state) => state.load);
  const unload = useStudio((state) => state.unload);
  const project = useStudio((state) => state.project);
  const images = useStudio((state) => state.images);
  const annotations = useStudio((state) => state.annotations);
  const selectedImageId = useStudio((state) => state.selectedImageId);
  const selectedAnnotationId = useStudio((state) => state.selectedAnnotationId);
  const tool = useStudio((state) => state.tool);
  const zoom = useStudio((state) => state.zoom);
  const pan = useStudio((state) => state.pan);
  const activeClassId = useStudio((state) => state.activeClassId);
  const showAnnotations = useStudio((state) => state.showAnnotations);
  const showConfidence = useStudio((state) => state.showConfidence);
  const predictions = useStudio((state) => state.predictions);
  const model = useStudio((state) => state.model);
  const training = useStudio((state) => state.training);
  const fitNonce = useStudio((state) => state.fitNonce);
  const loading = useStudio((state) => state.loading);
  const addClass = useStudio((state) => state.addClass);
  const importImages = useStudio((state) => state.importImages);
  const addAnnotation = useStudio((state) => state.addAnnotation);
  const updateAnnotation = useStudio((state) => state.updateAnnotation);
  const deleteAnnotation = useStudio((state) => state.deleteAnnotation);
  const selectAnnotation = useStudio((state) => state.selectAnnotation);
  const beginEdit = useStudio((state) => state.beginEdit);

  const image = useMemo(() => images.find((item) => item.id === selectedImageId) ?? null, [images, selectedImageId]);
  const imageIndex = useMemo(() => images.findIndex((item) => item.id === selectedImageId), [images, selectedImageId]);
  const canPrev = imageIndex > 0;
  const canNext = imageIndex >= 0 && imageIndex < images.length - 1;
  const { bitmap, loading: bitmapLoading, error: bitmapError } = useImageBitmap(selectedImageId);
  const currentAnnotations = useMemo(
    () => (selectedImageId ? annotations[selectedImageId] ?? [] : []),
    [annotations, selectedImageId],
  );
  const currentPredictions = useMemo(
    () => (selectedImageId ? predictions[selectedImageId] ?? [] : []),
    [predictions, selectedImageId],
  );
  const totalAnnotations = useMemo(
    () => Object.values(annotations).reduce((sum, list) => sum + list.length, 0),
    [annotations],
  );

  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showClassDialog, setShowClassDialog] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'images' | 'inspector' | null>(null);
  const [inspectorTab, setInspectorTab] = useState(() => requestedTab ?? 'annotations');
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem('openlabel.rail') !== 'closed');
  const [inspectorOpen, setInspectorOpen] = useState(() => localStorage.getItem('openlabel.inspector') !== 'closed');
  const [focusSnapshot, setFocusSnapshot] = useState<{ rail: boolean; inspector: boolean } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isFocused = !railOpen && !inspectorOpen;

  const toggleRail = useCallback(() => {
    setFocusSnapshot(null);
    setRailOpen((open) => {
      localStorage.setItem('openlabel.rail', open ? 'closed' : 'open');
      return !open;
    });
  }, []);

  const toggleInspector = useCallback(() => {
    setFocusSnapshot(null);
    setInspectorOpen((open) => {
      localStorage.setItem('openlabel.inspector', open ? 'closed' : 'open');
      return !open;
    });
  }, []);

  const toggleFocus = useCallback(() => {
    if (isFocused) {
      const nextRail = focusSnapshot ? focusSnapshot.rail : true;
      const nextInspector = focusSnapshot ? focusSnapshot.inspector : true;
      setRailOpen(nextRail);
      setInspectorOpen(nextInspector);
      localStorage.setItem('openlabel.rail', nextRail ? 'open' : 'closed');
      localStorage.setItem('openlabel.inspector', nextInspector ? 'open' : 'closed');
      setFocusSnapshot(null);
    } else {
      setFocusSnapshot({ rail: railOpen, inspector: inspectorOpen });
      setRailOpen(false);
      setInspectorOpen(false);
      localStorage.setItem('openlabel.rail', 'closed');
      localStorage.setItem('openlabel.inspector', 'closed');
    }
  }, [focusSnapshot, inspectorOpen, isFocused, railOpen]);

  const openAutoLabel = useCallback(() => {
    setInspectorTab('autolabel');
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      setMobilePanel('inspector');
    } else {
      setFocusSnapshot(null);
      setInspectorOpen(true);
      localStorage.setItem('openlabel.inspector', 'open');
    }
  }, []);

  useEffect(() => {
    void load(projectId, requestedImageId);
    return () => unload();
    // Only reload when projectId changes; ?image= changes while mounted are handled below.
  }, [projectId, load, unload]);

  useEffect(() => {
    if (!requestedImageId || loading) return;
    if (images.some((item) => item.id === requestedImageId) && selectedImageId !== requestedImageId) {
      useStudio.getState().selectImage(requestedImageId);
    }
  }, [requestedImageId, images, loading, selectedImageId]);

  useEffect(() => {
    if (!requestedTab) return;
    setInspectorTab(requestedTab);
    if (typeof window !== 'undefined' && window.innerWidth >= 1280) {
      setInspectorOpen(true);
      localStorage.setItem('openlabel.inspector', 'open');
    }
  }, [requestedTab]);

  useEffect(() => {
    if (rawFilter && VALID_FILTERS.has(rawFilter as ImageRailFilter) && typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setRailOpen(true);
      localStorage.setItem('openlabel.rail', 'open');
    }
  }, [rawFilter]);

  useEffect(() => {
    if (project) document.title = `${project.name} · OpenLabel`;
  }, [project]);

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setUploading(true);
      try {
        const result = await importImages(files);
        if (result) {
          if (result.added.length > 0) {
            notify({ title: t('studio.uploaded', { count: result.added.length }), tone: 'success' });
          }
          if (result.skipped > 0) {
            notify({ title: t('studio.uploadSkipped', { count: result.skipped }), tone: 'info' });
          }
          for (const error of result.errors.slice(0, 3)) {
            notify({ title: error.name, description: error.message, tone: 'error' });
          }
        }
      } finally {
        setUploading(false);
      }
    },
    [importImages, notify, t],
  );

  const openPicker = () => fileInputRef.current?.click();

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) {
        event.preventDefault();
        void handleFiles(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFiles]);

  const folderSupport = directoryPickerSupport();

  const openFolder = useCallback(async () => {
    try {
      const result = await pickImageFolder();
      if (result.cancelled) return;
      await handleFiles(result.files);
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : String(error), tone: 'error' });
    }
  }, [handleFiles, notify]);

  const classMap = useMemo(
    () => new Map((project?.classes ?? []).map((cls) => [cls.id, cls])),
    [project],
  );

  const event = useStudio((state) => state.event);
  useEffect(() => {
    if (!event) return;
    const className = event.classId ? classMap.get(event.classId)?.name ?? '' : '';
    const kind = event.annotationKind ?? 'annotation';
    let text = '';
    switch (event.kind) {
      case 'added':
        text = t('studio.announce.added', { kind, name: className, count: event.count ?? 0 });
        break;
      case 'deleted':
        text = t('studio.announce.deleted');
        break;
      case 'selected':
        text = t('studio.announce.selected', { kind, name: className });
        break;
      case 'updated':
        text = t('studio.announce.updated');
        break;
      case 'undo':
        text = t('studio.announce.undo');
        break;
      case 'redo':
        text = t('studio.announce.redo');
        break;
      case 'image':
        text = t('studio.announce.image', {
          index: event.imageIndex ?? 0,
          total: event.imageTotal ?? 0,
          name: event.imageName ?? '',
        });
        break;
    }
    announce(text);
  }, [event, classMap, t, announce]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (event.key !== 'Escape' && document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.matches('textarea, select, input:not([type=button],[type=submit],[type=reset],[type=checkbox],[type=radio],[type=range],[type=file],[type=color],[type=image])'))
      ) {
        if (event.key !== 'Escape') return;
      }
      const store = useStudio.getState();
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) void store.redo();
        else void store.undo();
        return;
      }
      if (meta) return;
      const key = event.key;
      const lower = key.toLowerCase();
      if (key === '?') {
        if (event.repeat) return;
        event.preventDefault();
        setShowShortcuts((current) => !current);
        return;
      }
      if (key === '\\') {
        if (event.repeat) return;
        event.preventDefault();
        toggleFocus();
        return;
      }
      if ((key === 'Delete' || key === 'Backspace') && store.selectedAnnotationId) {
        if (event.repeat || lockedRef.current) return;
        event.preventDefault();
        void store.deleteAnnotation(store.selectedAnnotationId);
        return;
      }
      if (TOOL_KEYS[lower]) {
        event.preventDefault();
        setMobilePanel(null);
        store.setTool(TOOL_KEYS[lower]);
        return;
      }
      if (/^[1-9]$/.test(key)) {
        const cls = store.project?.classes[Number(key) - 1];
        if (cls) {
          event.preventDefault();
          store.setActiveClass(cls.id);
        }
        return;
      }
      if (key === '+' || key === '=') {
        event.preventDefault();
        store.setZoom(store.zoom * 1.25);
        return;
      }
      if (key === '-') {
        event.preventDefault();
        store.setZoom(store.zoom / 1.25);
        return;
      }
      if (key === '0') {
        event.preventDefault();
        store.requestFit();
        return;
      }
      if (lower === 'a' || key === '[') {
        if (event.repeat) return;
        if (stepImage(-1)) event.preventDefault();
        return;
      }
      if (lower === 'd' || key === ']') {
        if (event.repeat) return;
        if (stepImage(1)) event.preventDefault();
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFocus]);

  const onTransform = useCallback((nextZoom: number, nextPan: { x: number; y: number }) => {
    useStudio.getState().setZoom(nextZoom);
    useStudio.getState().setPan(nextPan);
  }, []);

  const onViewport = useCallback((width: number, height: number) => {
    useStudio.getState().setViewport(width, height);
  }, []);

  if (loading && !project) {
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
          <Link to="/" className="inline-flex h-9 items-center rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-fg)]">
            {t('nav.projects')}
          </Link>
        </div>
      </div>
    );
  }

  const onUpdate = (id: string, geometry: Geometry, commit: boolean) => {
    updateAnnotation(id, geometry, { commit });
  };

  const required = project.autoLabel?.minAnnotations ?? 10;
  const autoLabelSummary = training?.active
    ? t('autolabel.training')
    : currentPredictions.length > 0
      ? `${currentPredictions.length} auto`
      : model
        ? `F1 ${formatPercent(model.metrics.f1, 0)}`
        : `${totalAnnotations}/${required}`;

  const currentOwner = image && mergedCollab ? mergedCollab.claims.get(image.hash) ?? null : null;
  const currentDone = image && mergedCollab ? mergedCollab.done.get(image.hash) === true : false;
  const lockedByOther = Boolean(currentOwner && peerId && currentOwner !== peerId);
  const lockedRef = useRef(false);
  lockedRef.current = lockedByOther;
  const ownerOnline = Boolean(currentOwner && collabSnapshot?.peers.includes(currentOwner));
  const currentOwnerLabel =
    currentOwner && currentOwner !== peerId
      ? mergedCollab?.peerNames.get(currentOwner) ||
        (currentOwner.length > 8 ? `${currentOwner.slice(0, 8)}…` : currentOwner)
      : null;

  const jumpToAvailable = () => {
    const candidate = images.find((item) => {
      if (item.id === selectedImageId) return false;
      const owner = mergedCollab?.claims.get(item.hash) ?? null;
      return !owner || owner === peerId;
    });
    if (candidate) useStudio.getState().selectImage(candidate.id);
  };

  const toggleCurrentDone = () => {
    if (!collabRuntime || !image || lockedByOther) return;
    const nextDone = !currentDone;
    const ops: Op[] = [];
    if (nextDone && !currentOwner) {
      const claimStamp = collabRuntime.session.nextStamp();
      ops.push({
        oid: `${claimStamp.p}:${claimStamp.t}:img.claim`,
        k: 'img.claim',
        s: claimStamp,
        image: image.hash,
        owner: peerId,
      });
    }
    const doneStamp = collabRuntime.session.nextStamp();
    ops.push({
      oid: `${doneStamp.p}:${doneStamp.t}:img.done`,
      k: 'img.done',
      s: doneStamp,
      image: image.hash,
      done: nextDone,
    });
    collabRuntime.session.submit(ops);
    if (nextDone && canNext) {
      stepImage(1);
    }
  };

  const canvas = image ? (
    bitmap ? (
      <CanvasStage
        image={image}
        bitmap={bitmap}
        annotations={currentAnnotations}
        classes={project.classes}
        selectedId={selectedAnnotationId}
        tool={tool}
        activeClassId={activeClassId}
        zoom={zoom}
        pan={pan}
        showAnnotations={showAnnotations}
        showConfidence={showConfidence}
        predictions={currentPredictions}
        fitNonce={fitNonce}
        onSelect={selectAnnotation}
        onCreate={(geometry) => {
          if (lockedByOther) return;
          addAnnotation(geometry);
        }}
        onUpdate={(id, geometry, commit) => {
          if (lockedByOther) return;
          onUpdate(id, geometry, commit);
        }}
        onBeginEdit={() => {
          if (lockedByOther) return;
          beginEdit(image.id);
        }}
        onDeleteSelected={() => {
          if (lockedByOther) return;
          if (selectedAnnotationId) void deleteAnnotation(selectedAnnotationId);
        }}
        onTransform={onTransform}
        onViewport={onViewport}
        readOnly={lockedByOther}
      />
    ) : (
      <div className="grid h-full place-items-center">
        {bitmapError ? (
          <p role="alert" className="text-sm text-[var(--error)]">
            {bitmapError}
          </p>
        ) : (
          <Spinner className={bitmapLoading ? 'size-6 text-[var(--muted)]' : 'hidden'} />
        )}
      </div>
    )
  ) : (
    <div className="grid h-full place-items-center p-6">
      <EmptyState
        title={t('studio.noImages')}
        description={t('studio.noImagesDescription')}
        icon={<ImagePlus className="size-5" aria-hidden />}
        action={
          <div className="flex gap-2">
            <Button variant="primary" icon={<Upload className="size-4" aria-hidden />} onClick={openPicker}>
              {t('studio.addImages')}
            </Button>
          </div>
        }
      />
    </div>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {region}
      <div className="flex min-h-0 flex-1">
        {railOpen ? (
          <div className="hidden w-64 shrink-0 lg:block">
            <ImageRail
              onUpload={openPicker}
              uploading={uploading}
              onOpenFolder={folderSupport.supported ? () => void openFolder() : undefined}
              initialFilter={initialFilter}
              peerId={peerId}
              claims={mergedCollab?.claims}
              done={mergedCollab?.done}
              peerNames={mergedCollab?.peerNames}
            />
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Unified slim studio strip */}
          <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-2.5">
            <span className="lg:hidden">
              <IconButton label={t('studio.images')} size="sm" onClick={() => setMobilePanel('images')}>
                <Images className="size-4" aria-hidden />
              </IconButton>
            </span>
            <span className="hidden lg:inline-flex">
              <IconButton
                label={railOpen ? t('studio.hideRail') : t('studio.showRail')}
                size="sm"
                active={railOpen}
                onClick={toggleRail}
              >
                <PanelLeft className="size-4" aria-hidden />
              </IconButton>
            </span>

            <div className="mx-0.5 hidden h-4 w-px bg-[var(--border)] sm:block" aria-hidden />

            <IconButton label={t('studio.prevImage')} size="sm" onClick={() => stepImage(-1)} disabled={!canPrev}>
              <ChevronLeft className="size-4" aria-hidden />
            </IconButton>
            <div className="flex min-w-0 items-center gap-2 px-1">
              <span className="truncate text-xs font-medium text-[var(--fg)]">{image?.name ?? t('studio.noImages')}</span>
              {image ? (
                <span className="hidden font-mono text-[11px] tabular-nums text-[var(--muted)] sm:inline">
                  {imageIndex + 1}/{images.length}
                </span>
              ) : null}
              <span className="hidden whitespace-nowrap text-[11px] tabular-nums text-[var(--muted)] md:inline">
                · {currentAnnotations.length}{' '}
                {t(currentAnnotations.length === 1 ? 'common.annotation.one' : 'common.annotation.other')}
              </span>
            </div>
            <IconButton label={t('studio.nextImage')} size="sm" onClick={() => stepImage(1)} disabled={!canNext}>
              <ChevronRight className="size-4" aria-hidden />
            </IconButton>

            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {blobProgress.missing > 0 ? (
                <span
                  role="status"
                  className="hidden items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--accent)] md:inline-flex"
                >
                  <Spinner className="size-3" />
                  {t('team.syncingImages', { count: blobProgress.missing })}
                </span>
              ) : null}

              {currentOwnerLabel ? (
                <span className="hidden whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--muted)] xl:inline-flex">
                  {t('studio.claimedBy', { name: currentOwnerLabel })}
                </span>
              ) : null}

              {image && collabRuntime ? (
                <button
                  type="button"
                  disabled={lockedByOther}
                  aria-pressed={currentDone}
                  aria-label={currentDone ? t('studio.done') : t('studio.markDone')}
                  onClick={toggleCurrentDone}
                  className={cn(
                    'inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    currentDone
                      ? 'border-[color-mix(in_oklab,var(--success)_40%,transparent)] bg-[var(--success-bg)] text-[var(--success)]'
                      : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--fg)] hover:border-[var(--border-strong)]',
                  )}
                >
                  {currentDone ? (
                    <CheckCircle2 className="size-3.5" aria-hidden />
                  ) : (
                    <Circle className="size-3.5" aria-hidden />
                  )}
                  <span className="hidden md:inline">{currentDone ? t('studio.done') : t('studio.markDone')}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={openAutoLabel}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors',
                  totalAnnotations >= required || model
                    ? 'border-[color-mix(in_oklab,var(--accent)_40%,transparent)] bg-[var(--accent-subtle)] text-[var(--accent-subtle-fg)] hover:bg-[var(--selected)]'
                    : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--fg)] hover:border-[var(--border-strong)]',
                )}
              >
                <Sparkles className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{t('autolabel.title')}</span>
                <span className="font-mono text-[11px] tabular-nums">{autoLabelSummary}</span>
              </button>

              <span className="hidden lg:inline-flex">
                <IconButton
                  label={isFocused ? t('studio.exitFocus') : t('studio.focusMode')}
                  size="sm"
                  active={isFocused}
                  onClick={toggleFocus}
                  aria-keyshortcuts="\"
                >
                  {isFocused ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
                </IconButton>
              </span>

              <span className="hidden xl:inline-flex">
                <IconButton
                  label={inspectorOpen ? t('studio.hideInspector') : t('studio.showInspector')}
                  size="sm"
                  active={inspectorOpen}
                  onClick={toggleInspector}
                >
                  <PanelRight className="size-4" aria-hidden />
                </IconButton>
              </span>

              <span className="xl:hidden">
                <IconButton label="Inspector" size="sm" onClick={() => setMobilePanel('inspector')}>
                  <PanelRight className="size-4" aria-hidden />
                </IconButton>
              </span>
            </div>
          </div>

          <div className="relative min-h-0 flex-1 bg-[var(--canvas-bg)]">
            {lockedByOther && currentOwnerLabel ? (
              <div
                role="status"
                className="absolute inset-x-3 top-3 z-20 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)]/95 px-3 py-2 text-xs shadow-[var(--elev-2)]"
              >
                <span className="flex items-center gap-1.5 font-medium text-[var(--fg)]">
                  <Lock className="size-3.5 shrink-0 text-[var(--warning)]" aria-hidden />
                  {t('studio.lockedBanner', { name: currentOwnerLabel })}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" onClick={jumpToAvailable}>
                    {t('studio.nextAvailable')}
                  </Button>
                  {!ownerOnline && currentOwner && collabRuntime ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const released = collabRuntime.releaseClaims(currentOwner, { keepDone: true });
                        if (released > 0) {
                          notify({ title: t('team.releasedPeer', { count: released }), tone: 'info' });
                        }
                      }}
                    >
                      {t('studio.releaseOffline')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
            {canvas}
            <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-2">
              <div className="pointer-events-auto max-w-full">
                <Toolbar
                  classes={project.classes}
                  onAddClass={() => setShowClassDialog(true)}
                  onShowShortcuts={() => setShowShortcuts(true)}
                />
              </div>
            </div>
          </div>
        </div>

        {inspectorOpen ? (
          <div className="hidden w-72 shrink-0 xl:block">
            <InspectorPanel image={image} tab={inspectorTab} onTabChange={setInspectorTab} />
          </div>
        ) : null}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.zip"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void handleFiles(files);
        }}
      />

      <div
        className={`absolute inset-0 z-30 ${dragging ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'} transition-opacity`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void filesFromDataTransfer(event.dataTransfer).then((files) => handleFiles(files));
        }}
        aria-hidden={!dragging}
      >
        <div className="grid size-full place-items-center bg-[var(--scrim)] p-6">
          <div className="rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] px-10 py-8 text-center">
            <ImagePlus className="mx-auto mb-2 size-8 text-[var(--accent)]" aria-hidden />
            <p className="text-sm font-semibold">{t('studio.dropImages')}</p>
            <p className="mt-1 text-xs text-[var(--muted)]">{t('studio.dropHint')}</p>
          </div>
        </div>
      </div>

      <ClassDialog
        open={showClassDialog}
        onOpenChange={setShowClassDialog}
        projectType={project.type}
        onCreate={(name, keypoints) => addClass(name, keypoints)}
      />
      <ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />

      <Dialog
        open={mobilePanel !== null}
        onOpenChange={(open) => !open && setMobilePanel(null)}
        title={mobilePanel === 'images' ? t('studio.images') : 'Inspector'}
        wide
      >
        <div className="h-[70vh] min-h-0">
          {mobilePanel === 'images' ? (
            <ImageRail
              onUpload={() => {
                setMobilePanel(null);
                openPicker();
              }}
              uploading={uploading}
              initialFilter={initialFilter}
              peerId={peerId}
              claims={mergedCollab?.claims}
              done={mergedCollab?.done}
              peerNames={mergedCollab?.peerNames}
              onOpenFolder={folderSupport.supported ? () => {
                setMobilePanel(null);
                void openFolder();
              } : undefined}
            />
          ) : (
            <InspectorPanel image={image} tab={inspectorTab} onTabChange={setInspectorTab} />
          )}
        </div>
      </Dialog>
    </div>
  );
}

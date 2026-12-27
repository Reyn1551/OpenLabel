import {
  Hand,
  Hexagon,
  MapPin,
  Maximize,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  Square,
  Trash2,
  Undo2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ClassDef } from '@/core/types';
import { useStudio, type Tool } from '@/core/store';
import { IconButton } from '@/ui/primitives';
import { Tooltip } from '@/ui/heavy';
import { useT } from '@/ui/i18n';
import { cn } from '@/lib/utils';
import type { MessageKey } from '@/locales/en';

const TOOLS: { tool: Tool; key: string; icon: typeof MousePointer2; label: MessageKey }[] = [
  { tool: 'select', key: 'V', icon: MousePointer2, label: 'studio.tool.select' },
  { tool: 'box', key: 'B', icon: Square, label: 'studio.tool.box' },
  { tool: 'polygon', key: 'P', icon: Hexagon, label: 'studio.tool.polygon' },
  { tool: 'keypoint', key: 'K', icon: MapPin, label: 'studio.tool.keypoint' },
  { tool: 'freehand', key: 'F', icon: Pencil, label: 'studio.tool.freehand' },
  { tool: 'wand', key: 'W', icon: Wand2, label: 'studio.tool.wand' },
  { tool: 'pan', key: 'H', icon: Hand, label: 'studio.tool.pan' },
];

export function Toolbar({
  classes,
  onAddClass,
  onShowShortcuts,
}: {
  classes: ClassDef[];
  onAddClass: () => void;
  onShowShortcuts: () => void;
}) {
  const { t } = useT();
  const tool = useStudio((state) => state.tool);
  const setTool = useStudio((state) => state.setTool);
  const activeClassId = useStudio((state) => state.activeClassId);
  const setActiveClass = useStudio((state) => state.setActiveClass);
  const undo = useStudio((state) => state.undo);
  const redo = useStudio((state) => state.redo);
  const zoom = useStudio((state) => state.zoom);
  const setZoom = useStudio((state) => state.setZoom);
  const requestFit = useStudio((state) => state.requestFit);
  const selectedAnnotationId = useStudio((state) => state.selectedAnnotationId);
  const deleteAnnotation = useStudio((state) => state.deleteAnnotation);
  const histories = useStudio((state) => state.histories);
  const selectedImageId = useStudio((state) => state.selectedImageId);

  const history = selectedImageId ? histories[selectedImageId] : undefined;
  const canUndo = Boolean(history?.past.length);
  const canRedo = Boolean(history?.future.length);

  return (
    <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)]/95 px-1.5 py-1 shadow-[var(--elev-2)] backdrop-blur-sm lg:flex-nowrap">
      <div role="toolbar" aria-label={t('studio.tools')} className="flex shrink-0 items-center gap-0.5">
        {TOOLS.map((entry) => {
          const Icon = entry.icon;
          return (
            <Tooltip key={entry.tool} label={`${t(entry.label)} (${entry.key})`}>
              <IconButton
                label={t(entry.label)}
                size="sm"
                active={tool === entry.tool}
                onClick={() => setTool(entry.tool)}
                aria-keyshortcuts={entry.key}
                className="size-7"
              >
                <Icon className="size-3.5" aria-hidden />
              </IconButton>
            </Tooltip>
          );
        })}
      </div>

      <div className="hidden h-4 w-px shrink-0 bg-[var(--border)] lg:block" aria-hidden />

      <div
        role="group"
        aria-label={t('studio.activeClass')}
        className="flex flex-wrap items-center justify-center gap-1"
      >
        {classes.map((cls, index) => {
          const active = activeClassId === cls.id;
          return (
            <button
              key={cls.id}
              type="button"
              aria-pressed={active}
              onClick={() => setActiveClass(cls.id)}
              title={index < 9 ? `${cls.name} (${index + 1})` : cls.name}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-xs font-medium transition-[background-color,border-color,color] duration-150',
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-subtle-fg)]'
                  : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--fg)] hover:border-[var(--border-strong)]',
              )}
            >
              <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: cls.color }} />
              {index < 9 ? (
                <span className="font-mono text-[11px] opacity-75">{index + 1}</span>
              ) : null}
              <span>{cls.name}</span>
            </button>
          );
        })}
        <IconButton label={t('studio.addClass')} size="sm" className="size-7" onClick={onAddClass}>
          <Plus className="size-3.5" aria-hidden />
        </IconButton>
      </div>

      <div className="hidden h-4 w-px shrink-0 bg-[var(--border)] lg:block" aria-hidden />

      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label={t('studio.undo')} size="sm" className="size-7" onClick={() => void undo()} disabled={!canUndo} aria-keyshortcuts="Control+Z">
          <Undo2 className="size-3.5" aria-hidden />
        </IconButton>
        <IconButton
          label={t('studio.redo')}
          size="sm"
          className="size-7"
          onClick={() => void redo()}
          disabled={!canRedo}
          aria-keyshortcuts="Control+Shift+Z"
        >
          <Redo2 className="size-3.5" aria-hidden />
        </IconButton>
        <div className="mx-0.5 h-4 w-px bg-[var(--border)]" aria-hidden />
        <IconButton label={t('studio.zoomOut')} size="sm" className="size-7" onClick={() => setZoom(zoom / 1.25)} aria-keyshortcuts="-">
          <ZoomOut className="size-3.5" aria-hidden />
        </IconButton>
        <span aria-live="off" className="w-10 text-center font-mono text-[11px] tabular-nums text-[var(--muted)]">
          {Math.round(zoom * 100)}%
        </span>
        <IconButton label={t('studio.zoomIn')} size="sm" className="size-7" onClick={() => setZoom(zoom * 1.25)} aria-keyshortcuts="+">
          <ZoomIn className="size-3.5" aria-hidden />
        </IconButton>
        <IconButton label={t('studio.zoomFit')} size="sm" className="size-7" onClick={requestFit} aria-keyshortcuts="0">
          <Maximize className="size-3.5" aria-hidden />
        </IconButton>
        <IconButton
          label={t('studio.deleteSelected')}
          size="sm"
          className="size-7"
          onClick={() => selectedAnnotationId && void deleteAnnotation(selectedAnnotationId)}
          disabled={!selectedAnnotationId}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </IconButton>
        <IconButton label={t('studio.shortcuts')} size="sm" className="size-7" onClick={onShowShortcuts} aria-keyshortcuts="?">
          <span aria-hidden className="text-xs font-semibold">?</span>
        </IconButton>
      </div>
    </div>
  );
}

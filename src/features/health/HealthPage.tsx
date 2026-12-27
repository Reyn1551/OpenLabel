import { useEffect, useMemo, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CheckCircle2, Copy, Images, Layers } from 'lucide-react';
import type { ImageMeta, Project } from '@/core/types';
import { assignSplit, listAnnotations, listImages } from '@/core/repo';
import { buildHealthReport, type HealthReport } from '@/core/health';
import { useT } from '@/ui/i18n';
import { Badge, Card, Spinner } from '@/ui/primitives';
import { Page } from '@/features/shell/AppShell';
import { formatPercent } from '@/lib/utils';
import { useThumb } from '@/features/studio/useThumb';

export function HealthPage() {
  const { project } = useOutletContext<{ project: Project }>();
  const { t } = useT();
  const [images, setImages] = useState<ImageMeta[] | null>(null);
  const [report, setReport] = useState<HealthReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([listImages(project.id), listAnnotations(project.id)]).then(([nextImages, nextAnnotations]) => {
      if (cancelled) return;
      setImages(nextImages);
      setReport(
        buildHealthReport(project, nextImages, nextAnnotations, (image) =>
          image.split ?? assignSplit(nextImages.indexOf(image), project.split),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [project]);

  const imageNameMap = useMemo(
    () => new Map((images ?? []).map((image) => [image.id, image.name])),
    [images],
  );

  if (!report || !images) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6 text-[var(--muted)]" />
      </div>
    );
  }

  const maxClass = Math.max(1, ...report.classCounts.map((item) => item.count));

  return (
    <Page>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('health.title')}</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('health.subtitle')}</p>
        </div>
        {report.unannotatedImages > 0 ? (
          <Link
            to={`/projects/${project.id}/annotate?filter=unlabeled`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
          >
            {t('health.reviewUnannotated')}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        ) : (
          <Link
            to={`/projects/${project.id}/annotate`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--fg)] transition-colors hover:bg-[var(--surface-2)]"
          >
            {t('health.openStudio')}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </header>

      <div className="mb-4 grid divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)] sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <Stat label={t('health.images')} value={report.imageCount} icon={<Images className="size-4" aria-hidden />} />
        <Stat label={t('health.annotations')} value={report.annotationCount} icon={<Layers className="size-4" aria-hidden />} />
        <Stat label={t('health.annotated')} value={report.annotatedImages} />
        {report.unannotatedImages > 0 ? (
          <Link
            to={`/projects/${project.id}/annotate?filter=unlabeled`}
            className="block transition-colors hover:bg-[var(--surface-2)]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
          >
            <Stat
              label={t('health.unannotated')}
              value={report.unannotatedImages}
              tone="warning"
              actionHint={t('health.reviewUnannotated')}
            />
          </Link>
        ) : (
          <Stat label={t('health.unannotated')} value={report.unannotatedImages} tone="success" />
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t('health.balance')}</h2>
            <Badge tone={report.balanceScore > 0.7 ? 'success' : report.balanceScore > 0.4 ? 'warning' : 'error'}>
              {t('health.balanceScore')} {formatPercent(report.balanceScore, 0)}
            </Badge>
          </div>
          {report.classCounts.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">No classes yet.</p>
          ) : (
            <ul className="space-y-2">
              {report.classCounts.map((item) => (
                <li key={item.classId}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5">
                      <span className="size-2 rounded-full" style={{ backgroundColor: item.color }} aria-hidden />
                      {item.name}
                    </span>
                    <span className="font-mono text-[var(--muted)]">{item.count}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${(item.count / maxClass) * 100}%`, backgroundColor: item.color }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 text-sm font-semibold">{t('health.split')}</h2>
          <div className="grid grid-cols-3 gap-2 text-center">
            {(['train', 'valid', 'test'] as const).map((split) => (
              <div key={split} className="rounded-lg bg-[var(--surface-2)] p-3">
                <p className="text-[11px] uppercase tracking-wide text-[var(--muted)]">{split}</p>
                <p className="font-mono text-lg font-semibold">{report.splitCounts[split]}</p>
              </div>
            ))}
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-md border border-[var(--border)] p-2">
              <dt className="text-[var(--muted)]">{t('health.medianPerImage')}</dt>
              <dd className="font-mono">{report.annotationsPerImage.median}</dd>
            </div>
            <div className="rounded-md border border-[var(--border)] p-2">
              <dt className="text-[var(--muted)]">{t('health.tinyBoxes')}</dt>
              <dd className="font-mono">{report.tinyBoxes}</dd>
            </div>
          </dl>
        </Card>

        <Card>
          <h2 className="mb-3 text-sm font-semibold">{t('health.issues')}</h2>
          {report.issues.length === 0 ? (
            <p className="flex items-center gap-2 text-xs text-[var(--success)]">
              <CheckCircle2 className="size-4" aria-hidden />
              {t('health.noIssues')}
            </p>
          ) : (
            <ul className="space-y-2">
              {report.issues.map((issue, index) => (
                <li key={`${issue.title}-${index}`} className="rounded-lg border border-[var(--border)] p-2.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold">
                    <AlertTriangle
                      className={`size-3.5 ${issue.severity === 'error' ? 'text-[var(--error)]' : 'text-[var(--warning)]'}`}
                      aria-hidden
                    />
                    {issue.title}
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--muted)]">{issue.detail}</p>
                  <p className="mt-1 text-[11px]">
                    <span className="font-medium">{t('health.fix')}: </span>
                    {issue.fix}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 text-sm font-semibold">{t('health.duplicates')}</h2>
          {report.duplicates.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{t('health.duplicatesNone')}</p>
          ) : (
            <ul className="space-y-2">
              {report.duplicates.slice(0, 6).map((group, index) => (
                <li key={index} className="rounded-lg border border-[var(--border)] p-2">
                  <p className="mb-1 text-[11px] text-[var(--muted)]">{t('health.duplicateGroup')}</p>
                  <div className="flex gap-1.5">
                    {group.imageIds.slice(0, 5).map((id) => (
                      <DuplicateThumb
                        key={id}
                        projectId={project.id}
                        imageId={id}
                        name={imageNameMap.get(id) ?? id}
                        label={t('health.openImage', { name: imageNameMap.get(id) ?? id })}
                      />
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {report.recommendations.length > 0 ? (
        <Card className="mt-4">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <Copy className="size-4" aria-hidden />
            {t('health.recommendations')}
          </h2>
          <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--muted)]">
            {report.recommendations.map((recommendation) => (
              <li key={recommendation}>{recommendation}</li>
            ))}
          </ul>
        </Card>
      ) : null}
    </Page>
  );
}

function Stat({
  label,
  value,
  icon,
  tone,
  actionHint,
}: {
  label: string;
  value: number;
  icon?: React.ReactNode;
  tone?: 'success' | 'warning';
  actionHint?: string;
}) {
  return (
    <div className="flex items-center gap-3 p-4">
      {icon ? <span className="grid size-9 place-items-center rounded-lg bg-[var(--surface-2)] text-[var(--muted)]">{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wide text-[var(--muted)]">{label}</p>
        <p
          className={`font-mono text-xl font-semibold tabular-nums ${
            tone === 'warning' ? 'text-[var(--warning)]' : tone === 'success' ? 'text-[var(--success)]' : ''
          }`}
        >
          {value}
        </p>
        {actionHint ? (
          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
            {actionHint}
            <ArrowRight className="size-3" aria-hidden />
          </p>
        ) : null}
      </div>
    </div>
  );
}

function DuplicateThumb({
  projectId,
  imageId,
  name,
  label,
}: {
  projectId: string;
  imageId: string;
  name: string;
  label: string;
}) {
  const url = useThumb(imageId);
  return (
    <Link
      to={`/projects/${projectId}/annotate?image=${encodeURIComponent(imageId)}`}
      aria-label={label}
      title={name}
      className="block size-14 overflow-hidden rounded border border-[var(--border)] bg-[var(--surface-2)] transition-colors hover:border-[var(--accent)]"
    >
      {url ? <img src={url} alt="" className="size-full object-cover" /> : null}
    </Link>
  );
}
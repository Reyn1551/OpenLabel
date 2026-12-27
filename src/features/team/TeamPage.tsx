import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Circle, Copy, Users } from 'lucide-react';
import type { Project } from '@/core/types';
import { listImages } from '@/core/repo';
import { useT, useToast } from '@/ui/i18n';
import { Badge, Button, Card, Field, Input, Spinner, Textarea } from '@/ui/primitives';
import { Page } from '@/features/shell/AppShell';
import { useCollab } from '@/collab/useCollab';
import { materialize } from '@/collab/state';
import { loadPeerName } from '@/collab/storage';
import { copyText } from '@/lib/clipboard';
import { downloadBlob } from '@/lib/utils';
import { parseInviteLink, parseRoomLink } from '@/collab/signaling';
import { parseOps } from '@/collab/transport';
import type { ImageKey } from '@/collab/types';

const CLAIM_BATCH = 10;
const VISIBLE_ROWS = 100;
const MAX_LOG_BYTES = 20 * 1024 * 1024;

/**
 * Accepts either a bare `OL1.`/`OL2.` code or a full invite link, so a user can
 * paste whichever they received.
 */
function toCode(input: string): string {
  const trimmed = input.trim();
  return parseInviteLink(trimmed)?.code ?? trimmed;
}

/**
 * Team page: pairing, presence, and the work split.
 *
 * Everything here is derived from the replicated state, so the same numbers are
 * visible on every paired device. Images themselves never move through this
 * screen; only their content hashes and annotations do.
 */
export function TeamPage() {
  const { project } = useOutletContext<{ project: Project }>();
  const { t } = useT();
  const { notify } = useToast();
  const { runtime, snapshot, blobProgress, error } = useCollab(project.id);
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState(() => loadPeerName());
  const [offer, setOffer] = useState('');
  const [answerInput, setAnswerInput] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [joinAnswer, setJoinAnswer] = useState('');
  const [busy, setBusy] = useState<'invite' | 'manual' | 'join' | 'finish' | 'import' | null>(null);
  const [localIdByHash, setLocalIdByHash] = useState<Map<string, string>>(() => new Map());
  const logInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void listImages(project.id).then((list) => {
      if (cancelled) return;
      const map = new Map<string, string>();
      for (const img of list) {
        if (img.hash) map.set(img.hash, img.id);
      }
      setLocalIdByHash(map);
    });
    return () => {
      cancelled = true;
    };
  }, [project.id, snapshot]);

  const merged = useMemo(() => (snapshot ? materialize(snapshot.state) : null), [snapshot]);
  const images = useMemo(() => {
    if (!merged) return [];
    return [...merged.images.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt || (a[0] < b[0] ? -1 : 1));
  }, [merged]);

  const peer = runtime?.session.peer ?? '';
  const mine = useMemo(
    () => images.filter(([key]) => merged?.claims.get(key) === peer).map(([key]) => key),
    [images, merged, peer],
  );
  const unclaimed = useMemo(
    () => images.filter(([key]) => !merged?.claims.get(key)).map(([key]) => key),
    [images, merged],
  );
  const perPeer = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [key] of images) {
      const owner = merged?.claims.get(key);
      if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [images, merged]);
  const completed = useMemo(
    () => images.filter(([key]) => merged?.done.get(key) === true).length,
    [images, merged],
  );

  const short = (id: string) => (id.length > 8 ? `${id.slice(0, 8)}…` : id);
  const peerLabel = (id: string) => merged?.peerNames.get(id) || short(id);
  const secureContext = typeof window === 'undefined' || window.isSecureContext;

  const saveDisplayName = () => {
    if (!runtime) return;
    const saved = runtime.setDisplayName(displayName);
    setDisplayName(saved);
    notify({ title: t('team.displayNameSaved'), tone: 'success' });
  };

  const submitClaim = (keys: ImageKey[], owner: string | null) => {
    if (!runtime || keys.length === 0) return 0;
    if (owner === peer) {
      return runtime.claimImages(keys).length;
    }
    return runtime.releaseClaims(peer);
  };

  const toggleDone = (key: ImageKey, done: boolean) => {
    if (!runtime) return;
    const s = runtime.session.nextStamp();
    runtime.session.submit([{ oid: `${s.p}:${s.t}:img.done`, k: 'img.done', s, image: key, done }]);
  };

  const copy = async (value: string) => {
    const copied = await copyText(value);
    notify({
      title: copied ? t('team.copied') : t('team.copyFailed'),
      tone: copied ? 'success' : 'error',
    });
  };

  /** Writes this replica's operation log to a file. */
  const exportLog = () => {
    if (!runtime) return;
    const payload = runtime.session.exportLog();
    downloadBlob(
      new Blob([JSON.stringify(payload)], { type: 'application/json' }),
      `${project.name.replace(/[^\w.-]+/gu, '-')}-sync.json`,
    );
  };

  /**
   * Merges a log exported by another device.
   *
   * This is the path that works when the two devices are never powered on at
   * the same time: every device keeps a full replica, and any two logs merge
   * deterministically.
   */
  const importLog = async (file: File) => {
    if (!runtime) return;
    if (file.size > MAX_LOG_BYTES) {
      notify({ title: t('team.logTooLarge'), tone: 'error' });
      return;
    }
    setBusy('import');
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(t('team.logInvalid'));
      }
      const record = parsed as { projectId?: unknown; ops?: unknown };
      if (typeof record.projectId !== 'string' || record.projectId !== project.id) {
        throw new Error(t('team.logWrongProject'));
      }
      const ops = parseOps(record.ops);
      if (!ops) throw new Error(t('team.logInvalid'));
      const added = runtime.session.importOps(ops);
      notify({ title: t('team.logMerged', { count: added }), tone: added > 0 ? 'success' : 'info' });
    } catch (cause) {
      notify({
        title: t('team.error', { message: cause instanceof Error ? cause.message : String(cause) }),
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  };

  const run = async (kind: 'invite' | 'manual' | 'join' | 'finish' | 'import', action: () => Promise<void>) => {
    setBusy(kind);
    try {
      await action();
    } catch (cause) {
      notify({
        title: t('team.error', { message: cause instanceof Error ? cause.message : String(cause) }),
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  };

  // A reply link lands here as `?answer=…`; completing it needs the pending
  // offer from this tab, so a fresh tab simply reports that nothing is pending.
  const answerParam = searchParams.get('answer');
  const autoAnswered = useRef(false);
  useEffect(() => {
    if (!runtime || !answerParam || autoAnswered.current) return;
    autoAnswered.current = true;
    void (async () => {
      setBusy('finish');
      try {
        await runtime.acceptAnswer(toCode(answerParam));
        notify({ title: t('team.connectedNow'), tone: 'success' });
      } catch (cause) {
        notify({
          title: t('team.error', { message: cause instanceof Error ? cause.message : String(cause) }),
          tone: 'error',
        });
      } finally {
        setBusy(null);
      }
    })();
  }, [runtime, answerParam, notify, t]);

  if (error) {
    return (
      <Page>
        <p role="alert" className="text-sm text-[var(--error)]">
          {t('team.error', { message: error })}
        </p>
      </Page>
    );
  }

  if (!runtime || !snapshot || !merged) {
    return (
      <Page>
        <div className="grid place-items-center py-20">
          <Spinner className="size-6 text-[var(--muted)]" />
          <span className="sr-only">{t('common.loading')}</span>
        </div>
      </Page>
    );
  }

  const peers = snapshot.peers;
  const rows = images.slice(0, VISIBLE_ROWS);

  return (
    <Page>
      <header className="mb-6">
        <h1 className="text-lg font-semibold">{t('team.title')}</h1>
        <p className="mt-1 max-w-2xl text-sm text-[var(--muted)]">{t('team.subtitle')}</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Users className="size-4" aria-hidden /> {t('team.peers')}
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[var(--muted)]">{t('team.peerId')}</dt>
              <dd className="flex items-center gap-2">
                <code className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-xs">{short(peer)}</code>
                <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" aria-hidden />} onClick={() => void copy(peer)}>
                  {t('common.copy')}
                </Button>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[var(--muted)]">{t('team.connected')}</dt>
              <dd>
                {peers.length === 0 ? (
                  <span className="text-[var(--muted)]">{t('team.solo')}</span>
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {peers.map((candidate) => (
                      <Badge key={candidate} tone="success">
                        {peerLabel(candidate)}
                      </Badge>
                    ))}
                  </span>
                )}
              </dd>
            </div>
          </dl>
          <form
            className="mt-3 flex items-end gap-2 border-t border-[var(--border)] pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              saveDisplayName();
            }}
          >
            <div className="min-w-0 flex-1">
              <Field label={t('team.displayName')} htmlFor="team-display-name">
                <Input
                  id="team-display-name"
                  value={displayName}
                  maxLength={40}
                  placeholder={t('team.displayNamePlaceholder')}
                  onChange={(event) => setDisplayName(event.target.value)}
                  className="h-8 text-xs"
                />
              </Field>
            </div>
            <Button type="submit" size="sm" variant="secondary">
              {t('common.save')}
            </Button>
          </form>
          {blobProgress.missing > 0 ? (
            <p className="mt-3 flex items-center gap-2 text-xs text-[var(--accent)]" role="status">
              <Spinner className="size-3.5" />
              {t('team.syncingImages', { count: blobProgress.missing })}
            </p>
          ) : null}
          <p className="mt-3 text-xs text-[var(--muted)]">{t('team.sameBrowser')}</p>
          {secureContext ? null : (
            <p className="mt-2 text-xs text-[var(--warning)]" role="status">
              {t('team.insecure')}
            </p>
          )}
        </Card>

        <Card>
          <h2 className="text-sm font-semibold">{t('team.linkTitle')}</h2>
          <p className="mt-1 text-xs text-[var(--muted)]">{t('team.linkHint')}</p>
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                loading={busy === 'invite'}
                onClick={() =>
                  void run('invite', async () => {
                    setOffer(await runtime.createRoomLink());
                  })
                }
              >
                {t('team.createLink')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={busy === 'manual'}
                onClick={() =>
                  void run('manual', async () => {
                    setOffer(await runtime.createInviteLink());
                  })
                }
              >
                {t('team.createManual')}
              </Button>
            </div>
            <p className="text-xs text-[var(--muted)]">{t('team.linkModes')}</p>
            {offer ? (
              <Field label={t('team.inviteLink')} htmlFor="team-offer">
                <Textarea id="team-offer" readOnly rows={3} value={offer} onFocus={(event) => event.currentTarget.select()} />
                <Button size="sm" variant="ghost" className="mt-2" onClick={() => void copy(offer)}>
                  {t('common.copy')}
                </Button>
              </Field>
            ) : null}

            <Field label={t('team.replyPlaceholder')} htmlFor="team-answer-in">
              <Textarea
                id="team-answer-in"
                rows={3}
                value={answerInput}
                onChange={(event) => setAnswerInput(event.target.value)}
              />
              <Button
                size="sm"
                className="mt-2"
                disabled={answerInput.trim().length === 0}
                loading={busy === 'finish'}
                onClick={() => void run('finish', async () => runtime.acceptAnswer(toCode(answerInput)))}
              >
                {t('team.finish')}
              </Button>
            </Field>

            <div className="border-t border-[var(--border)] pt-3">
              <Field label={t('team.joinLinkPlaceholder')} htmlFor="team-join">
                <Textarea id="team-join" rows={3} value={joinInput} onChange={(event) => setJoinInput(event.target.value)} />
                <Button
                  size="sm"
                  className="mt-2"
                  disabled={joinInput.trim().length === 0}
                  loading={busy === 'join'}
                  onClick={() =>
                    void run('join', async () => {
                      const roomLink = parseRoomLink(joinInput.trim());
                      if (roomLink) {
                        if (roomLink.projectId !== project.id) {
                          const target = `/join?room=${encodeURIComponent(roomLink.room)}&host=${encodeURIComponent(roomLink.host)}&p=${encodeURIComponent(roomLink.projectId)}${roomLink.name ? `&n=${encodeURIComponent(roomLink.name)}` : ''}`;
                          navigate(target);
                          return;
                        }
                        await runtime.joinRoom(roomLink.room, roomLink.host);
                        setJoinInput('');
                        notify({ title: t('team.connectedNow'), tone: 'success' });
                        return;
                      }
                      setJoinAnswer(await runtime.acceptInviteLink(toCode(joinInput)));
                    })
                  }
                >
                  {t('team.join')}
                </Button>
              </Field>
              {joinAnswer ? (
                <Field label={t('team.replyLink')} htmlFor="team-answer-out">
                  <Textarea id="team-answer-out" readOnly rows={3} value={joinAnswer} onFocus={(event) => event.currentTarget.select()} />
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => void copy(joinAnswer)}>
                    {t('common.copy')}
                  </Button>
                </Field>
              ) : null}
            </div>
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="text-sm font-semibold">{t('team.logTitle')}</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">{t('team.logHint')}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={exportLog}>
            {t('team.logExport')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={busy === 'import'}
            onClick={() => logInput.current?.click()}
          >
            {t('team.logImport')}
          </Button>
          <input
            ref={logInput}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label={t('team.logImport')}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void importLog(file);
            }}
          />
        </div>
      </Card>

      <Card className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">{t('team.workSplit')}</h2>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={unclaimed.length === 0}
              onClick={() => {
                const claimed = submitClaim(unclaimed.slice(0, CLAIM_BATCH), peer);
                notify({ title: t('team.claimed', { count: claimed }), tone: 'success' });
              }}
            >
              {t('team.claim', { count: CLAIM_BATCH })}
            </Button>
            {mine.length > 0 ? (
              <Link
                to={`/projects/${project.id}/annotate?filter=mine`}
                className="inline-flex h-8 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                {t('team.startBatch')}
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={mine.length === 0}
              onClick={() => {
                submitClaim(mine, null);
                notify({ title: t('team.released'), tone: 'info' });
              }}
            >
              {t('team.release')}
            </Button>
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-2 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-2)]/50 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {[
            { label: t('team.imagesTotal'), value: images.length },
            { label: t('team.unassigned'), value: unclaimed.length },
            { label: t('team.assignedToMe'), value: mine.length },
            { label: t('team.completed'), value: completed },
          ].map((stat) => (
            <div key={stat.label} className="p-3">
              <dt className="text-xs text-[var(--muted)]">{stat.label}</dt>
              <dd className="mt-1 font-mono text-xl font-semibold tabular-nums">{stat.value}</dd>
            </div>
          ))}
        </dl>

        {perPeer.length > 0 ? (
          <ul className="mt-4 flex flex-wrap gap-2 text-xs">
            {perPeer.map(([owner, count]) => {
              const isMe = owner === peer;
              const isOnline = isMe || peers.includes(owner);
              return (
                <li key={owner} className="inline-flex items-center gap-1">
                  <Badge tone={isMe ? 'accent' : 'neutral'}>
                    {isMe ? t('team.you') : peerLabel(owner)} · {count}
                  </Badge>
                  {!isOnline ? (
                    <button
                      type="button"
                      onClick={() => {
                        const released = runtime.releaseClaims(owner, { keepDone: true });
                        if (released > 0) {
                          notify({ title: t('team.releasedPeer', { count: released }), tone: 'info' });
                        }
                      }}
                      className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)]"
                    >
                      {t('team.offlineRelease')}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {images.length === 0 ? (
          <p className="mt-4 text-sm text-[var(--muted)]">{t('team.noImages')}</p>
        ) : (
          <>
            <table className="mt-4 w-full text-left text-sm">
              <caption className="sr-only">{t('team.workSplit')}</caption>
              <thead className="text-xs text-[var(--muted)]">
                <tr>
                  <th scope="col" className="py-1 font-medium">{t('team.image')}</th>
                  <th scope="col" className="py-1 font-medium">{t('team.owner')}</th>
                  <th scope="col" className="py-1 font-medium">{t('common.annotations')}</th>
                  <th scope="col" className="py-1 font-medium">{t('team.status')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([key, meta]) => {
                  const owner = merged.claims.get(key) ?? null;
                  const done = merged.done.get(key) === true;
                  const annotationCount = merged.annotationsByImage.get(key)?.length ?? 0;
                  const localId = localIdByHash.get(key);
                  return (
                    <tr key={key} className="border-t border-[var(--border)]">
                      <th scope="row" className="max-w-[28ch] truncate py-1.5 pr-3 font-normal">
                        {localId ? (
                          <Link
                            to={`/projects/${project.id}/annotate?image=${encodeURIComponent(localId)}`}
                            className="hover:text-[var(--accent)] hover:underline"
                          >
                            {meta.name}
                          </Link>
                        ) : (
                          meta.name
                        )}
                      </th>
                      <td className="py-1.5 pr-3">
                        {owner === null ? (
                          <span className="text-[var(--muted)]">·</span>
                        ) : (
                          <Badge tone={owner === peer ? 'accent' : 'neutral'}>
                            {owner === peer ? t('team.you') : peerLabel(owner)}
                          </Badge>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">{annotationCount}</td>
                      <td className="py-1.5">
                        {owner && owner !== peer ? (
                          <Badge tone="neutral">{t('team.locked')}</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={done ? <CheckCircle2 className="size-4 text-[var(--success)]" aria-hidden /> : <Circle className="size-4" aria-hidden />}
                            onClick={() => toggleDone(key, !done)}
                          >
                            {done ? t('team.markUndone') : t('team.markDone')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {images.length > VISIBLE_ROWS ? (
              <p className="mt-2 text-xs text-[var(--muted)]">
                {t('team.showing', { shown: VISIBLE_ROWS, total: images.length })}
              </p>
            ) : null}
          </>
        )}
      </Card>
    </Page>
  );
}
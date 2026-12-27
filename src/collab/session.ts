import { LamportClock, randomPeerId } from './clock';
import { appendOps, loadOps, loadPeerId } from './storage';
import {
  applyOps,
  emptyState,
  opsSince,
  versionVector,
  type CollabState,
} from './state';
import type { Op, PeerId, Stamp } from './types';
import type { Transport } from './transport';

/** Operations per frame when a peer catches up; keeps WebRTC frames small. */
export const BACKFILL_CHUNK = 200;

/**
 * How often a connected replica announces its version vector.
 *
 * Direct links only deliver what their two endpoints know. The periodic
 * announcement lets any peer relay what it has seen to a peer that is still
 * missing it, so five annotators do not need a full mesh; a star around whoever
 * has the invite codes is enough. Empty announcements are a few bytes.
 */
export const HEARTBEAT_MS = 2000;
/** A peer silent for this long is treated as offline so its locks can release. */
export const PEER_TIMEOUT_MS = 8000;

export interface SessionSnapshot {
  state: CollabState;
  peers: PeerId[];
  pendingPeers: number;
}

export type SessionListener = (snapshot: SessionSnapshot) => void;

/**
 * Owns one project's replicated state: the operation log, the Lamport clock and
 * the transport currently attached. Local operations are applied immediately so
 * the UI never waits for a round trip; remote operations converge through the
 * same state machine.
 */
export class CollabSession {
  private readonly listeners = new Set<SessionListener>();
  private readonly peers = new Map<PeerId, 'pending' | 'connected'>();
  private readonly lastSeen = new Map<PeerId, number>();
  private readonly offlineListeners = new Set<(peer: PeerId) => void>();
  /** Membership index for the log; keeps dedupe O(1) at 50k+ operations. */
  private readonly seen = new Set<string>();
  private transport: Transport | null = null;
  private heartbeat: ReturnType<typeof setInterval> | undefined;

  private constructor(
    readonly projectId: string,
    readonly peer: PeerId,
    readonly clock: LamportClock,
    public state: CollabState,
    private log: Op[],
  ) {}

  /** Replays the persisted log so a reload keeps the same merged view. */
  static async open(projectId: string): Promise<CollabSession> {
    const peer = loadPeerId(randomPeerId);
    const ops = await loadOps(projectId);
    const clock = new LamportClock(peer);
    for (const op of ops) clock.observe(op.s);
    const session = new CollabSession(projectId, peer, clock, applyOps(emptyState(), ops), ops);
    for (const op of ops) session.seen.add(op.oid);
    return session;
  }

  nextStamp(): Stamp {
    return this.clock.tick();
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  onPeerOffline(listener: (peer: PeerId) => void): () => void {
    this.offlineListeners.add(listener);
    return () => this.offlineListeners.delete(listener);
  }

  snapshot(): SessionSnapshot {
    return {
      state: this.state,
      peers: [...this.peers.entries()].filter(([, status]) => status === 'connected').map(([peer]) => peer),
      pendingPeers: [...this.peers.values()].filter((status) => status === 'pending').length,
    };
  }

  attach(transport: Transport): void {
    this.detach();
    this.transport = transport;
    // Announce our version vector; the peer replies with whatever we are missing.
    transport.send([], versionVector(this.state));
    this.heartbeat = setInterval(() => {
      this.pruneOfflinePeers();
      transport.send([], versionVector(this.state));
    }, HEARTBEAT_MS);
  }

  /**
   * Re-announces the current version vector.
   *
   * Used when a peer connection opens after the session was attached: without
   * this, the first exchange waits for the next heartbeat.
   */
  announce(): void {
    this.transport?.send([], versionVector(this.state));
  }

  detach(): void {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.transport?.close();
    this.transport = null;
  }

  /** Applies a local operation set, persists it, and notifies peers. */
  submit(ops: Op[]): void {
    if (ops.length === 0) return;
    this.state = applyOps(this.state, ops);
    this.log = this.log.concat(ops);
    for (const op of ops) this.seen.add(op.oid);
    void appendOps(this.projectId, ops);
    this.transport?.send(ops);
    this.emit();
  }

  /** Applies operations received from a peer and answers with anything missing. */
  receive(ops: Op[], vv: Record<PeerId, number>): void {
    const now = Date.now();
    // Frame origin is authoritative presence: BroadcastChannel has no join event.
    for (const peer of Object.keys(vv)) {
      if (peer !== this.peer) {
        this.peers.set(peer, 'connected');
        this.lastSeen.set(peer, now);
      }
    }
    if (ops.length > 0) {
      this.state = applyOps(this.state, ops);
      const fresh = ops.filter((op) => !this.seen.has(op.oid));
      if (fresh.length > 0) {
        this.log = this.log.concat(fresh);
        for (const op of fresh) this.seen.add(op.oid);
        void appendOps(this.projectId, fresh);
      }
      this.emit();
    }
    // Chunk large catch-ups so a single data-channel frame stays small.
    const missing = opsSince(this.log, vv);
    for (let index = 0; index < missing.length; index += BACKFILL_CHUNK) {
      this.transport?.send(missing.slice(index, index + BACKFILL_CHUNK), versionVector(this.state));
    }
  }

  markPeer(peer: PeerId, status: 'pending' | 'connected'): void {
    if (status === 'connected') {
      this.peers.set(peer, 'connected');
      this.lastSeen.set(peer, Date.now());
      this.emit();
      return;
    }
    const wasConnected = this.peers.get(peer) === 'connected';
    this.peers.delete(peer);
    this.lastSeen.delete(peer);
    this.emit();
    if (wasConnected) {
      for (const listener of this.offlineListeners) listener(peer);
    }
  }

  private pruneOfflinePeers(): void {
    const cutoff = Date.now() - PEER_TIMEOUT_MS;
    const dropped: PeerId[] = [];
    for (const [peer, status] of this.peers) {
      if (status !== 'connected') continue;
      const seenAt = this.lastSeen.get(peer) ?? 0;
      if (seenAt > 0 && seenAt < cutoff) dropped.push(peer);
    }
    if (dropped.length === 0) return;
    for (const peer of dropped) {
      this.peers.delete(peer);
      this.lastSeen.delete(peer);
    }
    this.emit();
    for (const peer of dropped) {
      for (const listener of this.offlineListeners) listener(peer);
    }
  }

  /**
   * A portable copy of everything this replica knows.
   *
   * The log is the source of truth, so a file of operations merges into another
   * device with the same deterministic rules as a live connection. That makes
   * convergence possible even when the two devices are never powered on at the
   * same time: exchange the file by any means and both converge.
   */
  exportLog(): { projectId: string; exportedAt: number; ops: Op[] } {
    return { projectId: this.projectId, exportedAt: Date.now(), ops: [...this.log] };
  }

  /**
   * Merges operations from another replica and returns how many were new.
   *
   * Unknown operations are applied and persisted. Already-known ones are
   * ignored, so importing the same file twice, or importing both directions, is
   * harmless.
   */
  importOps(ops: Op[]): number {
    const fresh = ops.filter((op) => !this.seen.has(op.oid));
    if (fresh.length === 0) return 0;
    for (const op of fresh) this.clock.observe(op.s);
    this.state = applyOps(this.state, fresh);
    this.log = this.log.concat(fresh);
    for (const op of fresh) this.seen.add(op.oid);
    void appendOps(this.projectId, fresh);
    this.transport?.send(fresh);
    this.emit();
    return fresh.length;
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
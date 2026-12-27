import { describe, expect, it, vi } from 'vitest';
import { applyOps, emptyState, materialize } from '@/collab/state';
import { CollabSession } from '@/collab/session';
import { parseOps } from '@/collab/transport';
import type { Op } from '@/collab/types';
import { useStudio } from '@/core/store';

vi.mock('@/collab/storage', () => ({
  loadOps: async () => [],
  appendOps: async () => undefined,
  loadPeerId: (create: () => string) => create(),
}));

describe('collaborative display names and live blob revisions', () => {
  it('converges peer display names with LWW semantics and 40-char cap', () => {
    const ops: Op[] = [
      { oid: 'a:1:peer.name', k: 'peer.name', s: { p: 'peer_a', t: 1 }, peer: 'peer_a', name: '  Budi  ' },
      { oid: 'a:2:peer.name', k: 'peer.name', s: { p: 'peer_a', t: 2 }, peer: 'peer_a', name: 'Budi Santoso'.repeat(5) },
      { oid: 'a:1:stale', k: 'peer.name', s: { p: 'peer_a', t: 1 }, peer: 'peer_a', name: 'Old Name' },
    ];
    expect(parseOps(ops)).toHaveLength(3);
    const merged = materialize(applyOps(emptyState(), ops));
    expect(merged.peerNames.get('peer_a')).toBe('Budi Santoso'.repeat(5).slice(0, 40));
  });

  it('tracks per-image blob revisions when remote pixels arrive', () => {
    useStudio.setState({ blobRevisions: {} });
    useStudio.getState().markBlobReady('img_remote_1');
    useStudio.getState().markBlobReady('img_remote_1');
    expect(useStudio.getState().blobRevisions.img_remote_1).toBe(2);
    expect(useStudio.getState().blobRevisions.img_other).toBeUndefined();
  });

  it('notifies offline listeners when a connected peer disconnects', async () => {
    const session = await CollabSession.open('prj_offline_test');
    const onOffline = vi.fn();
    session.onPeerOffline(onOffline);
    session.markPeer('peer_remote_1', 'connected');
    expect(session.snapshot().peers).toContain('peer_remote_1');
    session.markPeer('peer_remote_1', 'pending');
    expect(session.snapshot().peers).not.toContain('peer_remote_1');
    expect(onOffline).toHaveBeenCalledWith('peer_remote_1');
  });
});

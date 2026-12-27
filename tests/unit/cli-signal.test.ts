import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  allowedCorsOrigin,
  createSignalHandler,
  isAllowedRelayHost,
  isValidRoomId,
  validateSignalPayload,
} from '../../packages/cli/bin/signal.js';

function makeMockReq(method: string, url: string, opts: { headers?: Record<string, string>; body?: string } = {}) {
  const req = new EventEmitter() as EventEmitter & {
    method: string;
    url: string;
    headers: Record<string, string>;
    destroy: () => void;
  };
  req.method = method;
  req.url = url;
  req.headers = opts.headers ?? {};
  req.destroy = () => {};
  queueMicrotask(() => {
    if (opts.body !== undefined) req.emit('data', Buffer.from(opts.body, 'utf8'));
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  const state: { status: number; headers: Record<string, string>; body: string } = {
    status: 0,
    headers: {},
    body: '',
  };
  const res = {
    writeHead(status: number, headers: Record<string, string> = {}) {
      state.status = status;
      state.headers = headers;
    },
    end(chunk = '') {
      state.body += String(chunk);
    },
  };
  return { res, state };
}

describe('CLI signal hardening helpers', () => {
  it('validates room IDs strictly', () => {
    expect(isValidRoomId('abc123_XYZ-9')).toBe(true);
    expect(isValidRoomId('ab')).toBe(false);
    expect(isValidRoomId('../admin')).toBe(false);
    expect(isValidRoomId('room?evil=1')).toBe(false);
    expect(isValidRoomId('a'.repeat(65))).toBe(false);
  });

  it('allows only loopback and RFC 1918 LAN relay hosts with explicit ports', () => {
    expect(isAllowedRelayHost('192.168.1.25:4173')).toBe(true);
    expect(isAllowedRelayHost('10.0.0.5:8080')).toBe(true);
    expect(isAllowedRelayHost('172.16.4.2:4173')).toBe(true);
    expect(isAllowedRelayHost('172.31.255.1:4173')).toBe(true);
    expect(isAllowedRelayHost('127.0.0.1:4173')).toBe(true);
    expect(isAllowedRelayHost('localhost:4173')).toBe(true);
    expect(isAllowedRelayHost('[::1]:4173')).toBe(true);
    expect(isAllowedRelayHost('studio-mac.local:4173')).toBe(true);

    // SSRF & malformed cases
    expect(isAllowedRelayHost('169.254.169.254:80')).toBe(false);
    expect(isAllowedRelayHost('0.0.0.0:80')).toBe(false);
    expect(isAllowedRelayHost('8.8.8.8:80')).toBe(false);
    expect(isAllowedRelayHost('172.32.0.1:4173')).toBe(false);
    expect(isAllowedRelayHost('evil.example.com:80')).toBe(false);
    expect(isAllowedRelayHost('192.168.1.25')).toBe(false);
    expect(isAllowedRelayHost('192.168.1.25:0')).toBe(false);
    expect(isAllowedRelayHost('192.168.1.25:70000')).toBe(false);
    expect(isAllowedRelayHost('010.0.0.1:80')).toBe(false);
    expect(isAllowedRelayHost('user@192.168.1.25:4173')).toBe(false);
    expect(isAllowedRelayHost('192.168.1.25:4173/path')).toBe(false);
  });

  it('restricts CORS origins to loopback, private LAN, or .local', () => {
    expect(allowedCorsOrigin(undefined)).toBeNull();
    expect(allowedCorsOrigin('https://evil.example')).toBeNull();
    expect(allowedCorsOrigin('http://169.254.169.254')).toBeNull();
    expect(allowedCorsOrigin('null')).toBeNull();
    expect(allowedCorsOrigin('http://localhost:4173')).toBe('http://localhost:4173');
    expect(allowedCorsOrigin('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173');
    expect(allowedCorsOrigin('http://192.168.1.10:4173')).toBe('http://192.168.1.10:4173');
    expect(allowedCorsOrigin('http://laptop.local:4173')).toBe('http://laptop.local:4173');
  });

  it('rejects unknown fields and invalid shapes in signal payloads', () => {
    expect(validateSignalPayload(JSON.stringify({ role: 'offer', payload: 'OL1.abc' })).ok).toBe(true);
    expect(validateSignalPayload(JSON.stringify({ role: 'offer', payload: 'OL1.abc', admin: true })).ok).toBe(false);
    expect(validateSignalPayload(JSON.stringify({ role: 'other', payload: 'OL1.abc' })).ok).toBe(false);
    expect(validateSignalPayload(JSON.stringify({ role: 'offer', payload: '' })).ok).toBe(false);
    expect(validateSignalPayload('[]').ok).toBe(false);
    expect(validateSignalPayload('not json').ok).toBe(false);
    const tooLarge = validateSignalPayload(JSON.stringify({ role: 'offer', payload: 'a'.repeat(200) }), 100);
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.status).toBe(413);
  });

  it('blocks SSRF relay attempts, evil origins, and strips extra query params', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ payload: 'OL1.ok' }), { status: 200 }));
    const handler = createSignalHandler({ fetchImpl: fetchMock as unknown as typeof fetch });

    // SSRF host blocked
    {
      const req = makeMockReq('GET', '/__signal/room123?role=offer&relay=169.254.169.254:80,8.8.8.8:80');
      const { res, state } = makeMockRes();
      await handler.handleSignal(req as never, res as never, 'room123');
      expect(state.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }

    // Evil origin blocked on relay
    {
      const req = makeMockReq('GET', '/__signal/room123?role=offer&relay=192.168.1.5:4173', {
        headers: { origin: 'https://evil.example' },
      });
      const { res, state } = makeMockRes();
      await handler.handleSignal(req as never, res as never, 'room123');
      expect(state.status).toBe(403);
      expect(state.headers['Access-Control-Allow-Origin']).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    }

    // Valid LAN relay forwards only whitelisted role query param and disables redirects
    {
      const req = makeMockReq('GET', '/__signal/room123?role=offer&extra=inject&relay=192.168.1.5:4173', {
        headers: { origin: 'http://localhost:4173' },
      });
      const { res, state } = makeMockRes();
      await handler.handleSignal(req as never, res as never, 'room123');
      expect(state.status).toBe(200);
      expect(state.headers['Access-Control-Allow-Origin']).toBe('http://localhost:4173');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(calledUrl).toBe('http://192.168.1.5:4173/__signal/room123?role=offer');
      expect(calledInit.redirect).toBe('error');
    }
  });

  it('evicts oldest rooms when maxRooms cap is reached', async () => {
    let clock = 1000;
    const handler = createSignalHandler({ maxRooms: 2, now: () => ++clock });
    for (const room of ['room_one', 'room_two', 'room_three']) {
      const req = makeMockReq('POST', `/__signal/${room}`, {
        body: JSON.stringify({ role: 'offer', payload: `payload-${room}` }),
      });
      const { res, state } = makeMockRes();
      await handler.handleSignal(req as never, res as never, room);
      expect(state.status).toBe(200);
    }
    expect(handler.getRoomCount()).toBe(2);

    // room_one should have been evicted
    const getOld = makeMockReq('GET', '/__signal/room_one?role=offer');
    const oldRes = makeMockRes();
    await handler.handleSignal(getOld as never, oldRes.res as never, 'room_one');
    expect(oldRes.state.status).toBe(404);

    // room_three should remain
    const getNew = makeMockReq('GET', '/__signal/room_three?role=offer');
    const newRes = makeMockRes();
    await handler.handleSignal(getNew as never, newRes.res as never, 'room_three');
    expect(newRes.state.status).toBe(200);
  });
});

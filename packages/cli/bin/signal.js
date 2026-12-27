/**
 * Hardened LAN rendezvous helpers for `npx openlabel`.
 *
 * Pure helpers are exported so unit tests can verify SSRF protection, CORS
 * restriction, strict JSON validation, and room eviction without binding a port.
 */

export const DEFAULT_ROOM_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_SIGNAL_BYTES = 256 * 1024;
export const DEFAULT_MAX_ROOMS = 256;
export const RELAY_TIMEOUT_MS = 4000;
export const MAX_RELAY_CANDIDATES = 6;

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/u;
const MDNS_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/i;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;
const ALLOWED_PAYLOAD_KEYS = new Set(['role', 'payload']);

export function isValidRoomId(roomId) {
  return typeof roomId === 'string' && ROOM_ID_PATTERN.test(roomId);
}

function parseIpv4Octets(host) {
  const match = IPV4_PATTERN.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map((part) => Number.parseInt(part, 10));
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  // Reject leading zeros like 010.0.0.1 that some parsers treat as octal.
  if (match.slice(1).some((part, i) => part !== String(octets[i]))) return null;
  return octets;
}

function isPrivateOrLoopbackIpv4(host) {
  const octets = parseIpv4Octets(host);
  if (!octets) return false;
  const [a, b] = octets;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC 1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  return false;
}

function isAllowedHost(host) {
  if (typeof host !== 'string' || host.length === 0 || host.length > 253) return false;
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') return true;
  if (MDNS_HOST_PATTERN.test(lower)) return true;
  return isPrivateOrLoopbackIpv4(lower);
}

/**
 * Allows only explicit `<host>:<port>` relay targets on loopback or private LAN.
 * Rejects link-local metadata (`169.254.*`), `0.0.0.0`, public IPs, external
 * domains, credentials, paths, and missing ports.
 */
export function isAllowedRelayHost(candidate) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (trimmed.length < 3 || trimmed.length > 80) return false;
  if (/[@/\\?#\s]/u.test(trimmed)) return false;

  let host;
  let portText;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close < 2 || trimmed[close + 1] !== ':') return false;
    host = trimmed.slice(1, close);
    portText = trimmed.slice(close + 2);
  } else {
    const colon = trimmed.lastIndexOf(':');
    if (colon <= 0 || trimmed.indexOf(':') !== colon) return false;
    host = trimmed.slice(0, colon);
    portText = trimmed.slice(colon + 1);
  }

  if (!/^\d{1,5}$/u.test(portText)) return false;
  const port = Number.parseInt(portText, 10);
  if (port < 1 || port > 65535) return false;
  return isAllowedHost(host);
}

/**
 * Returns the exact `origin` when it is an http(s) loopback, RFC 1918 LAN, or
 * `.local` mDNS origin; otherwise returns `null` so no CORS header is emitted.
 */
export function allowedCorsOrigin(originHeader) {
  if (typeof originHeader !== 'string' || originHeader.length === 0) return null;
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!isAllowedHost(parsed.hostname)) return null;
  return parsed.origin;
}

/**
 * Strictly validates `{ role, payload }` JSON with unknown fields rejected.
 */
export function validateSignalPayload(rawText, maxSignalBytes = DEFAULT_MAX_SIGNAL_BYTES) {
  if (typeof rawText !== 'string') {
    return { ok: false, status: 400, error: 'Body must be JSON.' };
  }
  if (Buffer.byteLength(rawText, 'utf8') > maxSignalBytes) {
    return { ok: false, status: 413, error: 'Signal payload too large.' };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, error: 'Body must be JSON.' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'Expected { role, payload }.' };
  }
  const keys = Object.keys(parsed);
  if (keys.some((key) => !ALLOWED_PAYLOAD_KEYS.has(key))) {
    return { ok: false, status: 400, error: 'Unexpected fields in signal payload.' };
  }
  const role = parsed.role;
  const payload = parsed.payload;
  if ((role !== 'offer' && role !== 'answer') || typeof payload !== 'string' || payload.length === 0) {
    return { ok: false, status: 400, error: 'Expected { role, payload }.' };
  }
  if (Buffer.byteLength(payload, 'utf8') > maxSignalBytes) {
    return { ok: false, status: 413, error: 'Signal payload too large.' };
  }
  return { ok: true, value: { role, payload } };
}

export function sendJson(req, res, status, payload) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  const corsOrigin = allowedCorsOrigin(req?.headers?.origin);
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Access-Control-Allow-Headers'] = 'content-type';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers.Vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        const err = new Error('Signal payload too large.');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readResponseTextCapped(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Upstream payload too large.');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Upstream payload too large.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
}

export function createSignalHandler(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
  const roomTtlMs = options.roomTtlMs ?? DEFAULT_ROOM_TTL_MS;
  const maxSignalBytes = options.maxSignalBytes ?? DEFAULT_MAX_SIGNAL_BYTES;
  const timeoutMs = options.timeoutMs ?? RELAY_TIMEOUT_MS;
  const nowFn = options.now ?? Date.now;

  const rooms = new Map();

  function pruneRooms() {
    const cutoff = nowFn() - roomTtlMs;
    for (const [id, room] of rooms) {
      if (room.updatedAt < cutoff) rooms.delete(id);
    }
  }

  function evictIfFull(incomingId) {
    if (rooms.has(incomingId) || rooms.size < maxRooms) return;
    let oldestId = null;
    let oldestTime = Infinity;
    for (const [id, room] of rooms) {
      if (room.updatedAt < oldestTime) {
        oldestTime = room.updatedAt;
        oldestId = id;
      }
    }
    if (oldestId !== null) rooms.delete(oldestId);
  }

  async function relaySignal(req, res, roomId, relayList, roleParam) {
    const originHeader = req.headers?.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0 && !allowedCorsOrigin(originHeader)) {
      sendJson(req, res, 403, { error: 'Origin not allowed.' });
      return true;
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      sendJson(req, res, 405, { error: 'Method not allowed.' });
      return true;
    }

    let rawCandidates;
    try {
      rawCandidates = relayList.split(',').map((item) => item.trim()).filter(Boolean).slice(0, MAX_RELAY_CANDIDATES);
    } catch {
      sendJson(req, res, 400, { error: 'Invalid relay list.' });
      return true;
    }
    const candidates = rawCandidates.filter(isAllowedRelayHost);
    if (candidates.length === 0) {
      sendJson(req, res, 400, { error: 'No valid LAN relay host.' });
      return true;
    }

    let body = null;
    if (req.method === 'POST') {
      try {
        body = await readBody(req, maxSignalBytes);
      } catch (err) {
        const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        sendJson(req, res, status, { error: err?.message ?? 'Invalid request body.' });
        return true;
      }
      const checked = validateSignalPayload(body, maxSignalBytes);
      if (!checked.ok) {
        sendJson(req, res, checked.status, { error: checked.error });
        return true;
      }
      body = JSON.stringify(checked.value);
    }

    const safeQuery = roleParam === 'offer' || roleParam === 'answer' ? `?role=${roleParam}` : '';
    for (const candidate of candidates) {
      const init = {
        method: req.method,
        headers: {},
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (body !== null) {
        init.headers['content-type'] = 'application/json';
        init.body = body;
      }
      try {
        const response = await fetchImpl(`http://${candidate}/__signal/${roomId}${safeQuery}`, init);
        if (!response.ok) continue;
        const text = await readResponseTextCapped(response, maxSignalBytes);
        const headers = {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        const corsOrigin = allowedCorsOrigin(originHeader);
        if (corsOrigin) {
          headers['Access-Control-Allow-Origin'] = corsOrigin;
          headers.Vary = 'Origin';
        }
        res.writeHead(response.status, headers);
        res.end(text);
        return true;
      } catch {
        // Try the next LAN interface candidate.
      }
    }

    sendJson(req, res, 502, { error: 'Cannot reach the other device.' });
    return true;
  }

  async function handleSignal(req, res, roomId) {
    if (req.method === 'OPTIONS') {
      const originHeader = req.headers?.origin;
      if (originHeader && !allowedCorsOrigin(originHeader)) {
        sendJson(req, res, 403, { error: 'Origin not allowed.' });
        return true;
      }
      sendJson(req, res, 204, {});
      return true;
    }

    if (!isValidRoomId(roomId)) {
      sendJson(req, res, 400, { error: 'Invalid room id.' });
      return true;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const relay = url.searchParams.get('relay');
    if (relay) {
      return relaySignal(req, res, roomId, relay, url.searchParams.get('role'));
    }

    pruneRooms();
    const existing = rooms.get(roomId) ?? { updatedAt: nowFn() };

    if (req.method === 'GET') {
      const role = url.searchParams.get('role');
      const payload = role === 'answer' ? existing.answer : role === 'offer' ? existing.offer : undefined;
      if (!payload) {
        sendJson(req, res, 404, { error: 'Not ready.' });
        return true;
      }
      sendJson(req, res, 200, { payload });
      return true;
    }

    if (req.method === 'POST') {
      let raw;
      try {
        raw = await readBody(req, maxSignalBytes);
      } catch (err) {
        const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        sendJson(req, res, status, { error: err?.message ?? 'Invalid request body.' });
        return true;
      }
      const checked = validateSignalPayload(raw, maxSignalBytes);
      if (!checked.ok) {
        sendJson(req, res, checked.status, { error: checked.error });
        return true;
      }
      evictIfFull(roomId);
      if (checked.value.role === 'offer') existing.offer = checked.value.payload;
      else existing.answer = checked.value.payload;
      existing.updatedAt = nowFn();
      rooms.set(roomId, existing);
      sendJson(req, res, 200, { ok: true });
      return true;
    }

    sendJson(req, res, 405, { error: 'Method not allowed.' });
    return true;
  }

  return {
    handleSignal,
    getRoomCount: () => {
      pruneRooms();
      return rooms.size;
    },
  };
}

export const DEFAULT_ROOM_TTL_MS: number;
export const DEFAULT_MAX_SIGNAL_BYTES: number;
export const DEFAULT_MAX_ROOMS: number;
export const RELAY_TIMEOUT_MS: number;
export const MAX_RELAY_CANDIDATES: number;

export function isValidRoomId(roomId: unknown): boolean;
export function isAllowedRelayHost(candidate: unknown): boolean;
export function allowedCorsOrigin(originHeader: unknown): string | null;
export function validateSignalPayload(
  rawText: unknown,
  maxSignalBytes?: number,
): { ok: true; value: { role: 'offer' | 'answer'; payload: string } } | { ok: false; status: number; error: string };
export function sendJson(req: unknown, res: unknown, status: number, payload: unknown): void;
export function createSignalHandler(options?: {
  fetchImpl?: typeof fetch;
  maxRooms?: number;
  roomTtlMs?: number;
  maxSignalBytes?: number;
  timeoutMs?: number;
  now?: () => number;
}): {
  handleSignal(req: unknown, res: unknown, roomId: string): Promise<boolean>;
  getRoomCount(): number;
};

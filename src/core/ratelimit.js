/**
 * src/core/ratelimit.js
 * Rate limiter — prevents spam and WhatsApp ban triggers.
 * Uses a token-bucket algorithm per destination.
 */

import { logger } from './logger.js';
import { bus, EV } from './events.js';

// Default: max 10 messages per 60 seconds per destination
const DEFAULT_LIMIT  = 10;
const DEFAULT_WINDOW = 60_000;

const _buckets = new Map(); // chatId → { tokens, lastRefill }

function _getBucket(chatId) {
  if (!_buckets.has(chatId)) {
    _buckets.set(chatId, { tokens: DEFAULT_LIMIT, lastRefill: Date.now() });
  }
  return _buckets.get(chatId);
}

function _refill(bucket) {
  const now = Date.now();
  const elapsed = now - bucket.lastRefill;
  if (elapsed >= DEFAULT_WINDOW) {
    bucket.tokens = DEFAULT_LIMIT;
    bucket.lastRefill = now;
  }
}

/**
 * Check if a message can be sent to chatId.
 * Returns true if allowed, false if rate-limited.
 */
export function canSend(chatId) {
  const bucket = _getBucket(chatId);
  _refill(bucket);
  if (bucket.tokens > 0) {
    bucket.tokens--;
    return true;
  }
  bus.emit(EV.RATE_LIMITED, { chatId });
  logger.warn(`Rate limit hit for ${chatId}. Slow down to avoid bans.`);
  return false;
}

/**
 * Wait until sending is allowed (blocking delay).
 */
export async function waitForSlot(chatId) {
  while (!canSend(chatId)) {
    await new Promise(r => setTimeout(r, 2000));
  }
}

/** Reset bucket for a chat (e.g. after window passes). */
export function resetBucket(chatId) {
  _buckets.delete(chatId);
}

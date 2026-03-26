/**
 * tests/ratelimit.test.js
 */
import { canSend, resetBucket } from '../src/core/ratelimit.js';

describe('Rate Limiter', () => {
  const CHAT = 'test-chat@c.us';

  beforeEach(() => resetBucket(CHAT));

  test('allows messages within limit', () => {
    for (let i = 0; i < 10; i++) {
      expect(canSend(CHAT)).toBe(true);
    }
  });

  test('blocks after limit exceeded', () => {
    for (let i = 0; i < 10; i++) canSend(CHAT);
    expect(canSend(CHAT)).toBe(false);
  });

  test('independent buckets per chat', () => {
    const OTHER = 'other@c.us';
    resetBucket(OTHER);
    for (let i = 0; i < 10; i++) canSend(CHAT);
    expect(canSend(OTHER)).toBe(true);
  });
});

/**
 * tests/bot-engine-session-stats.test.js — shutdown stats formatting
 */
import { describe, expect, test } from 'vitest';
import { formatBotSessionStatsLines } from '../src/bot/engine.js';

describe('formatBotSessionStatsLines', () => {
  const t0 = Date.UTC(2025, 0, 1, 12, 0, 0);

  test('zero messages shows compact message', () => {
    const lines = formatBotSessionStatsLines({
      nowMs: t0 + 90_000,
      sessionStartedAt: t0,
      messagesProcessed: 0,
      rules: [],
      plugins: [],
    });
    expect(lines).toContain('─── Bot Session Stats ───');
    expect(lines).toContain('Uptime: 1m');
    expect(lines).toContain('No messages processed this session.');
    expect(lines.some((l) => l.startsWith('Rules:'))).toBe(false);
  });

  test('with activity prints rules and plugins tables', () => {
    const last = new Date(2025, 0, 1, 14, 32, 0).getTime();
    const lines = formatBotSessionStatsLines({
      nowMs: t0 + 8100_000,
      sessionStartedAt: t0,
      messagesProcessed: 142,
      rules: [
        {
          name: 'Auto-reply when away',
          matched: 0,
          executed: 0,
          lastFiredAt: null,
        },
        {
          name: 'Urgent keyword alert',
          matched: 12,
          executed: 12,
          lastFiredAt: last,
        },
      ],
      plugins: [
        { name: 'ping', invoked: 7, errors: 0 },
        { name: 'echo', invoked: 3, errors: 1 },
      ],
    });
    expect(lines).toContain('Messages processed: 142');
    expect(lines).toContain('Rules:');
    expect(lines).toContain('Plugins:');
    expect(lines.some((l) => l.includes('Urgent keyword alert'))).toBe(true);
    expect(lines.some((l) => l.includes('last: 14:32'))).toBe(true);
    expect(lines.some((l) => l.includes('ping') && l.includes('invoked: 7'))).toBe(
      true,
    );
  });
});

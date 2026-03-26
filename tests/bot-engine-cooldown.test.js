/**
 * tests/bot-engine-cooldown.test.js — per-rule cooldown (ruleId × chatId)
 */
import {
  recordRuleCooldownFire,
  ruleCooldownBlocksExecution,
} from '../src/bot/engine.js';

describe('bot engine rule cooldown', () => {
  const ruleId = 'rule-1';
  const chatA = '111@c.us';
  const chatB = '222@c.us';

  test('no cooldown field never blocks', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    recordRuleCooldownFire(ruleId, chatA, t0, map);
    expect(
      ruleCooldownBlocksExecution({}, ruleId, chatA, t0 + 1_000, map),
    ).toBe(false);
  });

  test('invalid or non-positive cooldown never blocks', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    recordRuleCooldownFire(ruleId, chatA, t0, map);
    for (const cooldown of [0, -5, NaN]) {
      expect(
        ruleCooldownBlocksExecution(
          { cooldown },
          ruleId,
          chatA,
          t0 + 1_000,
          map,
        ),
      ).toBe(false);
    }
  });

  test('blocks inside window, allows after window', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    recordRuleCooldownFire(ruleId, chatA, t0, map);
    expect(
      ruleCooldownBlocksExecution(
        { cooldown: 30 },
        ruleId,
        chatA,
        t0 + 29_000,
        map,
      ),
    ).toBe(true);
    expect(
      ruleCooldownBlocksExecution(
        { cooldown: 30 },
        ruleId,
        chatA,
        t0 + 30_000,
        map,
      ),
    ).toBe(false);
  });

  test('cooldown is independent per chat (same rule)', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    recordRuleCooldownFire(ruleId, chatA, t0, map);
    expect(
      ruleCooldownBlocksExecution(
        { cooldown: 60 },
        ruleId,
        chatB,
        t0 + 1_000,
        map,
      ),
    ).toBe(false);
  });

  test('cooldown is independent per rule (same chat)', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    recordRuleCooldownFire('rule-a', chatA, t0, map);
    expect(
      ruleCooldownBlocksExecution(
        { cooldown: 60 },
        'rule-b',
        chatA,
        t0 + 1_000,
        map,
      ),
    ).toBe(false);
  });

  test('first fire has no prior timestamp and does not block', () => {
    const map = new Map();
    const t0 = 1_700_000_000_000;
    expect(
      ruleCooldownBlocksExecution(
        { cooldown: 10 },
        ruleId,
        chatA,
        t0,
        map,
      ),
    ).toBe(false);
  });
});

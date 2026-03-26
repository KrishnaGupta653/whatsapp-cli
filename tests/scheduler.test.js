/**
 * tests/scheduler.test.js
 */
import { describe, test, expect, vi, afterEach } from 'vitest';

vi.mock('../src/core/client.js', () => ({
  safeSend: vi.fn().mockResolvedValue(undefined),
}));

import {
  scheduleMessage,
  listScheduled,
  cancelScheduled,
  tickScheduler,
  startScheduler,
  stopScheduler,
} from '../src/automation/scheduler.js';
import { safeSend } from '../src/core/client.js';

afterEach(() => {
  stopScheduler();
  vi.clearAllMocks();
});

describe('Scheduler', () => {
  test('schedules a message', async () => {
    const id = await scheduleMessage('123@c.us', 'Hello!', Date.now() + 60000, 'Test');
    expect(id).toMatch(/^sched-/);
    const pending = listScheduled();
    expect(pending.some(t => t.id === id)).toBe(true);
  });

  test('cancels a scheduled message', async () => {
    const id = await scheduleMessage('456@c.us', 'Cancel me', Date.now() + 60000);
    const result = await cancelScheduled(id);
    expect(result).toBe(true);
    expect(listScheduled().some(t => t.id === id)).toBe(false);
  });

  test('cancel returns false for unknown id', async () => {
    const result = await cancelScheduled('nonexistent-id');
    expect(result).toBe(false);
  });

  test('due task fires on manual tick (0ms horizon)', async () => {
    const chatId = 'immediate-test@c.us';
    const body = 'ping-immediate';
    const id = await scheduleMessage(chatId, body, Date.now(), 'now');
    expect(listScheduled().some(t => t.id === id)).toBe(true);

    await tickScheduler();

    expect(safeSend).toHaveBeenCalledWith(chatId, body);
    expect(listScheduled().some(t => t.id === id)).toBe(false);
  });

  test('startScheduler does not double-initialize', () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    startScheduler();
    const afterFirst = spy.mock.calls.length;
    startScheduler();
    expect(spy.mock.calls.length).toBe(afterFirst);
    spy.mockRestore();
  });
});

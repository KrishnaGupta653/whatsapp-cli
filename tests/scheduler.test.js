/**
 * tests/scheduler.test.js
 */
import { scheduleMessage, listScheduled, cancelScheduled } from '../src/automation/scheduler.js';
import fs from 'fs';
import path from 'path';

const SCHED_FILE = './data/scheduled.json';

describe('Scheduler', () => {
  test('schedules a message', () => {
    const id = scheduleMessage('123@c.us', 'Hello!', Date.now() + 60000, 'Test');
    expect(id).toMatch(/^sched-/);
    const pending = listScheduled();
    expect(pending.some(t => t.id === id)).toBe(true);
  });

  test('cancels a scheduled message', () => {
    const id = scheduleMessage('456@c.us', 'Cancel me', Date.now() + 60000);
    const result = cancelScheduled(id);
    expect(result).toBe(true);
    expect(listScheduled().some(t => t.id === id)).toBe(false);
  });

  test('cancel returns false for unknown id', () => {
    expect(cancelScheduled('nonexistent-id')).toBe(false);
  });
});

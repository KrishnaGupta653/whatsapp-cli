import { describe, expect, test } from 'vitest';
import {
  isPersistableHistoryEntry,
  loadReplHistory,
  saveReplHistory,
} from '../src/ui/history.js';

describe('REPL history', () => {
  test('does not persist commands that contain message text or local file paths', () => {
    expect(isPersistableHistoryEntry('send Alice private message')).toBe(false);
    expect(isPersistableHistoryEntry('sendfile Alice ./private.png')).toBe(false);
    expect(isPersistableHistoryEntry('schedule Alice 10 private reminder')).toBe(false);
    expect(isPersistableHistoryEntry('read Alice --limit 20')).toBe(true);
  });

  test('loads the newest valid entries first and obeys its limit', () => {
    const history = loadReplHistory({
      historyPath: 'ignored',
      readFileSync: () => 'list\nsend Alice secret\nread Alice\nstatus\n',
      limit: 2,
    });

    expect(history).toEqual(['status', 'read Alice']);
  });

  test('writes only safe entries oldest first through an atomic replacement', () => {
    const calls = [];
    const saved = saveReplHistory(
      ['status', 'send Alice secret', 'read Alice'],
      {
        historyPath: 'data/work/repl-history.txt',
        mkdirSync: (...args) => calls.push(['mkdir', ...args]),
        writeFileSync: (...args) => calls.push(['write', ...args]),
        renameSync: (...args) => calls.push(['rename', ...args]),
      },
    );

    expect(saved).toBe(true);
    expect(calls).toEqual([
      ['mkdir', 'data/work', { recursive: true }],
      ['write', 'data/work/repl-history.txt.tmp', 'read Alice\nstatus\n', 'utf8'],
      ['rename', 'data/work/repl-history.txt.tmp', 'data/work/repl-history.txt'],
    ]);
  });
});

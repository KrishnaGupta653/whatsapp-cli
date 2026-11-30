import { describe, expect, test, vi } from 'vitest';
import {
  getStoredMediaMessages,
  searchStoredMessages,
} from '../src/ui/livechat.js';

describe('live-chat local storage helpers', () => {
  test('awaits and returns stored search results', async () => {
    const store = {
      search: vi.fn().mockResolvedValue([{ id: 'message-1', body: 'hello' }]),
    };

    await expect(searchStoredMessages(store, 'chat-1', 'hello')).resolves.toEqual([
      { id: 'message-1', body: 'hello' },
    ]);
    expect(store.search).toHaveBeenCalledWith('chat-1', 'hello', 20);
  });

  test('awaits messages before filtering saved media', async () => {
    const store = {
      getMessages: vi.fn().mockResolvedValue([
        { id: 'text', hasMedia: false },
        { id: 'image', hasMedia: true },
      ]),
    };

    await expect(getStoredMediaMessages(store, 'chat-1')).resolves.toEqual([
      { id: 'image', hasMedia: true },
    ]);
    expect(store.getMessages).toHaveBeenCalledWith('chat-1', 100);
  });
});

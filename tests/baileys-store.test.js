/**
 * tests/baileys-store.test.js — Test Baileys data store
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { BaileysDataStore } from '../src/core/baileys-store.js';
import { serializeMessageKey } from '../src/core/baileys-compat.js';

describe('BaileysDataStore', () => {
  let store;

  beforeEach(() => {
    store = new BaileysDataStore();
  });

  test('initializes with empty maps', () => {
    expect(store.chats.size).toBe(0);
    expect(store.contacts.size).toBe(0);
    expect(store.messages.size).toBe(0);
  });

  test('normalizes JID correctly', () => {
    const result = store.normalizeJid('TEST@c.us');
    expect(typeof result).toBe('string');
  });

  test('indexes messages correctly', () => {
    const message = {
      key: {
        remoteJid: 'test@c.us',
        id: 'msg123',
      },
      messageTimestamp: 1640995200,
    };

    store.indexMessage(message);
    expect(store.messages.size).toBe(1);
    expect(store.chats.get('test@s.whatsapp.net')).toMatchObject({
      id: 'test@s.whatsapp.net',
      conversationTimestamp: 1640995200,
    });
  });

  test('does not expose status broadcasts as chats', () => {
    store.indexMessage({
      key: { remoteJid: 'status@broadcast', id: 'status1', fromMe: false },
      messageTimestamp: 1640995200,
    });

    expect(store.chats.size).toBe(0);
    expect(store.messages.size).toBe(1);
  });

  test('skips indexing messages without key', () => {
    const message = { messageTimestamp: 1640995200 };
    store.indexMessage(message);
    expect(store.messages.size).toBe(0);
  });

  test('queues encoded messages and chat snapshots for persistence', () => {
    const persistence = {
      enqueueMessage: vi.fn(),
      enqueueChat: vi.fn(),
    };
    const rawMessage = Buffer.from('encoded');
    store = new BaileysDataStore({
      persistence,
      encodeRawMessage: () => rawMessage,
    });
    const message = {
      key: {
        remoteJid: '123@s.whatsapp.net',
        id: 'msg-persist',
        fromMe: false,
      },
      messageTimestamp: 1640995200,
      message: { conversation: 'hello' },
    };

    store.indexMessage(message);

    expect(persistence.enqueueMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'false_123@s.whatsapp.net_msg-persist',
        body: 'hello',
        rawMessage,
      }),
    );
    expect(persistence.enqueueChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: '123@s.whatsapp.net' }),
    );
  });

  test('hydrates cached state without queuing it again', () => {
    const persistence = {
      enqueueMessage: vi.fn(),
      enqueueChat: vi.fn(),
      enqueueContact: vi.fn(),
    };
    store = new BaileysDataStore({ persistence });
    const message = {
      key: {
        remoteJid: '123@s.whatsapp.net',
        id: 'msg-cached',
        fromMe: false,
      },
      messageTimestamp: 1640995200,
    };

    store.hydrate({
      chats: [{ id: '123@s.whatsapp.net', name: 'Alice' }],
      contacts: [{ id: '123@s.whatsapp.net', name: 'Alice' }],
      messages: [message],
    });

    expect(store.getMessagesForChat('123@s.whatsapp.net')).toEqual([message]);
    expect(persistence.enqueueMessage).not.toHaveBeenCalled();
    expect(persistence.enqueueChat).not.toHaveBeenCalled();
    expect(persistence.enqueueContact).not.toHaveBeenCalled();
  });

  test('does not persist status-broadcast messages', () => {
    const persistence = { enqueueMessage: vi.fn(), enqueueChat: vi.fn() };
    store = new BaileysDataStore({
      persistence,
      encodeRawMessage: () => Buffer.from('encoded'),
    });

    store.indexMessage({
      key: {
        remoteJid: 'status@broadcast',
        id: 'status-1',
        fromMe: false,
      },
      messageTimestamp: 1640995200,
      message: { conversation: 'status update' },
    });

    expect(persistence.enqueueMessage).not.toHaveBeenCalled();
    expect(persistence.enqueueChat).not.toHaveBeenCalled();
  });

  test('persists phone-number mappings alongside LID contacts', () => {
    const persistence = { enqueueContact: vi.fn() };
    store = new BaileysDataStore({ persistence });
    const lid = '123456789@lid';
    const handlers = new Map();
    store.bind({
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    handlers.get("contacts.upsert")([{ id: lid, name: "Alice" }]);

    handlers.get("lid-mapping.update")({
      lid,
      pn: '15550001111@s.whatsapp.net',
    });

    expect(persistence.enqueueContact).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: lid,
        phoneJid: '15550001111@s.whatsapp.net',
      }),
    );
  });

  test('retrieves messages by serialized ID', () => {
    const message = {
      key: {
        remoteJid: 'test@c.us',
        id: 'msg123',
        fromMe: false,
      },
      messageTimestamp: 1640995200,
    };

    store.indexMessage(message);
    const result = store.getMessageBySerializedId('false_test@c.us_msg123');
    expect(result).toBe(message);
  });

  test('returns null for non-existent message', () => {
    const result = store.getMessageBySerializedId('nonexistent');
    expect(result).toBeNull();
  });

  test('retrieves messages for chat', () => {
    const message1 = {
      key: { remoteJid: 'chat@c.us', id: 'msg1', fromMe: false },
      messageTimestamp: 1640995200,
    };
    const message2 = {
      key: { remoteJid: 'chat@c.us', id: 'msg2', fromMe: false },
      messageTimestamp: 1640995300,
    };
    const message3 = {
      key: { remoteJid: 'other@c.us', id: 'msg3', fromMe: false },
      messageTimestamp: 1640995400,
    };

    store.indexMessage(message1);
    store.indexMessage(message2);
    store.indexMessage(message3);

    const result = store.getMessagesForChat('chat@c.us');
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(message1);
    expect(result[1]).toBe(message2);
  });

  test('updates and deletes messages in the chat index', () => {
    const message = {
      key: { remoteJid: 'chat@c.us', id: 'msg1', fromMe: false },
      messageTimestamp: 1640995200,
    };
    const updated = { ...message, messageTimestamp: 1640995300 };

    store.indexMessage(message);
    store.indexMessage(updated);

    expect(store.getMessagesForChat('chat@c.us')).toEqual([updated]);

    store.handleMessagesDelete({ keys: [message.key] });
    expect(store.getMessagesForChat('chat@c.us')).toEqual([]);
  });

  test('keeps chat messages chronologically ordered with stable timestamp ties', () => {
    const first = {
      key: { remoteJid: 'chat@c.us', id: 'first', fromMe: false },
      messageTimestamp: 10,
    };
    const second = {
      key: { remoteJid: 'chat@c.us', id: 'second', fromMe: false },
      messageTimestamp: 10,
    };
    const older = {
      key: { remoteJid: 'chat@c.us', id: 'older', fromMe: false },
      messageTimestamp: 9,
    };

    store.indexMessage(first);
    store.indexMessage(second);
    store.indexMessage(older);
    expect(store.getMessagesForChat('chat@c.us')).toEqual([
      older,
      first,
      second,
    ]);
    expect(store.getLastMessageForChat('chat@c.us')).toBe(second);

    const updatedFirst = { ...first, messageTimestamp: 11 };
    store.indexMessage(updatedFirst);
    expect(store.getMessagesForChat('chat@c.us')).toEqual([
      older,
      second,
      updatedFirst,
    ]);
  });

  test('returns only the bounded page before a retained cursor', () => {
    const messages = [4, 1, 3, 2, 5].map((timestamp, index) => ({
      key: {
        remoteJid: 'chat@c.us',
        id: `msg${index}`,
        fromMe: false,
      },
      messageTimestamp: timestamp,
    }));
    for (const message of messages) store.indexMessage(message);

    expect(
      store.getMessagesBefore(
        'chat@c.us',
        serializeMessageKey(messages[2].key),
        2,
      ),
    ).toEqual([messages[1], messages[3]]);
  });

  test('applies message updates without duplicating the chat index entry', () => {
    const handlers = new Map();
    store.bind({
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    const message = {
      key: { remoteJid: 'chat@c.us', id: 'msg1', fromMe: false },
      messageTimestamp: 2,
    };
    const otherMessage = {
      key: { remoteJid: 'chat@c.us', id: 'msg2', fromMe: false },
      messageTimestamp: 1,
    };
    store.indexMessage(message);
    store.indexMessage(otherMessage);

    handlers.get('messages.update')([
      { key: message.key, update: { status: 3, messageTimestamp: 0 } },
    ]);

    expect(store.messages.size).toBe(2);
    expect(store.getMessageBySerializedId(serializeMessageKey(message.key))).toMatchObject({
      status: 3,
    });
    expect(store.getMessagesForChat('chat@c.us')).toEqual([
      store.getMessageBySerializedId(serializeMessageKey(message.key)),
      otherMessage,
    ]);
  });

  test('evicts the oldest messages above the per-chat capacity', () => {
    for (let index = 0; index <= 500; index++) {
      store.indexMessage({
        key: {
          remoteJid: 'chat@c.us',
          id: `msg${index}`,
          fromMe: false,
        },
        messageTimestamp: index,
      });
    }

    const messages = store.getMessagesForChat('chat@c.us', 1000);
    expect(messages).toHaveLength(500);
    expect(messages[0].key.id).toBe('msg1');
    expect(messages[499].key.id).toBe('msg500');
    expect(store.messages.has(serializeMessageKey({
      remoteJid: 'chat@c.us',
      id: 'msg0',
      fromMe: false,
    }))).toBe(false);
  });

  test('evicts globally oldest messages above the global capacity', () => {
    const chatCount = 501;
    let oldestKey;
    let nextKey;
    for (let index = 0; index <= 50_000; index++) {
      const key = {
        remoteJid: `chat${index % chatCount}@s.whatsapp.net`,
        id: `msg${index}`,
        fromMe: false,
      };
      if (index === 0) oldestKey = key;
      if (index === 1) nextKey = key;
      store.indexMessage({ key, messageTimestamp: index });
    }

    expect(store.messages.size).toBe(50_000);
    expect(store.getMessageBySerializedId(serializeMessageKey(oldestKey))).toBeNull();
    expect(store.getMessageBySerializedId(serializeMessageKey(nextKey))).not.toBeNull();
  });

  test('removes indexed messages when their chat is deleted', () => {
    const handlers = new Map();
    store.bind({
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    store.indexMessage({
      key: { remoteJid: 'chat@c.us', id: 'msg1', fromMe: false },
      messageTimestamp: 1,
    });
    store.chats.set('chat@s.whatsapp.net', { id: 'chat@s.whatsapp.net' });

    handlers.get('chats.delete')(['chat@c.us']);

    expect(store.chats.size).toBe(0);
    expect(store.messages.size).toBe(0);
    expect(store.getMessagesForChat('chat@c.us')).toEqual([]);
  });

  test('does not treat an empty history batch as initial sync completion', async () => {
    const handlers = new Map();
    store.bind({
      on(event, handler) {
        handlers.set(event, handler);
      },
    });

    let resolved = false;
    const waiting = store.waitForInitialSync(1000).then(() => {
      resolved = true;
    });

    handlers.get('messaging-history.set')({
      chats: [],
      contacts: [],
      messages: [],
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    handlers.get('messaging-history.set')({
      chats: [{ id: 'chat@c.us' }],
      contacts: [],
      messages: [],
    });
    await waiting;
    expect(resolved).toBe(true);
  });

  test('completes initial sync when Baileys reports an empty sync complete', async () => {
    const handlers = new Map();
    store.bind({
      on(event, handler) {
        handlers.set(event, handler);
      },
    });

    const waiting = store.waitForInitialSync(1000);
    handlers.get('messaging-history.status')({ status: 'complete' });

    await expect(waiting).resolves.toBeUndefined();
  });
});
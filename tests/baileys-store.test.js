/**
 * tests/baileys-store.test.js — Test Baileys data store
 */

import { describe, test, expect, beforeEach } from 'vitest';
import { BaileysDataStore } from '../src/core/baileys-store.js';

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
  });

  test('skips indexing messages without key', () => {
    const message = { messageTimestamp: 1640995200 };
    store.indexMessage(message);
    expect(store.messages.size).toBe(0);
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
});
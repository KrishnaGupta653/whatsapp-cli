/**
 * tests/baileys-compat.test.js — Test Baileys compatibility functions
 */

import { describe, test, expect } from 'vitest';
import {
  serializeMessageKey,
  parseSerializedMessageKey,
  statusToAckLabel,
} from '../src/core/baileys-compat.js';

describe('baileys-compat', () => {
  describe('serializeMessageKey', () => {
    test('serializes message key correctly', () => {
      const key = {
        remoteJid: 'test@c.us',
        id: 'msg123',
        fromMe: true,
      };

      const result = serializeMessageKey(key);
      expect(result).toBe('true_test@c.us_msg123');
    });

    test('handles fromMe false', () => {
      const key = {
        remoteJid: 'test@c.us',
        id: 'msg123',
        fromMe: false,
      };

      const result = serializeMessageKey(key);
      expect(result).toBe('false_test@c.us_msg123');
    });

    test('returns empty string for invalid key', () => {
      expect(serializeMessageKey(null)).toBe('');
      expect(serializeMessageKey({})).toBe('');
      expect(serializeMessageKey({ remoteJid: 'test@c.us' })).toBe('');
    });
  });

  describe('parseSerializedMessageKey', () => {
    test('parses serialized key correctly', () => {
      const result = parseSerializedMessageKey('true_test@c.us_msg123');
      
      expect(result).toEqual({
        fromMe: true,
        remoteJid: 'test@c.us',
        id: 'msg123',
      });
    });

    test('handles fromMe false', () => {
      const result = parseSerializedMessageKey('false_group@g.us_msg456');
      
      expect(result).toEqual({
        fromMe: false,
        remoteJid: 'group@g.us',
        id: 'msg456',
      });
    });

    test('returns null for invalid format', () => {
      expect(parseSerializedMessageKey('')).toBeNull();
      expect(parseSerializedMessageKey('invalid')).toBeNull();
      expect(parseSerializedMessageKey('true_incomplete')).toBeNull();
      expect(parseSerializedMessageKey(null)).toBeNull();
    });
  });

  describe('statusToAckLabel', () => {
    test('converts status to labels', () => {
      expect(statusToAckLabel(0)).toBe('error');
      expect(statusToAckLabel(1)).toBe('pending');
      expect(statusToAckLabel(2)).toBe('sent');
      expect(statusToAckLabel(3)).toBe('delivered');
      expect(statusToAckLabel(4)).toBe('read');
    });

    test('handles invalid status', () => {
      expect(statusToAckLabel(-1)).toBe('pending');
      expect(statusToAckLabel(99)).toBe('pending');
      expect(statusToAckLabel(null)).toBe('pending');
    });
  });
});
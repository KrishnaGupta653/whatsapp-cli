/**
 * tests/messaging.test.js — Mock-based message send tests
 */

import {
  resolveContact,
  resolveContactInteractive,
} from "../src/core/client.js";
import { isMessageTooOldToDeleteError } from "../src/commands/messaging.js";

function mockWaClient({ contacts = [], chats = [] } = {}) {
  return {
    getContacts: async () => contacts,
    getChats: async () => chats,
  };
}

describe("resolveContact (groups + contacts)", () => {
  test("passes @g.us JID through unchanged", async () => {
    const client = mockWaClient();
    await expect(resolveContact(client, "120301@g.us")).resolves.toBe(
      "120301@g.us",
    );
  });

  test("normalizes @c.us JID to Baileys @s.whatsapp.net", async () => {
    const client = mockWaClient();
    await expect(resolveContact(client, "441234567890@c.us")).resolves.toBe(
      "441234567890@s.whatsapp.net",
    );
  });

  test("resolves group chat by name substring", async () => {
    const chats = [
      {
        isGroup: true,
        name: "Family Group",
        id: { _serialized: "grp111@g.us" },
      },
      {
        isGroup: false,
        name: "Other",
        id: { _serialized: "999@c.us" },
      },
    ];
    const client = mockWaClient({ contacts: [], chats });
    await expect(resolveContact(client, "Family")).resolves.toBe("grp111@g.us");
  });

  test("throws disambiguation when contact and group both match", async () => {
    const contacts = [
      {
        pushname: "Team",
        name: null,
        number: "1",
        id: { _serialized: "1@c.us" },
      },
    ];
    const chats = [
      {
        isGroup: true,
        name: "Team",
        id: { _serialized: "99@g.us" },
      },
    ];
    const client = mockWaClient({ contacts, chats });
    await expect(resolveContact(client, "Team")).rejects.toThrow(
      /Multiple matches/,
    );
  });

  test("no match when group name does not match", async () => {
    const chats = [
      {
        isGroup: true,
        name: "Other Group",
        id: { _serialized: "x@g.us" },
      },
    ];
    const client = mockWaClient({ contacts: [], chats });
    await expect(resolveContact(client, "Missing")).rejects.toThrow(/No match/);
  });
});

describe("resolveContactInteractive (groups)", () => {
  test("returns group JID when prompt selects group option", async () => {
    const contacts = [
      {
        pushname: "Alice",
        name: null,
        number: "1",
        id: { _serialized: "1@c.us" },
      },
    ];
    const chats = [
      {
        isGroup: true,
        name: "Work Team",
        id: { _serialized: "work@g.us" },
      },
    ];
    const client = mockWaClient({ contacts, chats });
    const jid = await resolveContactInteractive(client, "Work", async (options) => {
      const groupOpt = options.find((o) => o.jid === "work@g.us");
      expect(groupOpt).toBeDefined();
      return groupOpt.index;
    });
    expect(jid).toBe("work@g.us");
  });
});

describe('Input Sanitizer', () => {
  // Inline the sanitizer logic to test independently
  function sanitize(input) {
    if (typeof input !== 'string') return '';
    return input.slice(0, 4096).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }

  test('passes normal text unchanged', () => {
    expect(sanitize('Hello, World!')).toBe('Hello, World!');
  });

  test('strips null bytes and control chars', () => {
    expect(sanitize('Hello\x00World')).toBe('HelloWorld');
    expect(sanitize('Test\x01\x02\x1F')).toBe('Test');
  });

  test('preserves newlines and tabs', () => {
    expect(sanitize('line1\nline2\ttab')).toBe('line1\nline2\ttab');
  });

  test('truncates at 4096 chars', () => {
    const long = 'a'.repeat(5000);
    expect(sanitize(long).length).toBe(4096);
  });

  test('returns empty string for non-string', () => {
    expect(sanitize(null)).toBe('');
    expect(sanitize(42)).toBe('');
  });
});

describe("isMessageTooOldToDeleteError", () => {
  test("detects common too-old / time-window phrasing", () => {
    expect(isMessageTooOldToDeleteError(new Error("Message is too old to delete"))).toBe(
      true,
    );
    expect(isMessageTooOldToDeleteError(new Error("older than 60 hours"))).toBe(true);
    expect(
      isMessageTooOldToDeleteError(new Error("Cannot revoke after 1 hour")),
    ).toBe(true);
  });

  test("returns false for unrelated errors", () => {
    expect(isMessageTooOldToDeleteError(new Error("Network error"))).toBe(false);
    expect(isMessageTooOldToDeleteError(null)).toBe(false);
  });
});

describe('Rule Matcher', () => {
  function matchesRule(msg, rule) {
    if (rule.keyword && !msg.body.toLowerCase().includes(rule.keyword.toLowerCase())) return false;
    if (rule.from    && !msg.from.includes(rule.from)) return false;
    if (rule.groupsOnly && !msg.isGroup) return false;
    if (rule.dmsOnly    && msg.isGroup)  return false;
    if (rule.regex) {
      try { if (!new RegExp(rule.regex, 'i').test(msg.body)) return false; }
      catch (_) { return false; }
    }
    return true;
  }

  const msg = { body: 'Hello urgent world', from: '123@c.us', isGroup: false };

  test('keyword match', () => {
    expect(matchesRule(msg, { keyword: 'urgent' })).toBe(true);
    expect(matchesRule(msg, { keyword: 'missing' })).toBe(false);
  });

  test('regex match', () => {
    expect(matchesRule(msg, { regex: '^hello' })).toBe(true);
    expect(matchesRule(msg, { regex: '^world' })).toBe(false);
  });

  test('dmsOnly blocks group messages', () => {
    const grpMsg = { ...msg, isGroup: true };
    expect(matchesRule(grpMsg, { dmsOnly: true })).toBe(false);
    expect(matchesRule(msg,    { dmsOnly: true })).toBe(true);
  });

  test('groupsOnly blocks DMs', () => {
    expect(matchesRule(msg, { groupsOnly: true })).toBe(false);
    const grpMsg = { ...msg, isGroup: true };
    expect(matchesRule(grpMsg, { groupsOnly: true })).toBe(true);
  });
});

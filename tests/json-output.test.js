/**
 * JSON stdout shapes for --json CLI mode (scripting).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchMessages = vi.fn();
const sendSeen = vi.fn();
const getChats = vi.fn(async () => [
  {
    name: "Bob",
    id: { _serialized: "x@c.us" },
    unreadCount: 1,
    lastMessage: { type: "chat", body: "hey", timestamp: 1700000000 },
  },
]);

vi.mock("../src/core/client.js", () => ({
  getClient: vi.fn(() => ({
    getChats,
    getContacts: vi.fn(async () => [
      {
        pushname: "Ann",
        number: "15550001111",
        id: { _serialized: "15550001111@c.us" },
        isBusiness: false,
        isGroup: false,
      },
    ]),
    getContactById: vi.fn(async () => ({})),
    getChatById: vi.fn(async () => ({
      fetchMessages,
      sendSeen,
    })),
  })),
  getState: vi.fn(() => "READY"),
  getOrCreateClient: vi.fn(async () => ({
    getChats,
    getContacts: vi.fn(async () => [
      {
        pushname: "Ann",
        number: "15550001111",
        id: { _serialized: "15550001111@c.us" },
        isBusiness: false,
        isGroup: false,
      },
    ]),
    getContactById: vi.fn(async () => ({})),
    getChatById: vi.fn(async () => ({
      fetchMessages,
      sendSeen,
    })),
  })),
  resolveContact: vi.fn(async () => "x@c.us"),
}));

import { listChats, readMessages } from "../src/commands/messaging.js";
import { listContacts } from "../src/commands/contacts.js";

describe("listChats / readMessages / listContacts JSON", () => {
  let writeSpy;

  beforeEach(() => {
    fetchMessages.mockResolvedValue([
      {
        id: { _serialized: "msg1" },
        body: "hello",
        fromMe: false,
        timestamp: 1700000000,
        type: "chat",
        ack: 3,
      },
    ]);
    writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    writeSpy.mockRestore();
    vi.clearAllMocks();
  });

  it("listChats --json emits array of chat rows", async () => {
    await listChats({ json: true, limit: "20" });
    const line = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    const data = JSON.parse(line);
    expect(Array.isArray(data)).toBe(true);
    expect(data[0]).toEqual({
      name: "Bob",
      jid: "x@c.us",
      unread: 1,
      lastMessage: "hey",
      timestamp: 1700000000000,
    });
  });

  it("passes the list limit and unread filter to the chat facade", async () => {
    await listChats({ json: true, limit: "7", unread: true });

    expect(getChats).toHaveBeenCalledWith({ limit: 7, unread: true });
  });

  it("readMessages --json emits message rows", async () => {
    await readMessages("Bob", { json: true, limit: "30" });
    const line = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    const data = JSON.parse(line);
    expect(data[0]).toMatchObject({
      id: "msg1",
      body: "hello",
      fromMe: false,
      timestamp: 1700000000000,
      type: "chat",
      ackStatus: "read",
    });
  });

  it("listContacts --json emits contact rows", async () => {
    await listContacts({ json: true, limit: "30" });
    const line = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    const data = JSON.parse(line);
    expect(data[0]).toEqual({
      name: "Ann",
      number: "15550001111",
      jid: "15550001111@c.us",
      isBusiness: false,
    });
  });
});

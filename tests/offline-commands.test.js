import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  client: {
    getClient: vi.fn(() => null),
    getOrCreateClient: vi.fn(),
    getState: vi.fn(() => "DISCONNECTED"),
    resolveContact: vi.fn(),
    safeSend: vi.fn(),
  },
  store: {
    close: vi.fn(async () => {}),
    findChat: vi.fn(),
    getContacts: vi.fn(),
    getMessages: vi.fn(),
    getRecentChats: vi.fn(),
    stats: vi.fn(),
  },
  createMessageStore: vi.fn(),
  getLastSyncLabel: vi.fn(() => "never"),
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../src/core/client.js", () => mocks.client);
vi.mock("../src/storage/messages.js", () => ({
  createMessageStore: mocks.createMessageStore,
}));
vi.mock("../src/storage/session.js", () => ({
  getLastSyncLabel: mocks.getLastSyncLabel,
}));
vi.mock("../src/core/logger.js", () => ({ logger: mocks.logger }));

import { listChats, readMessages } from "../src/commands/messaging.js";
import { listContacts } from "../src/commands/contacts.js";

function captureStdout() {
  const chunks = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    chunks.push(String(chunk));
    return true;
  });
  return {
    read: () => JSON.parse(chunks.join("")),
    restore: () => write.mockRestore(),
  };
}

describe("offline-first commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createMessageStore.mockResolvedValue(mocks.store);
    mocks.store.stats.mockResolvedValue({ chats: 1, total: 1, contacts: 1 });
    mocks.store.getRecentChats.mockResolvedValue([
      {
        chat_id: "120363000000000000@g.us",
        name: "Budget",
        unread_count: 2,
        is_group: true,
        is_muted: false,
        last_ts: 1700000000000,
        last_body: "Monthly totals",
        last_type: "chat",
      },
    ]);
    mocks.store.findChat.mockResolvedValue({
      chat_id: "120363000000000000@g.us",
      name: "Budget",
    });
    mocks.store.getMessages.mockResolvedValue([
      {
        id: "false_120363000000000000@g.us_msg-1",
        body: "Monthly totals",
        fromMe: false,
        timestamp: 1700000000000,
        type: "chat",
        ackStatus: "pending",
      },
    ]);
    mocks.store.getContacts.mockResolvedValue([
      {
        id: "123@s.whatsapp.net",
        name: "Alice",
        notify: "Alice A",
        isBusiness: false,
      },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists cached chats without connecting and preserves list JSON fields", async () => {
    const output = captureStdout();
    await listChats({ json: true });

    expect(output.read()).toEqual([
      {
        name: "Budget",
        jid: "120363000000000000@g.us",
        unread: 2,
        lastMessage: "Monthly totals",
        timestamp: 1700000000000,
      },
    ]);
    expect(mocks.client.getOrCreateClient).not.toHaveBeenCalled();
    expect(mocks.store.close).toHaveBeenCalledOnce();
    output.restore();
  });

  it("reads cached messages offline only when read receipts are disabled", async () => {
    const output = captureStdout();
    await readMessages("Budget", { noRead: true, json: true });

    expect(output.read()).toEqual([
      {
        id: "false_120363000000000000@g.us_msg-1",
        body: "Monthly totals",
        fromMe: false,
        timestamp: 1700000000000,
        type: "chat",
        ackStatus: "pending",
      },
    ]);
    expect(mocks.client.getOrCreateClient).not.toHaveBeenCalled();
    output.restore();
  });

  it("connects for a normal read so it can send a read receipt", async () => {
    const chat = {
      fetchMessages: vi.fn(async () => [
        {
          id: { _serialized: "false_123@s.whatsapp.net_live" },
          body: "live",
          fromMe: false,
          timestamp: 1700000000,
          type: "chat",
          ack: 0,
        },
      ]),
      sendSeen: vi.fn(async () => {}),
    };
    const client = {
      getContactById: vi.fn(async () => ({ name: "Alice" })),
      getChatById: vi.fn(async () => chat),
    };
    mocks.client.getOrCreateClient.mockResolvedValue(client);
    mocks.client.resolveContact.mockResolvedValue("123@s.whatsapp.net");
    const output = captureStdout();

    await readMessages("Alice", { json: true });

    expect(mocks.client.getOrCreateClient).toHaveBeenCalledOnce();
    expect(chat.sendSeen).toHaveBeenCalledOnce();
    expect(mocks.createMessageStore).not.toHaveBeenCalled();
    expect(output.read()[0].body).toBe("live");
    output.restore();
  });

  it("lists cached contacts without connecting", async () => {
    const output = captureStdout();
    await listContacts({ json: true });

    expect(output.read()).toEqual([
      {
        name: "Alice A",
        number: "123",
        jid: "123@s.whatsapp.net",
        isBusiness: false,
      },
    ]);
    expect(mocks.client.getOrCreateClient).not.toHaveBeenCalled();
    output.restore();
  });

  it("forces a connection when refresh is requested", async () => {
    const client = {
      getChats: vi.fn(async () => []),
      waitForSync: vi.fn(async () => true),
    };
    mocks.client.getOrCreateClient.mockResolvedValue(client);
    const output = captureStdout();
    await listChats({ json: true, refresh: true });

    expect(mocks.client.getOrCreateClient).toHaveBeenCalledOnce();
    expect(client.waitForSync).toHaveBeenCalledWith({ timeoutMs: 15_000 });
    expect(mocks.store.stats).not.toHaveBeenCalled();
    expect(output.read()).toEqual([]);
    output.restore();
  });
});

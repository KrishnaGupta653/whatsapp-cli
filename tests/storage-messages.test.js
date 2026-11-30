import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { proto } from "@whiskeysockets/baileys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/core/paths.js", () => ({
  ensureDataDir: () => {},
  getDataDir: () => process.env.WA_TEST_STORAGE_DIR,
}));

vi.mock("../src/core/logger.js", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { createMessageStore } from "../src/storage/messages.js";

let dataDir;
let store;

function backupFiles() {
  return fs
    .readdirSync(dataDir)
    .filter(
      (name) =>
        name.startsWith("messages.db.backup.") &&
        !name.endsWith("-wal") &&
        !name.endsWith("-shm"),
    );
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-storage-test-"));
  vi.stubEnv("WA_TEST_STORAGE_DIR", dataDir);
});

afterEach(async () => {
  await store?.close();
  store = null;
  vi.unstubAllEnvs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("SQLite message persistence", () => {
  it("supports an explicit SQLite backend in an isolated data directory", async () => {
    const isolatedDir = path.join(dataDir, "sqlite-profile");
    store = await createMessageStore({
      dataDir: isolatedDir,
      backend: "sqlite",
    });
    await store.save({
      id: "false_123@s.whatsapp.net_isolated",
      chatId: "123@s.whatsapp.net",
      body: "isolated",
      timestamp: 1,
    });
    await store.flush();

    expect(fs.existsSync(path.join(isolatedDir, "messages.db"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "messages.db"))).toBe(false);
    expect(await store.getMessages("123@s.whatsapp.net", 10)).toMatchObject([
      { body: "isolated" },
    ]);
  });

  it("refuses to downgrade a database from a newer schema version", async () => {
    const dbPath = path.join(dataDir, "messages.db");
    const future = new Database(dbPath);
    future.pragma("user_version = 999");
    future.close();

    await expect(createMessageStore()).rejects.toThrow(/newer than supported/);
    const check = new Database(dbPath, { readonly: true });
    expect(check.pragma("user_version", { simple: true })).toBe(999);
    check.close();
  });

  it("backs up an existing database before additive migration and preserves rows", async () => {
    const dbPath = path.join(dataDir, "messages.db");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, body TEXT DEFAULT '',
        from_me INTEGER NOT NULL DEFAULT 0, sender_name TEXT DEFAULT '',
        timestamp INTEGER NOT NULL, type TEXT DEFAULT 'chat',
        has_media INTEGER DEFAULT 0, media_mime TEXT, media_file TEXT,
        ack_status TEXT DEFAULT 'pending', created_at INTEGER
      );
    `);
    legacy.prepare(
      "INSERT INTO messages (id, chat_id, body, timestamp) VALUES (?, ?, ?, ?)",
    ).run("false_123@s.whatsapp.net_old", "123@s.whatsapp.net", "legacy", 10);
    legacy.close();

    store = await createMessageStore();
    expect(await store.getMessages("123@s.whatsapp.net", 10)).toMatchObject([
      { body: "legacy" },
    ]);
    expect(await store.getRawMessage("false_123@s.whatsapp.net_old")).toBeNull();
    await store.close();

    const backups = backupFiles();
    expect(backups).toHaveLength(1);
    const backup = new Database(path.join(dataDir, backups[0]), {
      readonly: true,
    });
    expect(
      backup
        .prepare("SELECT body FROM messages WHERE id=?")
        .get("false_123@s.whatsapp.net_old").body,
    ).toBe("legacy");
    backup.close();

    store = await createMessageStore();
    await store.close();
    store = null;
    expect(backupFiles()).toHaveLength(1);
  });

  it("batches writes and retains encoded raw messages for lookup", async () => {
    store = await createMessageStore();
    const raw = Buffer.from(
      proto.WebMessageInfo.encode({
        key: {
          remoteJid: "123@s.whatsapp.net",
          id: "msg-1",
          fromMe: false,
        },
        messageTimestamp: 100,
        message: { conversation: "hello" },
      }).finish(),
    );
    await store.save({
      id: "false_123@s.whatsapp.net_msg-1",
      chatId: "123@s.whatsapp.net",
      body: "hello",
      timestamp: 100,
      rawMessage: raw,
    });

    expect(await store.getMessages("123@s.whatsapp.net", 10)).toEqual([]);
    await store.flush();
    expect(await store.getMessages("123@s.whatsapp.net", 10)).toMatchObject([
      { id: "false_123@s.whatsapp.net_msg-1", body: "hello" },
    ]);
    const restored = await store.getRawMessage("false_123@s.whatsapp.net_msg-1");
    expect(restored).toEqual(raw);
    expect(proto.WebMessageInfo.decode(restored).message.conversation).toBe(
      "hello",
    );
    await store.close();
  });

  it("persists chat/contact snapshots and resolves cached chat names", async () => {
    store = await createMessageStore();
    store.enqueueChat({
      id: "120363000000000000@g.us",
      subject: "Budget",
      unreadCount: 2,
      conversationTimestamp: 123,
      isMuted: true,
    });
    store.enqueueChat({
      id: "123@s.whatsapp.net",
      name: "No unread",
      conversationTimestamp: 122,
      unreadCount: 0,
    });
    store.enqueueContact({
      id: "123@s.whatsapp.net",
      name: "Alice",
      notify: "Alice A",
    });
    await store.flush();

    expect(await store.findChat("budget")).toMatchObject({
      chat_id: "120363000000000000@g.us",
      name: "Budget",
      unread_count: 2,
    });
    expect(await store.getContacts()).toMatchObject([
      {
        id: "123@s.whatsapp.net",
        name: "Alice",
        notify: "Alice A",
      },
    ]);
    expect(await store.getRecentChats(10, { unread: true })).toMatchObject([
      { chat_id: "120363000000000000@g.us", unread_count: 2 },
    ]);
    await store.close();
  });

  it("returns a bounded older page in chronological order", async () => {
    store = await createMessageStore();
    for (let i = 1; i <= 5; i++) {
      await store.save({
        id: `false_123@s.whatsapp.net_msg-${i}`,
        chatId: "123@s.whatsapp.net",
        body: String(i),
        timestamp: i,
      });
    }
    await store.flush();

    expect(
      await store.getMessagesBefore(
        "123@s.whatsapp.net",
        "false_123@s.whatsapp.net_msg-5",
        2,
      ),
    ).toMatchObject([{ body: "3" }, { body: "4" }]);
  });

  it("drops oldest queued writes when the bounded buffer overflows", async () => {
    store = await createMessageStore();
    for (let i = 0; i < 5001; i++) {
      store.enqueueMessage({
        id: `false_123@s.whatsapp.net_msg-${i}`,
        chatId: "123@s.whatsapp.net",
        body: String(i),
        timestamp: i,
      });
    }

    await store.flush();
    expect(await store.getMessages("123@s.whatsapp.net", 1)).toMatchObject([
      { body: "5000" },
    ]);
    const retained = await store.getMessages("123@s.whatsapp.net", 5000);
    expect(retained).toHaveLength(2000);
    expect(retained[0].body).toBe("3001");
    await store.close();
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("better-sqlite3", () => {
  throw new Error("SQLite disabled for JSON fallback test");
});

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

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-json-storage-test-"));
  vi.stubEnv("WA_TEST_STORAGE_DIR", dataDir);
});

afterEach(async () => {
  await store?.close();
  store = null;
  vi.unstubAllEnvs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("JSON message persistence fallback", () => {
  it("supports an explicit JSON backend in an isolated data directory", async () => {
    const isolatedDir = path.join(dataDir, "json-profile");
    store = await createMessageStore({ dataDir: isolatedDir, backend: "json" });
    await store.save({
      id: "false_123@s.whatsapp.net_isolated",
      chatId: "123@s.whatsapp.net",
      body: "isolated",
      timestamp: 1,
    });
    await store.flush();

    expect(fs.existsSync(path.join(isolatedDir, "messages.json"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "messages.json"))).toBe(false);
    expect(await store.getMessages("123@s.whatsapp.net", 10)).toMatchObject([
      { body: "isolated" },
    ]);
  });

  it("keeps the existing message format and indexes acknowledgement updates", async () => {
    store = await createMessageStore();
    await store.save({
      id: "false_123@s.whatsapp.net_first",
      chatId: "123@s.whatsapp.net",
      body: "first",
      timestamp: 1,
    });
    await store.save({
      id: "false_123@s.whatsapp.net_last",
      chatId: "123@s.whatsapp.net",
      body: "last",
      timestamp: 2,
    });
    await store.updateAck("false_123@s.whatsapp.net_last", "read");
    await store.flush();

    const stored = JSON.parse(
      fs.readFileSync(path.join(dataDir, "messages.json"), "utf8"),
    );
    expect(Array.isArray(stored["123@s.whatsapp.net"])).toBe(true);
    expect(await store.getMessages("123@s.whatsapp.net", 10)).toMatchObject([
      { body: "first", ackStatus: "pending" },
      { body: "last", ackStatus: "read" },
    ]);
    await store.close();
  });

  it("stores chat and contact snapshots for offline queries", async () => {
    store = await createMessageStore();
    store.enqueueChat({
      id: "123@s.whatsapp.net",
      name: "Alice",
      conversationTimestamp: 10,
    });
    store.enqueueContact({ id: "123@s.whatsapp.net", name: "Alice" });
    await store.flush();

    expect(await store.findChat("Alice")).toMatchObject({
      chat_id: "123@s.whatsapp.net",
      name: "Alice",
    });
    expect(await store.getContacts()).toMatchObject([{ id: "123@s.whatsapp.net" }]);
    await store.close();
  });
});

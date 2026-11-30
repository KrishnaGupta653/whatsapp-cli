import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("../src/storage/session.js", () => ({
  SessionStore: {
    load: () => ({
      authenticatedAt: 1700000000000,
      readyAt: 1700000001000,
    }),
  },
}));

vi.mock("../src/storage/messages.js", () => ({
  createMessageStore: vi.fn(async () => ({
    stats: async () => ({ total: 0, chats: 0 }),
    close: async () => {},
  })),
}));

vi.mock("../src/core/client.js", () => ({
  getOrCreateClient: vi.fn(async () => ({
    waitForSync: vi.fn(async () => true),
  })),
  getState: () => "READY",
  getClient: () => null,
}));

import { showStatus } from "../src/commands/status.js";
import { getOrCreateClient } from "../src/core/client.js";

describe("showStatus --json", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("prints one JSON object with required keys", async () => {
    vi.stubEnv("WA_PROFILE", "default");
    const chunks = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((c) => {
      chunks.push(String(c));
      return true;
    });
    await showStatus({ json: true });
    spy.mockRestore();
    const obj = JSON.parse(chunks.join(""));
    expect(obj.state).toBe("READY");
    expect(obj.profile).toBe("default");
    expect(obj.authenticatedAt).toBe(1700000000000);
    expect(typeof obj.uptime).toBe("number");
    expect(obj.uptime).toBeGreaterThanOrEqual(0);
  });

  it("refreshes before reporting while preserving the JSON response shape", async () => {
    const chunks = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((c) => {
      chunks.push(String(c));
      return true;
    });
    await showStatus({ json: true, refresh: true });
    spy.mockRestore();
    const obj = JSON.parse(chunks.join(""));
    expect(getOrCreateClient).toHaveBeenCalledOnce();
    expect(Object.keys(obj).sort()).toEqual([
      "authenticatedAt",
      "profile",
      "state",
      "uptime",
    ]);
  });
});

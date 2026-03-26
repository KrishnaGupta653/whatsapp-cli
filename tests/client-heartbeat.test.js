/**
 * tests/client-heartbeat.test.js — WebSocket heartbeat after READY (Baileys)
 */
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { logger } from "../src/core/logger.js";

const { mockSock, setWsOpen, fireConnection } = vi.hoisted(() => {
  let wsOpen = true;
  const listeners = {};
  const ev = {
    on(name, fn) {
      listeners[name] ||= [];
      listeners[name].push(fn);
    },
  };
  const mockSock = {
    get ws() {
      return { readyState: wsOpen ? 1 : 3 };
    },
    ev,
    end: vi.fn(),
    logout: vi.fn(),
    sendMessage: vi.fn(),
    readMessages: vi.fn(),
    user: { id: "15550001111@s.whatsapp.net", name: "Test" },
  };
  return {
    mockSock,
    setWsOpen: (v) => {
      wsOpen = v;
    },
    fireConnection: (update) => {
      for (const fn of listeners["connection.update"] || []) {
        fn(update);
      }
    },
  };
});

vi.mock("../src/storage/session.js", () => ({
  SessionStore: { save: vi.fn() },
}));

vi.mock("qrcode-terminal", () => ({
  default: { generate: vi.fn() },
}));

vi.mock("pino", () => ({
  default: () => ({
    child: () => ({ trace: () => {}, debug: () => {}, info: () => {} }),
  }),
}));

vi.mock("@whiskeysockets/baileys", () => ({
  default: vi.fn(() => {
    queueMicrotask(() => fireConnection({ connection: "open" }));
    return mockSock;
  }),
  useMultiFileAuthState: vi.fn(async () => ({
    state: {
      creds: {
        noiseKey: {
          public: Buffer.alloc(32),
          private: Buffer.alloc(32),
        },
        pairingEphemeralKeyPair: {
          public: Buffer.alloc(32),
          private: Buffer.alloc(32),
        },
        signedIdentityKey: {
          public: Buffer.alloc(32),
          private: Buffer.alloc(32),
        },
        signedPreKey: {
          keyId: 1,
          keyPair: { public: Buffer.alloc(32), private: Buffer.alloc(32) },
        },
        registrationId: 1,
        advSecretKey: Buffer.alloc(32),
        processedHistoryMessages: [],
        nextPreKeyId: 1,
        firstUnuploadedPreKeyId: 1,
        accountSettings: { unarchiveChats: false },
        registered: true,
        lastAccountSyncTimestamp: 0,
        myAppStateKeyId: "",
        routingInfo: Buffer.alloc(0),
        me: { id: "15550001111@s.whatsapp.net", name: "Test" },
      },
      keys: {},
    },
    saveCreds: vi.fn(),
  })),
  Browsers: { macOS: () => ["Mac OS", "Chrome", "10"] },
  DisconnectReason: {
    loggedOut: 401,
    badSession: 500,
    connectionClosed: 428,
  },
  downloadMediaMessage: vi.fn(),
  isJidGroup: (j) => String(j).endsWith("@g.us"),
  jidDecode: (j) => ({ user: String(j).split("@")[0] }),
}));

import { getOrCreateClient, destroyClient } from "../src/core/client.js";
import { bus, EV } from "../src/core/events.js";

async function flushConnection() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("client heartbeat (Baileys)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    setWsOpen(true);
  });

  afterEach(async () => {
    await destroyClient();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("runs WebSocket check on interval after READY", async () => {
    const verboseSpy = vi.spyOn(logger, "verbose").mockImplementation(() => {});

    const p = getOrCreateClient({ heartbeat: true });
    await flushConnection();
    await p;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(verboseSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^Heartbeat OK: WebSocket open$/),
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      verboseSpy.mock.calls.filter((c) => /Heartbeat OK/.test(c[0])).length,
    ).toBeGreaterThanOrEqual(2);

    verboseSpy.mockRestore();
  });

  test("with heartbeat disabled, does not warn about WebSocket", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

    const p = getOrCreateClient({ heartbeat: false });
    await flushConnection();
    await p;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringMatching(/Heartbeat failed/),
    );

    warnSpy.mockRestore();
  });

  test("emits CLIENT_DISCONNECTED with heartbeat_failed when socket not open", async () => {
    const reasons = [];
    const onDisc = (r) => reasons.push(r);
    bus.on(EV.CLIENT_DISCONNECTED, onDisc);

    const p = getOrCreateClient();
    await flushConnection();
    await p;

    setWsOpen(false);
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await vi.advanceTimersByTimeAsync(60_000);

    expect(reasons).toEqual(["heartbeat_failed"]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/Heartbeat failed: WebSocket not open/),
    );

    bus.off(EV.CLIENT_DISCONNECTED, onDisc);
    warnSpy.mockRestore();
  });

  test("clears heartbeat timer when client is destroyed", async () => {
    const verboseSpy = vi.spyOn(logger, "verbose").mockImplementation(() => {});

    const p = getOrCreateClient();
    await flushConnection();
    await p;

    await vi.advanceTimersByTimeAsync(60_000);
    const n1 = verboseSpy.mock.calls.filter((c) =>
      /Heartbeat OK/.test(c[0]),
    ).length;
    expect(n1).toBeGreaterThanOrEqual(1);

    await destroyClient();

    await vi.advanceTimersByTimeAsync(60_000);
    const n2 = verboseSpy.mock.calls.filter((c) =>
      /Heartbeat OK/.test(c[0]),
    ).length;
    expect(n2).toBe(n1);

    verboseSpy.mockRestore();
  });
});

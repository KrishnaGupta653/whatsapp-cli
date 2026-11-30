/**
 * tests/client-heartbeat.test.js — WebSocket heartbeat after READY (Baileys)
 */
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "../src/core/logger.js";

const {
  mockMakeWASocket,
  setWsOpen,
  setAutoOpen,
  fireConnection,
  fireMessages,
  getSockets,
  resetSockets,
} = vi.hoisted(() => {
  let wsOpen = true;
  let autoOpen = true;
  const sockets = [];

  function makeEmitter() {
    const listeners = new Map();
    return {
      on(name, fn) {
        const eventListeners = listeners.get(name) || [];
        eventListeners.push(fn);
        listeners.set(name, eventListeners);
      },
      off(name, fn) {
        const eventListeners = listeners.get(name) || [];
        listeners.set(name, eventListeners.filter((listener) => listener !== fn));
      },
      removeListener(name, fn) {
        this.off(name, fn);
      },
      listenerCount(name) {
        return (listeners.get(name) || []).length;
      },
      emit(name, ...args) {
        return Promise.all(
          [...(listeners.get(name) || [])].map((fn) => fn(...args)),
        );
      },
    };
  }

  const mockSock = {
    get ws() {
      return { readyState: wsOpen ? 1 : 3 };
    },
    end: vi.fn(),
    logout: vi.fn(),
    sendMessage: vi.fn(),
    readMessages: vi.fn(),
    user: { id: "15550001111@s.whatsapp.net", name: "Test" },
  };
  const mockMakeWASocket = vi.fn(() => {
    const socket = {
      ...mockSock,
      ev: makeEmitter(),
      end: vi.fn(),
      logout: vi.fn(),
      sendMessage: vi.fn(),
      readMessages: vi.fn(),
    };
    Object.defineProperty(socket, "ws", {
      get: () => ({ readyState: wsOpen ? 1 : 3 }),
    });
    sockets.push(socket);
    if (autoOpen) {
      queueMicrotask(() =>
        socket.ev.emit("connection.update", { connection: "open" }),
      );
    }
    return socket;
  });
  return {
    mockMakeWASocket,
    setWsOpen: (v) => {
      wsOpen = v;
    },
    setAutoOpen: (v) => {
      autoOpen = v;
    },
    fireConnection: (update, index = sockets.length - 1) => {
      return sockets[index]?.ev.emit("connection.update", update);
    },
    fireMessages: (payload, index = sockets.length - 1) => {
      return sockets[index]?.ev.emit("messages.upsert", payload);
    },
    getSockets: () => sockets,
    resetSockets: () => {
      sockets.length = 0;
      wsOpen = true;
      autoOpen = true;
      mockMakeWASocket.mockClear();
    },
  };
});

vi.mock("../src/core/logger.js", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    verbose: vi.fn(),
    warn: vi.fn(),
  },
  isDebug: () => false,
  isVerbose: () => false,
}));

const testPaths = vi.hoisted(() => ({
  authDir: "",
  dataDir: "",
  lockPath: "",
  logPath: "",
  ensureAuthDir: () => {},
  ensureDataDir: () => {},
}));

vi.mock("../src/core/paths.js", () => ({
  ensureAuthDir: () => testPaths.ensureAuthDir(),
  ensureDataDir: () => testPaths.ensureDataDir(),
  getAuthDir: () => testPaths.authDir,
  getDataDir: () => testPaths.dataDir,
  getClientLockPath: () => testPaths.lockPath,
  getLogFilePath: () => testPaths.logPath,
  ensureLogDir: () => {},
}));

vi.mock("../src/storage/session.js", () => ({
  SessionStore: { save: vi.fn(), flush: vi.fn(async () => {}) },
}));

vi.mock("../src/storage/messages.js", () => ({
  createMessageStore: vi.fn(async () => ({
    getRecentChats: async () => [],
    getContacts: async () => [],
    getMessages: async () => [],
    getMessagesBefore: async () => [],
    getRawMessage: async () => null,
    enqueueMessage: vi.fn(),
    enqueueChat: vi.fn(),
    enqueueContact: vi.fn(),
    enqueueDeleteChat: vi.fn(),
    enqueueDeleteMessage: vi.fn(),
    close: async () => {},
  })),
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
  default: mockMakeWASocket,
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
    connectionReplaced: 440,
    forbidden: 403,
    multideviceMismatch: 411,
    restartRequired: 515,
    connectionLost: 408,
    connectionClosed: 428,
    unavailableService: 503,
  },
  WAMessageStubType: { REVOKE: 1 },
  WAMessageStatus: { PENDING: 0 },
  proto: {
    WebMessageInfo: {
      encode: (message) => ({
        finish: () => Buffer.from(JSON.stringify(message)),
      }),
      decode: (raw) => JSON.parse(Buffer.from(raw).toString()),
    },
  },
  extractMessageContent: (message) => message,
  getContentType: (message) => Object.keys(message || {})[0],
  downloadMediaMessage: vi.fn(),
  isJidGroup: (j) => String(j).endsWith("@g.us"),
  jidDecode: (j) => ({ user: String(j).split("@")[0] }),
  getChatId: (key) => key.remoteJid,
  jidNormalizedUser: (jid) => jid,
}));

import { useMultiFileAuthState } from "@whiskeysockets/baileys";
import {
  getOrCreateClient,
  destroyClient,
  getState,
  waitForSync,
  resolveContact,
} from "../src/core/client.js";
import {
  bus,
  EV,
  registerShutdownHandler,
} from "../src/core/events.js";

async function flushConnection() {
  // Allow multiple microtask rounds for async connection handler + history sync
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("client heartbeat (Baileys)", () => {
  let tempDir;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-client-test-"));
    testPaths.authDir = path.join(tempDir, "auth");
    testPaths.dataDir = path.join(tempDir, "data");
    testPaths.lockPath = path.join(testPaths.dataDir, "client.lock");
    testPaths.logPath = path.join(tempDir, "test.log");
    testPaths.ensureAuthDir = () =>
      fs.mkdirSync(testPaths.authDir, { recursive: true });
    testPaths.ensureDataDir = () =>
      fs.mkdirSync(testPaths.dataDir, { recursive: true });
    resetSockets();
  });

  afterEach(async () => {
    await destroyClient();
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("preserves incomplete pairing credentials when starting the socket", async () => {
    const pairingAuth = {
      state: {
        creds: {
          registered: false,
          me: { id: "15550001111@s.whatsapp.net", name: "Test" },
        },
        keys: {},
      },
      saveCreds: vi.fn(),
    };
    vi.mocked(useMultiFileAuthState).mockResolvedValueOnce(pairingAuth);
    mockMakeWASocket.mockClear();

    const p = getOrCreateClient({ heartbeat: false });
    await flushConnection();
    await p;

    expect(mockMakeWASocket).toHaveBeenCalledWith(
      expect.objectContaining({ auth: pairingAuth.state }),
    );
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
    const verboseSpy = vi.spyOn(logger, "verbose").mockImplementation(() => {});

    // Need 2 consecutive missed beats to trigger heartbeat failure
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(reasons).toEqual(["heartbeat_failed"]);
    expect(verboseSpy).toHaveBeenCalledWith(
      expect.stringMatching(/Heartbeat failed: WebSocket not open/),
    );

    bus.off(EV.CLIENT_DISCONNECTED, onDisc);
    verboseSpy.mockRestore();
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

  test.each([
    [401, /logged out.*wa logout/i],
    [500, /bad session.*wa logout/i],
    [440, /connection replaced/i],
    [403, /forbidden/i],
    [411, /multi-device mismatch/i],
  ])("fails immediately without reconnecting after terminal code %i", async (code, message) => {
    setAutoOpen(false);
    const readyListeners = bus.listenerCount(EV.CLIENT_READY);
    const authFailureListeners = bus.listenerCount(EV.CLIENT_AUTH_FAILURE);
    fs.mkdirSync(testPaths.authDir, { recursive: true });
    const sentinel = path.join(testPaths.authDir, "preserve-me");
    fs.writeFileSync(sentinel, "auth remains untouched");
    const connect = getOrCreateClient({ heartbeat: false });
    await flushConnection();

    await fireConnection({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: code } } },
    });

    await expect(connect).rejects.toThrow(message);
    expect(mockMakeWASocket).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(sentinel)).toBe(true);
    expect(getState()).toBe("DISCONNECTED");
    expect(getSockets()[0].ev.listenerCount("connection.update")).toBe(0);
    expect(bus.listenerCount(EV.CLIENT_READY)).toBe(readyListeners);
    expect(bus.listenerCount(EV.CLIENT_AUTH_FAILURE)).toBe(authFailureListeners);
  });

  test("cleans up socket listeners and lock after a connection timeout", async () => {
    setAutoOpen(false);
    const readyListeners = bus.listenerCount(EV.CLIENT_READY);
    const exitListeners = process.listenerCount("exit");
    const connect = getOrCreateClient({ heartbeat: false });
    await flushConnection();

    const rejection = expect(connect).rejects.toThrow(/connection timeout/i);
    await vi.advanceTimersByTimeAsync(120_000);
    await rejection;

    expect(getSockets()[0].ev.listenerCount("connection.update")).toBe(0);
    expect(bus.listenerCount(EV.CLIENT_READY)).toBe(readyListeners);
    expect(fs.existsSync(testPaths.lockPath)).toBe(false);
    expect(process.listenerCount("exit")).toBe(exitListeners);
  });

  test("restarts immediately on 515 without accumulating listeners", async () => {
    const readyListeners = bus.listenerCount(EV.CLIENT_READY);
    const failureListeners = bus.listenerCount(EV.CLIENT_INIT_ERROR);
    await getOrCreateClient({ heartbeat: false });
    for (let attempt = 0; attempt < 5; attempt++) {
      const oldSocket = getSockets()[attempt];
      await fireConnection({
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 515 } } },
      });
      await vi.advanceTimersByTimeAsync(0);
      await flushConnection();

      expect(mockMakeWASocket).toHaveBeenCalledTimes(attempt + 2);
      expect(oldSocket.ev.listenerCount("connection.update")).toBe(0);
      expect(oldSocket.ev.listenerCount("messaging-history.set")).toBe(0);
      expect(oldSocket.ev.listenerCount("chats.upsert")).toBe(0);
      expect(oldSocket.ev.listenerCount("messages.upsert")).toBe(0);
      expect(oldSocket.ev.listenerCount("messages.update")).toBe(0);
    }

    await destroyClient();
    expect(bus.listenerCount(EV.CLIENT_READY)).toBe(readyListeners);
    expect(bus.listenerCount(EV.CLIENT_INIT_ERROR)).toBe(failureListeners);
  });

  test("uses exponential backoff for transient disconnects", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    await getOrCreateClient({ heartbeat: false });

    await fireConnection({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 408 } } },
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(mockMakeWASocket).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await flushConnection();
    expect(mockMakeWASocket).toHaveBeenCalledTimes(2);

    await fireConnection({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 408 } } },
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(mockMakeWASocket).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    await flushConnection();
    expect(mockMakeWASocket).toHaveBeenCalledTimes(3);
  });

  test("does not automatically reconnect after 440", async () => {
    await getOrCreateClient({ heartbeat: false });

    await fireConnection({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 440 } } },
    });
    await vi.advanceTimersByTimeAsync(120_000);

    expect(mockMakeWASocket).toHaveBeenCalledTimes(1);
    expect(getState()).toBe("DISCONNECTED");
  });

  test("returns READY before pending notifications and resolves waitForSync separately", async () => {
    const client = await getOrCreateClient({ heartbeat: false });
    const sync = waitForSync({ timeoutMs: 5000 });
    let resolved = false;
    sync.then(() => {
      resolved = true;
    });
    await flushConnection();
    expect(resolved).toBe(false);
    expect(client).toBeDefined();

    await fireConnection({ receivedPendingNotifications: true });
    await expect(sync).resolves.toBe(true);
  });

  test("does not print history appends or broadcast status as incoming notifications", async () => {
    const client = await getOrCreateClient({ heartbeat: false });
    const incoming = vi.fn();
    bus.on(EV.MSG_INCOMING, incoming);
    await getSockets()[0].ev.emit("contacts.upsert", [
      { id: "1234567890@s.whatsapp.net", notify: "Alice" },
    ]);
    await getSockets()[0].ev.emit("lid-mapping.update", {
      lid: "person@lid",
      pn: "1234567890@s.whatsapp.net",
    });

    await fireMessages({
      type: "append",
      messages: [
        {
          key: { remoteJid: "history@s.whatsapp.net", id: "history-1" },
          messageTimestamp: 10,
          message: { conversation: "old message" },
        },
      ],
    });
    await fireMessages({
      type: "notify",
      messages: [
        {
          key: { remoteJid: "status@broadcast", id: "status-1" },
          messageTimestamp: 11,
          message: { conversation: "status update" },
        },
        {
          key: { remoteJid: "person@lid", id: "new-1" },
          messageTimestamp: 12,
          message: { conversation: "new message" },
        },
      ],
    });

    expect(incoming).toHaveBeenCalledTimes(1);
    expect(incoming.mock.calls[0][0].body).toBe("new message");
    expect(incoming.mock.calls[0][0].senderName).toBe("Alice");
    const chats = await client.getChats();
    expect(chats[0]).toMatchObject({
      id: { _serialized: "person@lid" },
      name: "Alice",
    });
    expect(client.resolveChatAddress("1234567890@s.whatsapp.net")).toBe(
      "person@lid",
    );
    await expect(resolveContact(client, "Alice")).resolves.toBe("person@lid");
    const message = await client.getMessageById("false_person@lid_new-1");
    await expect(message.getChat()).resolves.toMatchObject({
      id: { _serialized: "person@lid" },
    });
    expect(chats.map((chat) => chat.id._serialized)).toContain(
      "history@s.whatsapp.net",
    );

    bus.off(EV.MSG_INCOMING, incoming);
  });

  test("times out waitForSync without delaying client readiness", async () => {
    await expect(getOrCreateClient({ heartbeat: false })).resolves.toBeDefined();
    const sync = waitForSync({ timeoutMs: 25 });

    await vi.advanceTimersByTimeAsync(25);

    await expect(sync).resolves.toBe(false);
  });

  test("rejects fast when a live profile lock already exists", async () => {
    testPaths.ensureDataDir();
    fs.writeFileSync(
      testPaths.lockPath,
      JSON.stringify({
        pid: process.pid,
        startedAt: Date.now(),
        token: "active-owner",
      }),
    );

    await expect(getOrCreateClient({ heartbeat: false })).rejects.toThrow(
      /profile.*already in use/i,
    );
    expect(mockMakeWASocket).not.toHaveBeenCalled();
  });

  test("recovers a stale profile lock and releases its own lock on destroy", async () => {
    testPaths.ensureDataDir();
    fs.writeFileSync(
      testPaths.lockPath,
      JSON.stringify({
        pid: 2_147_483_647,
        startedAt: 1,
        token: "stale-owner",
      }),
    );

    await getOrCreateClient({ heartbeat: false });
    const activeLock = JSON.parse(fs.readFileSync(testPaths.lockPath, "utf8"));
    expect(activeLock.pid).toBe(process.pid);
    expect(activeLock.token).not.toBe("stale-owner");

    await destroyClient();
    expect(fs.existsSync(testPaths.lockPath)).toBe(false);
  });

  test("registers one process signal handler for multiple session disposers", () => {
    const sigintListeners = process.listenerCount("SIGINT");
    const sigtermListeners = process.listenerCount("SIGTERM");
    const disposeFirst = registerShutdownHandler(() => {});
    const disposeSecond = registerShutdownHandler(() => {});

    expect(process.listenerCount("SIGINT")).toBe(sigintListeners + 1);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermListeners + 1);

    disposeFirst();
    expect(process.listenerCount("SIGTERM")).toBe(sigtermListeners + 1);
    disposeSecond();
    expect(process.listenerCount("SIGINT")).toBe(sigintListeners);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermListeners);
  });
});

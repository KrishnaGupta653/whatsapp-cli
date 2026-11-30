/**
 * tests/repl-scheduler-close.test.js — REPL exit stops scheduler (#42)
 */
import { describe, test, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "events";

const replMocks = vi.hoisted(() => ({
  rlInstance: null,
  stopScheduler: vi.fn(),
  startScheduler: vi.fn(),
  registerShutdownHandler: vi.fn(() => () => {}),
  startLiveChat: vi.fn(),
}));

vi.mock("../src/automation/scheduler.js", () => ({
  startScheduler: replMocks.startScheduler,
  stopScheduler: replMocks.stopScheduler,
  scheduleMessage: vi.fn(),
  listScheduled: vi.fn(() => []),
  cancelScheduled: vi.fn(),
}));

vi.mock("../src/core/client.js", () => ({
  getOrCreateClient: vi.fn().mockResolvedValue({}),
  resolveContact: vi.fn(),
  destroyClient: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/core/events.js", () => {
  const bus = new EventEmitter();
  return {
    bus,
    EV: { MSG_INCOMING: "MSG_INCOMING" },
    registerShutdownHandler: replMocks.registerShutdownHandler,
  };
});

vi.mock("../src/core/terminal.js", () => ({
  getTerminalWarning: () => "",
  clearScreen: vi.fn(),
  termWidth: () => 80,
}));

vi.mock("../src/commands/messaging.js", () => ({
  listChats: vi.fn(),
  sendMessage: vi.fn(),
  readMessages: vi.fn(),
  sendMedia: vi.fn(),
  deleteMessageCommand: vi.fn(),
}));

vi.mock("../src/commands/contacts.js", () => ({
  listContacts: vi.fn(),
  normalizeContactsLimit: (n) => parseInt(String(n), 10) || 30,
}));

vi.mock("../src/ui/livechat.js", () => ({
  startLiveChat: replMocks.startLiveChat,
}));

vi.mock("../src/commands/watch.js", () => ({
  watchMessages: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/bot/engine.js", () => ({
  startBot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/commands/status.js", () => ({
  showStatus: vi.fn(),
  logout: vi.fn(),
}));

vi.mock("../src/media/renderer.js", () => ({
  getTypeMeta: () => ({ icon: "", label: "" }),
}));

vi.mock("readline", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    default: {
      ...actual.default,
      createInterface: vi.fn(() => {
        const rl = new EventEmitter();
        rl.prompt = vi.fn();
        rl.pause = vi.fn();
        rl.resume = vi.fn();
        rl.close = vi.fn(() => {
          rl.emit("close");
        });
        replMocks.rlInstance = rl;
        return rl;
      }),
    },
  };
});

import { startREPL } from "../src/ui/repl.js";

describe("REPL close and scheduler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    replMocks.rlInstance = null;
    replMocks.startLiveChat.mockReset().mockResolvedValue(undefined);
  });

  test("stopScheduler is called when readline closes", async () => {
    await startREPL({ banner: false });
    expect(replMocks.rlInstance).toBeDefined();
    replMocks.rlInstance.close();
    expect(replMocks.stopScheduler).toHaveBeenCalledTimes(1);
  });

  test("restores the REPL prompt after a chat fails to open", async () => {
    replMocks.startLiveChat.mockRejectedValueOnce(
      new Error('Cannot resolve contact: No match for "budget"'),
    );
    await startREPL({ banner: false });
    const rl = replMocks.rlInstance;
    const promptCount = rl.prompt.mock.calls.length;

    rl.emit("line", "chat budget");
    await vi.waitFor(() => expect(rl.resume).toHaveBeenCalledOnce());

    expect(rl.pause).toHaveBeenCalledOnce();
    expect(rl.prompt.mock.calls.length).toBeGreaterThan(promptCount);
  });
});

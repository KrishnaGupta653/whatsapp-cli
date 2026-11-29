/**
 * tests/status-logout.test.js — logout auth cleanup (fs.rm, SessionStore)
 */

import fs from "fs";
import { vi, describe, test, expect, beforeEach, afterEach } from "vitest";
import { getAuthDir } from "../src/core/paths.js";

const EXPECTED_AUTH_DIR = getAuthDir();

const destroyClient = vi.fn().mockResolvedValue(undefined);
const getClient = vi.fn();
const getOrCreateClient = vi.fn();
const getState = vi.fn();

vi.mock("../src/core/client.js", () => ({
  getOrCreateClient,
  getState,
  getClient,
  destroyClient,
}));

const SessionStoreClear = vi.fn();
vi.mock("../src/storage/session.js", () => ({
  SessionStore: {
    load: vi.fn(() => ({})),
    save: vi.fn(),
    clear: SessionStoreClear,
  },
}));

describe("logout()", () => {
  let rmSpy;
  let existsSpy;

  beforeEach(async () => {
    vi.resetModules();
    destroyClient.mockReset();
    destroyClient.mockResolvedValue(undefined);
    getClient.mockReset();
    getState.mockReset();
    getState.mockReturnValue("READY");
    getOrCreateClient.mockReset();
    getOrCreateClient.mockResolvedValue({ logout: vi.fn().mockResolvedValue(undefined) });
    SessionStoreClear.mockClear();
    rmSpy = vi
      .spyOn(fs, "rm")
      .mockImplementation((_p, _opts, cb) => cb(null));
    existsSpy = vi.spyOn(fs, "existsSync");
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSpy.mockRestore();
    existsSpy.mockRestore();
  });

  test("calls fs.rm with profile auth path when directory exists", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    const clientLogout = vi.fn().mockResolvedValue(undefined);
    getClient.mockReturnValue({ logout: clientLogout });

    const { logout } = await import("../src/commands/status.js");
    await logout({ force: true });

    expect(clientLogout).toHaveBeenCalled();
    expect(getOrCreateClient).not.toHaveBeenCalled();
    expect(destroyClient).toHaveBeenCalled();
    expect(rmSpy).toHaveBeenCalledWith(
      EXPECTED_AUTH_DIR,
      { recursive: true, force: true },
      expect.any(Function),
    );
    expect(SessionStoreClear).toHaveBeenCalled();
  });

  test("order: client.logout then destroyClient then auth removal", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    const order = [];
    const clientLogout = vi.fn().mockImplementation(async () => {
      order.push("logout");
    });
    getClient.mockReturnValue({ logout: clientLogout });
    destroyClient.mockImplementation(async () => {
      order.push("destroy");
    });
    rmSpy.mockImplementation((_p, _opts, cb) => {
      order.push("rm");
      cb(null);
    });

    const { logout } = await import("../src/commands/status.js");
    await logout({ force: true });

    expect(order).toEqual(["logout", "destroy", "rm"]);
    expect(SessionStoreClear).toHaveBeenCalled();
  });

  test("does not call fs.rm when auth path missing", async () => {
    existsSpy.mockReturnValue(false);
    getClient.mockReturnValue(null);

    const { logout } = await import("../src/commands/status.js");
    await logout({ force: true });

    expect(rmSpy).not.toHaveBeenCalled();
    expect(SessionStoreClear).toHaveBeenCalled();
  });

  test("connects in a fresh process before logging out", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    const clientLogout = vi.fn().mockResolvedValue(undefined);
    getClient.mockReturnValue(null);
    getOrCreateClient.mockResolvedValue({ logout: clientLogout });

    const { logout } = await import("../src/commands/status.js");
    await logout({ force: true });

    expect(getOrCreateClient).toHaveBeenCalledOnce();
    expect(clientLogout).toHaveBeenCalledOnce();
    expect(destroyClient).toHaveBeenCalledOnce();
  });

  test("warns and clears local auth after a confirmed logout when connecting fails", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    getClient.mockReturnValue(null);
    getOrCreateClient.mockRejectedValue(new Error("network unavailable"));
    const { logger } = await import("../src/core/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    const { logout } = await import("../src/commands/status.js");
    await logout({ force: true });

    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/linked device may still appear on your phone/i),
    );
    expect(rmSpy).toHaveBeenCalled();
    expect(SessionStoreClear).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("times out a hung socket logout and still clears local auth", async () => {
    vi.useFakeTimers();
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    getClient.mockReturnValue({ logout: () => new Promise(() => {}) });
    const { logger } = await import("../src/core/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    const { logout } = await import("../src/commands/status.js");
    const pending = logout({ force: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;

    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/timed out waiting for whatsapp logout/i),
    );
    expect(rmSpy).toHaveBeenCalled();
    expect(SessionStoreClear).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("continues when fs.rm fails (warn, no throw)", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    getClient.mockReturnValue({ logout: vi.fn().mockResolvedValue(undefined) });
    rmSpy.mockImplementation((_p, _opts, cb) => cb(new Error("disk busy")));

    const { logout } = await import("../src/commands/status.js");
    await expect(logout({ force: true })).resolves.toBeUndefined();
    expect(SessionStoreClear).toHaveBeenCalled();
  });
});

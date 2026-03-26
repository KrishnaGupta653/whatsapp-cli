/**
 * tests/status-logout.test.js — logout auth cleanup (fs.rm, SessionStore)
 */

import fs from "fs";
import { vi, describe, test, expect, beforeEach, afterEach } from "vitest";
import { getAuthDir } from "../src/core/paths.js";

const EXPECTED_AUTH_DIR = getAuthDir();

const destroyClient = vi.fn().mockResolvedValue(undefined);
const getClient = vi.fn();

vi.mock("../src/core/client.js", () => ({
  getOrCreateClient: vi.fn(),
  getState: vi.fn(),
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
    SessionStoreClear.mockClear();
    rmSpy = vi
      .spyOn(fs, "rm")
      .mockImplementation((_p, _opts, cb) => cb(null));
    existsSpy = vi.spyOn(fs, "existsSync");
  });

  afterEach(() => {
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

  test("continues when fs.rm fails (warn, no throw)", async () => {
    existsSpy.mockImplementation((p) => p === EXPECTED_AUTH_DIR);
    getClient.mockReturnValue({ logout: vi.fn().mockResolvedValue(undefined) });
    rmSpy.mockImplementation((_p, _opts, cb) => cb(new Error("disk busy")));

    const { logout } = await import("../src/commands/status.js");
    await expect(logout({ force: true })).resolves.toBeUndefined();
    expect(SessionStoreClear).toHaveBeenCalled();
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/core/paths.js", () => ({
  ensureDataDir: () =>
    fs.mkdirSync(process.env.WA_TEST_STORAGE_DIR, { recursive: true }),
  getSessionMetaPath: () =>
    path.join(process.env.WA_TEST_STORAGE_DIR, "session-meta.json"),
}));

vi.mock("../src/core/logger.js", () => ({
  logger: { debug: vi.fn(), error: vi.fn() },
}));

import { SessionStore } from "../src/storage/session.js";

let dataDir;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-session-test-"));
  vi.stubEnv("WA_TEST_STORAGE_DIR", dataDir);
});

afterEach(async () => {
  await SessionStore.flush();
  vi.unstubAllEnvs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("SessionStore", () => {
  it("coalesces updates into one atomic metadata write", async () => {
    const rename = vi.spyOn(fs.promises, "rename");
    SessionStore.save({ state: "CONNECTING" });
    SessionStore.save({ authenticatedAt: 123 });
    SessionStore.save({ readyAt: 456, state: "READY" });
    await SessionStore.flush();

    expect(rename).toHaveBeenCalledTimes(1);
    expect(SessionStore.load()).toMatchObject({
      state: "READY",
      authenticatedAt: 123,
      readyAt: 456,
    });
    expect(
      JSON.parse(
        fs.readFileSync(path.join(dataDir, "session-meta.json"), "utf8"),
      ),
    ).toMatchObject({ state: "READY", readyAt: 456 });
    rename.mockRestore();
  });

  it("clears pending metadata without allowing a delayed write to recreate it", async () => {
    SessionStore.save({ state: "READY" });
    await SessionStore.clear();

    expect(fs.existsSync(path.join(dataDir, "session-meta.json"))).toBe(false);
    expect(SessionStore.load()).toEqual({});
  });
});

/**
 * Bot dry-run: client proxy logs instead of sending
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createDryRunClientProxy,
  setBotDryRun,
  isBotDryRun,
  safeSend,
} from '../src/core/client.js';
import { logger } from '../src/core/logger.js';

describe('bot dry-run', () => {
  beforeEach(() => {
    setBotDryRun(false);
  });
  afterEach(() => {
    setBotDryRun(false);
  });

  it('createDryRunClientProxy sendMessage logs and skips real client', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const real = {
      sendMessage: vi.fn().mockResolvedValue({ id: 'x' }),
      getChats: vi.fn(),
    };
    const proxy = createDryRunClientProxy(real);
    await proxy.sendMessage('1@c.us', 'hello world');
    expect(real.sendMessage).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/\[DRY RUN\] Would send to 1@c\.us:/),
    );
    info.mockRestore();
  });

  it('setBotDryRun toggles isBotDryRun', () => {
    expect(isBotDryRun()).toBe(false);
    setBotDryRun(true);
    expect(isBotDryRun()).toBe(true);
  });

  it('safeSend logs when dry-run without calling client', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    setBotDryRun(true);
    await safeSend('9@c.us', 'ping', { noDelay: true });
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/\[DRY RUN\] Would send to 9@c\.us:/),
    );
    info.mockRestore();
  });
});

import { afterEach, describe, expect, test } from 'vitest';
import { isDebug, isVerbose, setDebug, setVerbose } from '../src/core/logger.js';

describe('logger flag parsing', () => {
  afterEach(() => {
    setDebug(false);
    setVerbose(false);
  });

  test.each(['', '0', 'false', 'no', 'off'])('treats %j as disabled', (value) => {
    setDebug(value);
    setVerbose(value);

    expect(isDebug()).toBe(false);
    expect(isVerbose()).toBe(false);
  });

  test('accepts enabled flags', () => {
    setDebug('1');
    setVerbose(true);

    expect(isDebug()).toBe(true);
    expect(isVerbose()).toBe(true);
  });
});

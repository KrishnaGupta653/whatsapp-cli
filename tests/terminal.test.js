/**
 * tests/terminal.test.js
 */
import { truncate, pad } from '../src/core/terminal.js';

describe('Terminal utilities', () => {
  test('truncate short string unchanged', () => {
    expect(truncate('hello', 10)).toBe('hello');
  });

  test('truncate long string with ellipsis', () => {
    const result = truncate('hello world', 8);
    expect(result.length).toBe(8);
    expect(result.endsWith('…')).toBe(true);
  });

  test('pad pads to exact width', () => {
    expect(pad('hi', 6)).toBe('hi    ');
  });

  test('pad truncates if too long', () => {
    const result = pad('hello world this is long', 10);
    expect(result.length).toBe(10);
  });
});

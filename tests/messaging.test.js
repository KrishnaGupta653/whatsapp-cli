/**
 * tests/messaging.test.js — Mock-based message send tests
 */

describe('Input Sanitizer', () => {
  // Inline the sanitizer logic to test independently
  function sanitize(input) {
    if (typeof input !== 'string') return '';
    return input.slice(0, 4096).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }

  test('passes normal text unchanged', () => {
    expect(sanitize('Hello, World!')).toBe('Hello, World!');
  });

  test('strips null bytes and control chars', () => {
    expect(sanitize('Hello\x00World')).toBe('HelloWorld');
    expect(sanitize('Test\x01\x02\x1F')).toBe('Test');
  });

  test('preserves newlines and tabs', () => {
    expect(sanitize('line1\nline2\ttab')).toBe('line1\nline2\ttab');
  });

  test('truncates at 4096 chars', () => {
    const long = 'a'.repeat(5000);
    expect(sanitize(long).length).toBe(4096);
  });

  test('returns empty string for non-string', () => {
    expect(sanitize(null)).toBe('');
    expect(sanitize(42)).toBe('');
  });
});

describe('Rule Matcher', () => {
  function matchesRule(msg, rule) {
    if (rule.keyword && !msg.body.toLowerCase().includes(rule.keyword.toLowerCase())) return false;
    if (rule.from    && !msg.from.includes(rule.from)) return false;
    if (rule.groupsOnly && !msg.isGroup) return false;
    if (rule.dmsOnly    && msg.isGroup)  return false;
    if (rule.regex) {
      try { if (!new RegExp(rule.regex, 'i').test(msg.body)) return false; }
      catch (_) { return false; }
    }
    return true;
  }

  const msg = { body: 'Hello urgent world', from: '123@c.us', isGroup: false };

  test('keyword match', () => {
    expect(matchesRule(msg, { keyword: 'urgent' })).toBe(true);
    expect(matchesRule(msg, { keyword: 'missing' })).toBe(false);
  });

  test('regex match', () => {
    expect(matchesRule(msg, { regex: '^hello' })).toBe(true);
    expect(matchesRule(msg, { regex: '^world' })).toBe(false);
  });

  test('dmsOnly blocks group messages', () => {
    const grpMsg = { ...msg, isGroup: true };
    expect(matchesRule(grpMsg, { dmsOnly: true })).toBe(false);
    expect(matchesRule(msg,    { dmsOnly: true })).toBe(true);
  });

  test('groupsOnly blocks DMs', () => {
    expect(matchesRule(msg, { groupsOnly: true })).toBe(false);
    const grpMsg = { ...msg, isGroup: true };
    expect(matchesRule(grpMsg, { groupsOnly: true })).toBe(true);
  });
});

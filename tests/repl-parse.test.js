/**
 * tests/repl-parse.test.js — REPL _parseInput quoted strings & escapes
 */

import { _parseInput } from '../src/ui/repl.js';

describe('_parseInput', () => {
  test('double-quoted string with escaped inner double quotes', () => {
    expect(_parseInput('send John "He said \\"hello\\""')).toEqual([
      'send',
      'John',
      'He said "hello"',
    ]);
  });

  test('single-quoted string with escaped apostrophe', () => {
    expect(_parseInput("send John 'It\\'s fine'")).toEqual([
      'send',
      'John',
      "It's fine",
    ]);
  });

  test('unquoted tokens unchanged', () => {
    expect(_parseInput('send John hello world')).toEqual([
      'send',
      'John',
      'hello',
      'world',
    ]);
  });
});

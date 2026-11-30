/**
 * src/core/logger.js
 * Enhanced logger — levels, file rotation, sensitive-data redaction, structured output
 */

import chalk from 'chalk';
import fs from 'fs';
import { getLogFilePath, ensureLogDir } from './paths.js';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

let _logStream = null;
let _logFileBound = null;

function _rotateIfNeeded(logFile) {
  try {
    const stat = fs.statSync(logFile);
    if (stat.size > MAX_LOG_BYTES) {
      fs.renameSync(logFile, logFile.replace(/\.log$/, `.${Date.now()}.bak.log`));
    }
  } catch (_) {}
}

function _getLogStream() {
  const logFile = getLogFilePath();
  if (_logStream && _logFileBound === logFile) return _logStream;

  if (_logStream) {
    try {
      _logStream.end();
    } catch (_) {}
    _logStream = null;
  }

  ensureLogDir();
  _rotateIfNeeded(logFile);
  _logStream = fs.createWriteStream(logFile, { flags: 'a' });
  _logFileBound = logFile;
  return _logStream;
}

const REDACT_PATTERNS = [
  /sessionToken[=:]\s*\S+/gi,
  /password[=:]\s*\S+/gi,
  /Bearer\s+\S+/gi,
];

function _redact(msg) {
  let s = String(msg);
  for (const p of REDACT_PATTERNS) s = s.replace(p, '[REDACTED]');
  return s;
}

function _ts() {
  return new Date().toISOString();
}

function _write(level, msg) {
  const pad = Math.max(5, String(level).length);
  _getLogStream().write(`[${_ts()}] [${String(level).padEnd(pad)}] ${_redact(msg)}\n`);
}

let _silent = false;
function _isEnabled(value) {
  if (typeof value === 'boolean') return value;
  return typeof value === 'string' &&
    !['', '0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
}

let _debugMode = _isEnabled(process.env.WA_DEBUG);
let _verboseMode = _isEnabled(process.env.WA_VERBOSE);

function _jsonCliOutput() {
  return process.env.WA_CLI_JSON === '1';
}

export function setSilent(val) {
  _silent = val;
}
export function setDebug(val) {
  _debugMode = _isEnabled(val);
}
export function setVerbose(val) {
  _verboseMode = _isEnabled(val);
}
export function isDebug() {
  return _debugMode;
}
export function isVerbose() {
  return _verboseMode;
}

export const logger = {
  info(msg) {
    _write('INFO', msg);
    if (!_silent) console.log(chalk.cyan(`  ℹ  ${msg}`));
  },
  warn(msg) {
    _write('WARN', msg);
    if (!_silent) console.log(chalk.yellow(`  ⚠  ${msg}`));
  },
  error(msg) {
    _write('ERROR', msg);
    if (!_silent) console.error(chalk.red(`  ✖  ${msg}`));
  },
  success(msg) {
    _write('OK', msg);
    if (!_silent) console.log(chalk.green(`  ✔  ${msg}`));
  },
  debug(msg) {
    _write('DEBUG', msg);
    if (_debugMode && !_silent) console.log(chalk.gray(`  ⬡  ${msg}`));
  },
  /** Between debug and info: file always; console when verbose or debug. */
  verbose(msg) {
    _write('VERBOSE', msg);
    if ((_verboseMode || _debugMode) && !_silent) {
      console.log(chalk.magenta(`  ◆  ${msg}`));
    }
  },
  print(msg) {
    console.log(msg);
  },
};

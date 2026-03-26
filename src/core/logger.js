/**
 * src/core/logger.js
 * Enhanced logger — levels, file rotation, sensitive-data redaction, structured output
 */

import chalk from 'chalk';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR  = path.join(__dirname, '../../logs');
const LOG_FILE = path.join(LOG_DIR, 'wa-cli.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;

if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

function _rotateIfNeeded() {
  try {
    const stat = fs.statSync(LOG_FILE);
    if (stat.size > MAX_LOG_BYTES) {
      fs.renameSync(LOG_FILE, LOG_FILE.replace('.log', `.${Date.now()}.bak.log`));
    }
  } catch (_) {}
}
_rotateIfNeeded();
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });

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

function _ts() { return new Date().toISOString(); }
function _write(level, msg) {
  logStream.write(`[${_ts()}] [${level.padEnd(5)}] ${_redact(msg)}\n`);
}

let _silent = false;
let _debugMode = Boolean(process.env.WA_DEBUG);

export function setSilent(val) { _silent = val; }
export function setDebug(val)  { _debugMode = val; }
export function isDebug()      { return _debugMode; }

export const logger = {
  info(msg)    { _write('INFO',  msg); if (!_silent) console.log(chalk.cyan(`  ℹ  ${msg}`)); },
  warn(msg)    { _write('WARN',  msg); if (!_silent) console.log(chalk.yellow(`  ⚠  ${msg}`)); },
  error(msg)   { _write('ERROR', msg); if (!_silent) console.error(chalk.red(`  ✖  ${msg}`)); },
  success(msg) { _write('OK',    msg); if (!_silent) console.log(chalk.green(`  ✔  ${msg}`)); },
  debug(msg)   { _write('DEBUG', msg); if (_debugMode && !_silent) console.log(chalk.gray(`  ⬡  ${msg}`)); },
  print(msg)   { console.log(msg); },
};

/**
 * src/automation/scheduler.js
 * Scheduled message engine — cron-like scheduling with persistence
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../core/logger.js';
import { safeSend } from '../core/client.js';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const SCHED_FILE = path.join(__dirname, '../../data/scheduled.json');

let _tasks = [];
let _timer = null;

function _load() {
  try {
    if (fs.existsSync(SCHED_FILE))
      _tasks = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf-8'));
  } catch (_) { _tasks = []; }
}

function _save() {
  try { fs.writeFileSync(SCHED_FILE, JSON.stringify(_tasks, null, 2)); } catch (_) {}
}

export function scheduleMessage(chatId, message, sendAt, label = '') {
  const task = {
    id: `sched-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    chatId, message, sendAt, label,
    createdAt: Date.now(), sent: false,
  };
  _tasks.push(task);
  _save();
  logger.info(`Scheduled: "${label || message.slice(0, 30)}" at ${new Date(sendAt).toLocaleString()}`);
  return task.id;
}

export function listScheduled() { return _tasks.filter(t => !t.sent); }

export function cancelScheduled(id) {
  const idx = _tasks.findIndex(t => t.id === id);
  if (idx >= 0) { _tasks.splice(idx, 1); _save(); return true; }
  return false;
}

export function startScheduler() {
  _load();
  if (_timer) clearInterval(_timer);
  _timer = setInterval(_tick, 15_000);
  logger.debug(`Scheduler started — ${_tasks.filter(t => !t.sent).length} pending tasks`);
}

export function stopScheduler() {
  if (_timer) { clearInterval(_timer); _timer = null; }
}

async function _tick() {
  const now = Date.now();
  const due = _tasks.filter(t => !t.sent && t.sendAt <= now);
  for (const task of due) {
    try {
      await safeSend(task.chatId, task.message);
      task.sent = true; task.sentAt = Date.now();
      logger.success(`Scheduled message sent: "${task.label || task.message.slice(0, 30)}"`);
    } catch (err) {
      logger.error(`Scheduled send failed [${task.id}]: ${err.message}`);
    }
  }
  if (due.length) _save();
  const sent = _tasks.filter(t => t.sent);
  if (sent.length > 50) { _tasks = [..._tasks.filter(t => !t.sent), ...sent.slice(-50)]; _save(); }
}

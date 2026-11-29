/**
 * Profile-scoped paths — auth, data, logs under WA_PROFILE (default: "default")
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.join(__dirname, '../..');

const PROFILE_NAME_RE = /^[a-zA-Z0-9-]+$/;

export function validateProfileName(name) {
  const n = name == null ? '' : String(name).trim();
  if (!n) throw new Error('Profile name is required');
  if (!PROFILE_NAME_RE.test(n)) {
    throw new Error(
      'Profile name must contain only letters, numbers, and hyphens',
    );
  }
  return n;
}

export function getProfile() {
  return process.env.WA_PROFILE || 'default';
}

export function setProfileFromEnv(name) {
  const raw = name === undefined || name === null || name === '' ? 'default' : String(name);
  const n = validateProfileName(raw.trim());
  process.env.WA_PROFILE = n;
  return n;
}

export function getDataDir() {
  return path.join(PROJECT_ROOT, 'data', getProfile());
}

export function ensureDataDir() {
  const d = getDataDir();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

export function getClientLockPath() {
  return path.join(getDataDir(), 'client.lock');
}

export function getAuthDir() {
  return path.join(PROJECT_ROOT, '.wa_auth', getProfile());
}

export function ensureAuthDir() {
  const d = getAuthDir();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

export function getMediaDir() {
  return path.join(getDataDir(), 'media');
}

export function ensureMediaDir() {
  const d = getMediaDir();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

export function getLogDir() {
  return path.join(PROJECT_ROOT, 'logs');
}

export function getLogFilePath() {
  return path.join(getLogDir(), `wa-cli-${getProfile()}.log`);
}

export function ensureLogDir() {
  const d = getLogDir();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

export function getSessionMetaPath() {
  return path.join(getDataDir(), 'session-meta.json');
}

export function isValidProfileDirName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    PROFILE_NAME_RE.test(name) &&
    name !== '.' &&
    name !== '..'
  );
}

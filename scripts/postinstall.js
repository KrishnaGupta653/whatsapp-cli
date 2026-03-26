#!/usr/bin/env node
/**
 * scripts/postinstall.js — ensure runtime directories exist after npm install
 * Only creates directories for local installs, not global ones
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// Check if this is a global install by looking for typical global paths
const isGlobalInstall = process.env.npm_config_global === 'true' || 
                       ROOT.includes('/lib/node_modules/') ||
                       ROOT.includes('\\lib\\node_modules\\') ||
                       ROOT.includes('/.npm/') ||
                       ROOT.includes('\\.npm\\');

if (isGlobalInstall) {
  console.log('ℹ Global install detected - directories will be created on first run');
  process.exit(0);
}

// Only create directories for local installs
const DIRS = ['data', path.join('data', 'media'), 'logs', 'plugins'];

try {
  for (const rel of DIRS) {
    fs.mkdirSync(path.join(ROOT, rel), { recursive: true });
  }
  console.log('✔ Initialized directories');
} catch (err) {
  // If we can't create directories (e.g., permissions), that's ok - they'll be created on first run
  console.log('ℹ Directories will be created on first run');
}

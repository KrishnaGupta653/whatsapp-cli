#!/usr/bin/env node
/**
 * scripts/setup.js — Interactive setup wizard
 */

import { createInterface } from 'readline';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(r => rl.question(q, r));

console.log('\n🟢  WhatsApp CLI v2 — Setup\n');

// Check Node version
const [major] = process.versions.node.split('.').map(Number);
if (major < 18) {
  console.error(`❌  Node.js 18+ required. Current: ${process.version}`);
  process.exit(1);
}
console.log(`✔  Node.js ${process.version}`);

// Check npm
try { const v = execSync('npm --version', { encoding: 'utf-8' }).trim(); console.log(`✔  npm ${v}`); }
catch (_) { console.error('❌  npm not found'); process.exit(1); }

// Install dependencies
const ans = await ask('\n  Install dependencies now? (Y/n) ');
if (!ans.toLowerCase().startsWith('n')) {
  console.log('  Installing…');
  try { execSync('npm install', { cwd: ROOT, stdio: 'inherit' }); }
  catch (err) { console.error('❌  npm install failed:', err.message); }
}

// Create .env if missing
const envFile = path.join(ROOT, '.env');
if (!fs.existsSync(envFile)) {
  fs.copyFileSync(path.join(ROOT, '.env.example'), envFile);
  console.log('✔  Created .env from .env.example');
}

// Create required directories
for (const d of ['data', 'data/media', 'logs', 'plugins']) {
  const p = path.join(ROOT, d);
  if (!fs.existsSync(p)) { fs.mkdirSync(p, { recursive: true }); console.log(`✔  Created ${d}/`); }
}

console.log(`
✔  Setup complete!

  Start WhatsApp CLI:
    npm start        or    wa

  First run will show a QR code — scan with WhatsApp.

  Documentation: README.md
`);
rl.close();

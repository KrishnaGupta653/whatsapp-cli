/**
 * List configured profiles (auth / data dirs) with last-connected hint from session meta
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import {
  PROJECT_ROOT,
  isValidProfileDirName,
} from '../core/paths.js';

function discoverProfileNames() {
  const authRoot = path.join(PROJECT_ROOT, '.wa_auth');
  const legacyAuth = path.join(PROJECT_ROOT, '.wwebjs_auth');
  const dataRoot = path.join(PROJECT_ROOT, 'data');
  const set = new Set();
  for (const root of [authRoot, legacyAuth, dataRoot]) {
    if (!fs.existsSync(root)) continue;
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory() && isValidProfileDirName(ent.name)) {
        set.add(ent.name);
      }
    }
  }
  return [...set].sort();
}

function loadSessionMeta(profile) {
  const metaPath = path.join(PROJECT_ROOT, 'data', profile, 'session-meta.json');
  try {
    if (fs.existsSync(metaPath)) {
      return JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    }
  } catch (_) {}
  return {};
}

export async function listProfiles() {
  const names = discoverProfileNames();
  if (!names.length) {
    console.log(
      chalk.dim(
        '  No profiles yet. Use wa --profile <name> to create a separate session.',
      ),
    );
    return;
  }

  console.log('\n' + chalk.bold('  Profiles\n'));
  for (const name of names) {
    const meta = loadSessionMeta(name);
    const lastTs =
      meta.readyAt ?? meta.authenticatedAt ?? meta.updatedAt ?? null;
    const lastStr = lastTs
      ? new Date(lastTs).toLocaleString()
      : chalk.dim('never');
    console.log(`  ${chalk.cyan(name.padEnd(20))}  last connected:  ${lastStr}`);
  }
  console.log();
}

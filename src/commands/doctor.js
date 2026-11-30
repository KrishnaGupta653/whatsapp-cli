/** Read-only environment diagnostics for setup and support. */

import fs from 'node:fs';
import chalk from 'chalk';
import {
  getAuthDir,
  getDataDir,
  getLogDir,
  getProfile,
} from '../core/paths.js';
import {
  ANSI_SUPPORT,
  READLINE_TTY,
  getTerminalWarning,
} from '../core/terminal.js';

const MINIMUM_NODE_MAJOR = 20;

export function createDoctorReport({
  nodeVersion = process.versions.node,
  profile = getProfile(),
  authDir = getAuthDir(),
  dataDir = getDataDir(),
  logDir = getLogDir(),
  ansiSupport = ANSI_SUPPORT,
  interactive = READLINE_TTY,
  terminalWarning = getTerminalWarning(),
  exists = fs.existsSync,
} = {}) {
  const major = Number(String(nodeVersion).split('.')[0]) || 0;
  const nodeSupported = major >= MINIMUM_NODE_MAJOR;
  return {
    ok: nodeSupported,
    profile,
    node: {
      version: nodeVersion,
      minimumMajor: MINIMUM_NODE_MAJOR,
      supported: nodeSupported,
    },
    directories: {
      auth: { path: authDir, exists: exists(authDir) },
      data: { path: dataDir, exists: exists(dataDir) },
      logs: { path: logDir, exists: exists(logDir) },
    },
    terminal: {
      ansiSupport,
      interactive,
      warning: terminalWarning || null,
    },
  };
}

function mark(ok) {
  return ok ? chalk.green('OK') : chalk.yellow('WARN');
}

export function printDoctorReport(report) {
  console.log(`\n${chalk.bold('  --- WhatsApp CLI diagnostics ---')}\n`);
  console.log(`  ${mark(report.node.supported)}  Node.js ${report.node.version} (requires ${report.node.minimumMajor}+)`);
  console.log(`  ${mark(report.directories.auth.exists)}  Auth directory: ${report.directories.auth.path}`);
  console.log(`  ${mark(report.directories.data.exists)}  Data directory: ${report.directories.data.path}`);
  console.log(`  ${mark(report.directories.logs.exists)}  Log directory: ${report.directories.logs.path}`);
  console.log(`  ${mark(report.terminal.ansiSupport)}  ANSI terminal support`);
  console.log(`  ${mark(report.terminal.interactive)}  Interactive terminal`);
  if (report.terminal.warning) console.log(`\n${chalk.yellow(report.terminal.warning)}`);
  if (!report.node.supported) {
    console.log(`\n  Upgrade Node.js to ${report.node.minimumMajor}+ before running WhatsApp CLI.`);
  }
  console.log();
}

export async function runDoctor({ json = false } = {}) {
  const report = createDoctorReport();
  if (json) process.stdout.write(`${JSON.stringify(report)}\n`);
  else printDoctorReport(report);
  return report.ok;
}

/**
 * src/commands/contacts.js — list / search address-book contacts
 */

import chalk from "chalk";
import { Chalk } from "chalk";
import { getOrCreateClient } from "../core/client.js";
import { logger } from "../core/logger.js";
import { pad, termWidth, truncate } from "../core/terminal.js";

const plain = new Chalk({ level: 0 });

export function normalizeContactsLimit(n) {
  const v = parseInt(n, 10);
  if (Number.isNaN(v) || v < 1) return 30;
  return Math.min(v, 200);
}

export function contactDisplayName(c) {
  return (
    c.pushname ||
    c.name ||
    c.number ||
    c.shortName ||
    c.id?._serialized ||
    ""
  );
}

/** Case-insensitive substring match on display name fields and phone number */
export function contactMatchesSearch(c, query) {
  if (query == null || String(query).trim() === "") return true;
  const q = String(query).toLowerCase();
  const nameHay = [
    c.pushname,
    c.name,
    c.shortName,
    c.verifiedName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const num = String(c.number || "").toLowerCase();
  return nameHay.includes(q) || num.includes(q);
}

function isListableContact(c) {
  if (!c || c.isGroup) return false;
  const jid = c.id?._serialized || "";
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) return false;
  return true;
}

function _emitJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

export async function listContacts(opts = {}) {
  const client = await getOrCreateClient();
  const limit = normalizeContactsLimit(opts.limit);
  const search = opts.search != null ? String(opts.search).trim() : "";
  const c = opts.noAnsi ? plain : chalk;

  let rows = (await client.getContacts()).filter(isListableContact);
  if (search) rows = rows.filter((x) => contactMatchesSearch(x, search));

  rows.sort((a, b) =>
    contactDisplayName(a).localeCompare(contactDisplayName(b), undefined, {
      sensitivity: "base",
    }),
  );
  rows = rows.slice(0, limit);

  if (opts.json) {
    _emitJson(
      rows.map((row) => ({
        name: contactDisplayName(row),
        number: String(row.number || ""),
        jid: row.id?._serialized || "",
        isBusiness: !!row.isBusiness,
      })),
    );
    return;
  }

  if (!rows.length) {
    logger.info("No contacts found.");
    return;
  }

  const tw = termWidth();
  const colName = 22;
  const colPhone = 18;
  const colType = 12;
  const sep = " | ";
  const fixed = 2 + colName + colPhone + colType + sep.length * 3;
  const colJid = Math.max(16, tw - fixed);

  console.log("\n" + c.bold(`  Contacts (${rows.length})\n`));
  console.log(
    c.gray("  ") +
      c.bold(pad("Name", colName)) +
      sep +
      c.bold(pad("Phone Number", colPhone)) +
      sep +
      c.bold(pad("Type", colType)) +
      sep +
      c.bold(truncate("JID", colJid)),
  );
  console.log(c.gray("  " + "─".repeat(Math.min(tw - 4, fixed + colJid))));

  for (const row of rows) {
    const name = contactDisplayName(row);
    const phone = String(row.number || "");
    const type = row.isBusiness ? "business" : "contact";
    const jid = row.id?._serialized || "";
    console.log(
      `  ${c.white(pad(name, colName))}${sep}${c.white(pad(phone, colPhone))}${sep}${c.cyan(pad(type, colType))}${sep}${c.dim(truncate(jid, colJid))}`,
    );
  }

  console.log(c.gray("  " + "─".repeat(Math.min(tw - 4, fixed + colJid))));
  console.log(c.dim(`  Showing ${rows.length} contact(s).\n`));
}

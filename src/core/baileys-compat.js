/**
 * Map Baileys WAMessage ↔ shapes expected by CLI / messaging / livechat (wweb-like).
 */

import {
  extractMessageContent,
  getContentType,
  jidNormalizedUser,
  isJidGroup,
  WAMessageStubType,
  WAMessageStatus,
} from "@whiskeysockets/baileys";

/** @param {import('@whiskeysockets/baileys').WAMessageKey} key */
export function serializeMessageKey(key) {
  if (!key?.remoteJid || !key?.id) return "";
  const fm = key.fromMe ? "true" : "false";
  return `${fm}_${key.remoteJid}_${key.id}`;
}

/** Parse id produced by serializeMessageKey (remote JID may contain underscores). */
export function parseSerializedMessageKey(str) {
  if (typeof str !== "string" || !str) return null;
  const m = /^(true|false)_(.+)_(.+)$/.exec(str);
  if (!m) return null;
  return {
    fromMe: m[1] === "true",
    remoteJid: m[2],
    id: m[3],
  };
}

const ACK_LABELS = [
  "error",
  "pending",
  "sent",
  "delivered",
  "read",
  "played",
];

export function statusToAckIndex(status) {
  const s =
    status === undefined || status === null
      ? WAMessageStatus.PENDING
      : Number(status);
  if (s >= 0 && s < ACK_LABELS.length) return s;
  return WAMessageStatus.PENDING;
}

/** Map Baileys status → index for readMessages JSON / wweb-style `ack` (no error slot). */
export function statusToDisplayAckIndex(status) {
  const s = Number(status ?? WAMessageStatus.PENDING);
  if (s <= 0) return 0;
  return Math.min(4, s - 1);
}

export function statusToAckLabel(status) {
  return ACK_LABELS[statusToAckIndex(status)] || "pending";
}

/** Map Baileys content type key → CLI media type string (wweb-like). */
function contentTypeToCliType(contentType) {
  if (!contentType || contentType === "conversation") return "chat";
  const map = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document",
    stickerMessage: "sticker",
    contactMessage: "vcard",
    contactsArrayMessage: "vcard",
    locationMessage: "location",
    liveLocationMessage: "location",
    extendedTextMessage: "chat",
    pollCreationMessage: "poll",
    reactionMessage: "reaction",
    viewOnceMessage: "chat",
  };
  return map[contentType] || "document";
}

function extractTextAndCaption(content, contentType) {
  if (!content) return { body: "", caption: null };
  if (content.conversation) return { body: content.conversation, caption: null };
  if (contentType === "extendedTextMessage" && content.extendedTextMessage?.text) {
    return { body: content.extendedTextMessage.text, caption: null };
  }
  const inner = content[contentType];
  if (inner && typeof inner === "object") {
    if (inner.caption) return { body: inner.caption, caption: inner.caption };
    if (inner.text) return { body: inner.text, caption: null };
  }
  return { body: "", caption: null };
}

function getMessageContextInfo(message) {
  const n = extractMessageContent(message);
  if (!n) return undefined;
  if (n.extendedTextMessage?.contextInfo) return n.extendedTextMessage.contextInfo;
  const ct = getContentType(n);
  if (!ct || ct === "conversation") return undefined;
  const inner = n[ct];
  return inner?.contextInfo;
}

function quotedFromContext(ctx) {
  if (!ctx?.quotedMessage) return null;
  const q = extractMessageContent(ctx.quotedMessage);
  const qt = getContentType(q);
  const { body } = extractTextAndCaption(q, qt);
  return { body: body || "", type: contentTypeToCliType(qt) };
}

/**
 * @param {import('@whiskeysockets/baileys').WAMessage} wa
 * @param {{ getChatId?: (k: import('@whiskeysockets/baileys').WAMessageKey) => string }} [opts]
 */
export function baileysToEnriched(wa, opts = {}) {
  const key = wa.key || {};
  const remote = jidNormalizedUser(key.remoteJid || "");
  const participant = key.participant
    ? jidNormalizedUser(key.participant)
    : undefined;
  const fromMe = !!key.fromMe;
  const chatId =
    opts.getChatId?.(key) ||
    (isJidGroup(remote) ? remote : fromMe ? remote : remote);

  const from =
    isJidGroup(remote) && participant
      ? participant
      : fromMe
        ? remote
        : remote;
  const to = fromMe ? remote : remote;

  let type = "chat";
  let body = "";
  let hasMedia = false;
  let mediaInfo = null;

  if (wa.messageStubType && wa.messageStubType === WAMessageStubType.REVOKE) {
    type = "revoked";
    body = "";
  } else {
    const norm = extractMessageContent(wa.message);
    const ct = getContentType(norm);
    type = contentTypeToCliType(ct);
    const t = extractTextAndCaption(norm, ct);
    body = t.body || t.caption || "";
    if (ct && ct !== "conversation" && ct !== "extendedTextMessage") {
      hasMedia = ![
        "reactionMessage",
        "protocolMessage",
      ].includes(ct);
      const inner = norm?.[ct];
      if (inner && typeof inner === "object") {
        mediaInfo = {
          mimetype: inner.mimetype || type,
          filename: inner.fileName || inner.title || null,
          filesize: inner.fileLength ? Number(inner.fileLength) : null,
          caption: inner.caption || null,
        };
      }
    }
  }

  const ctx = getMessageContextInfo(wa.message);

  const tsSec = wa.messageTimestamp
    ? Number(wa.messageTimestamp)
    : Math.floor(Date.now() / 1000);

  return {
    id: serializeMessageKey(key),
    from,
    to,
    chatId,
    body,
    timestamp: tsSec * 1000,
    fromMe,
    senderName: from,
    type,
    isGroup: isJidGroup(remote),
    hasMedia,
    mediaInfo,
    ackStatus: statusToAckLabel(wa.status),
    quotedMsg: ctx ? quotedFromContext(ctx) : null,
    raw: wa,
  };
}

/**
 * Build wweb-shaped message for read/history UI (id._serialized, .ack index, _data).
 * @param {import('@whiskeysockets/baileys').WAMessage} wa
 */
export function baileysToWwebMessage(wa) {
  const e = baileysToEnriched(wa);
  return {
    id: { _serialized: e.id },
    body: e.body,
    fromMe: e.fromMe,
    timestamp: Math.floor(e.timestamp / 1000),
    type: e.type,
    hasMedia: e.hasMedia,
    ack: statusToDisplayAckIndex(wa.status),
    _data: {
      caption: e.mediaInfo?.caption,
      quotedMsg: e.quotedMsg,
    },
  };
}


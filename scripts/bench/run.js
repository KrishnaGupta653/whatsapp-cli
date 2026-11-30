import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BaileysDataStore,
  MAX_MESSAGES,
  MAX_MESSAGES_PER_CHAT,
} from "../../src/core/baileys-store.js";
import { serializeMessageKey } from "../../src/core/baileys-compat.js";
import { createMessageStore } from "../../src/storage/messages.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WARMUPS = 5;
const RUNS = 30;
const SIZES = [1_000, 10_000, 40_000, 200_000];
const CHAT_COUNT = Number(process.env.BENCH_CHATS || 400);
const SEED = Number(process.env.BENCH_SEED || 20261129);
const STORAGE_CHAT_COUNT = 8;
const STORAGE_MESSAGES_PER_CHAT = 250;
const STORAGE_WRITE_COUNT = 100;
const label = process.env.BENCH_LABEL || "baseline";
const results = [];

if (!/^[a-zA-Z0-9_-]+$/.test(label)) {
  throw new Error("BENCH_LABEL may contain only letters, numbers, hyphens, and underscores.");
}
if (typeof global.gc !== "function") {
  throw new Error("Run with --expose-gc (npm run bench does this automatically).");
}

function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function makeChatId(index) {
  const suffix = String(index).padStart(4, "0");
  return index % 5 === 0
    ? `bench-${suffix}@g.us`
    : `1555${suffix}0000@s.whatsapp.net`;
}

function makeMessage(chatId, index, timestamp, rng) {
  const types = ["conversation", "imageMessage", "documentMessage", "audioMessage"];
  const type = types[Math.floor(rng() * types.length)];
  const payload =
    type === "conversation"
      ? { conversation: `synthetic message ${index}` }
      : { [type]: { caption: `synthetic ${type} ${index}` } };

  return {
    key: { remoteJid: chatId, id: `bench-message-${index}`, fromMe: index % 3 === 0 },
    messageTimestamp: timestamp,
    message: payload,
  };
}

function createDataset(messageCount, chatCount = CHAT_COUNT, seed = SEED) {
  const rng = randomGenerator(seed);
  const chats = Array.from({ length: chatCount }, (_, index) => ({
    id: makeChatId(index),
    conversationTimestamp: 1_700_000_000 + index,
  }));
  const messages = new Array(messageCount);

  for (let index = 0; index < messageCount; index++) {
    const chat = chats[Math.floor(rng() * chats.length)];
    const timestamp =
      1_700_000_000 + index + Math.floor(rng() * 2_000) - 1_000;
    messages[index] = makeMessage(chat.id, index, timestamp, rng);
  }
  return { chats, messages };
}

function createStore(dataset) {
  const store = new BaileysDataStore();
  for (const chat of dataset.chats) store.chats.set(chat.id, chat);
  for (const message of dataset.messages) store.indexMessage(message);
  return store;
}

function getChatsEquivalent(store, limit) {
  const chats = [...store.chats.values()].filter((chat) => chat?.id);
  chats.sort(
    (a, b) =>
      Number(b.conversationTimestamp || 0) -
      Number(a.conversationTimestamp || 0),
  );
  return chats.slice(0, limit).map((chat) => {
    return { chat, lastMessage: store.getLastMessageForChat(chat.id) };
  });
}

function percentile(sorted, fraction) {
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(name, durations, details = {}) {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    name,
    category: "in-memory-store",
    warmups: WARMUPS,
    runs: RUNS,
    minMs: sorted[0],
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1],
    ...details,
  };
}

async function benchmarkAsync(name, operation, details = {}, verify) {
  for (let i = 0; i < WARMUPS; i++) {
    const result = await operation();
    await verify?.(result);
  }
  const durations = [];
  for (let i = 0; i < RUNS; i++) {
    const start = process.hrtime.bigint();
    const result = await operation();
    durations.push(Number(process.hrtime.bigint() - start) / 1e6);
    await verify?.(result);
  }
  results.push(summarize(name, durations, details));
}

async function benchmarkPreparedAsync(
  name,
  setup,
  operation,
  details = {},
  verify,
) {
  const durations = [];
  for (let i = 0; i < WARMUPS + RUNS; i++) {
    global.gc();
    const subject = await setup();
    try {
      const start = process.hrtime.bigint();
      const result = await operation(subject);
      const duration = Number(process.hrtime.bigint() - start) / 1e6;
      await verify?.(subject, result);
      if (i >= WARMUPS) durations.push(duration);
    } finally {
      await subject.dispose();
    }
  }
  results.push(summarize(name, durations, details));
}

function benchmark(name, operation, details = {}) {
  for (let i = 0; i < WARMUPS; i++) operation();
  const durations = [];
  for (let i = 0; i < RUNS; i++) {
    const start = process.hrtime.bigint();
    operation();
    durations.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  results.push(summarize(name, durations, details));
}

function benchmarkPrepared(name, setup, operation, details = {}) {
  const durations = [];
  for (let i = 0; i < WARMUPS + RUNS; i++) {
    global.gc();
    const subject = setup();
    const start = process.hrtime.bigint();
    operation(subject);
    const duration = Number(process.hrtime.bigint() - start) / 1e6;
    if (i >= WARMUPS) durations.push(duration);
  }
  results.push(summarize(name, durations, details));
}

function measureStoreSize(messageCount) {
  const dataset = createDataset(messageCount);
  const store = createStore(dataset);
  const targetChat = dataset.chats[0].id;
  const targetMessages = store.getMessagesForChat(
    targetChat,
    Number.MAX_SAFE_INTEGER,
  );
  const beforeKey = targetMessages[Math.floor(targetMessages.length / 2)]?.key;
  const beforeId = beforeKey ? serializeMessageKey(beforeKey) : "";

  for (const limit of [20, 100]) {
    benchmark(
      `getChats-equivalent/limit-${limit}@${messageCount}`,
      () => getChatsEquivalent(store, limit),
      { messageCount, chatCount: dataset.chats.length, limit },
    );
  }
  benchmark(
    `getMessagesForChat-30@${messageCount}`,
    () => store.getMessagesForChat(targetChat, 30),
    { messageCount, chatCount: dataset.chats.length, limit: 30 },
  );
  benchmark(
    `getMessagesForChat-200@${messageCount}`,
    () => store.getMessagesForChat(targetChat, 200),
    { messageCount, chatCount: dataset.chats.length, limit: 200 },
  );
  if (beforeId) {
    benchmark(
      `getMessagesBefore-20@${messageCount}`,
      () => store.getMessagesBefore(targetChat, beforeId, 20),
      { messageCount, chatCount: dataset.chats.length, limit: 20 },
    );
  }

  return { dataset, store };
}

function measureInsertThroughput(dataset, extraCount) {
  const rng = randomGenerator(SEED + dataset.messages.length + extraCount);
  const additions = Array.from({ length: extraCount }, (_, index) => {
    const chat = dataset.chats[Math.floor(rng() * dataset.chats.length)];
    return makeMessage(
      chat.id,
      dataset.messages.length + index,
      1_700_000_000 + dataset.messages.length + index,
      rng,
    );
  });

  benchmarkPrepared(
    `insert-${extraCount}-into-${dataset.messages.length}`,
    () => createStore(dataset),
    (store) => {
      for (const message of additions) store.indexMessage(message);
    },
    {
      existingMessages: dataset.messages.length,
      insertedMessages: extraCount,
    },
  );
}

function measureMemory(messageCount) {
  global.gc();
  const before = process.memoryUsage();
  const dataset = createDataset(messageCount);
  const store = createStore(dataset);
  dataset.messages.length = 0;
  global.gc();
  const after = process.memoryUsage();
  return {
    messageCount,
    heapUsedBytesBefore: before.heapUsed,
    heapUsedBytesAfterGc: after.heapUsed,
    heapDeltaBytes: after.heapUsed - before.heapUsed,
    rssBytesAfterGc: after.rss,
    retainedMessages: store.messages.size,
  };
}

function measureColdProcess(name, args) {
  const durations = [];
  const command = [process.execPath, ...args];
  for (let i = 0; i < WARMUPS + RUNS; i++) {
    const start = process.hrtime.bigint();
    const child = spawnSync(command[0], command.slice(1), {
      cwd: ROOT,
      stdio: "ignore",
      windowsHide: true,
    });
    const duration = Number(process.hrtime.bigint() - start) / 1e6;
    if (child.error) throw child.error;
    if (child.status !== 0) {
      throw new Error(`${name} exited with status ${child.status}`);
    }
    if (i >= WARMUPS) durations.push(duration);
  }
  results.push(
    summarize(name, durations, {
      category: "cold-process",
      process: "fresh child",
    }),
  );
}

function makeStorageMessage(chatId, index) {
  return {
    id: `storage-message-${index}`,
    chatId,
    body: `synthetic storage message ${index} search-token-${index % 10}`,
    timestamp: 1_700_000_000_000 + index * 1_000,
    fromMe: index % 3 === 0,
    type: "chat",
  };
}

function createStorageFixtureDirectory(backend) {
  return mkdtempSync(path.join(os.tmpdir(), `wa-cli-bench-${backend}-`));
}

async function createStorageFixture(backend) {
  const dataDir = createStorageFixtureDirectory(backend);
  try {
    const store = await createMessageStore({ dataDir, backend });
    return {
      dataDir,
      store,
      async dispose() {
        try {
          await store.close();
        } finally {
          rmSync(dataDir, { recursive: true, force: true });
        }
      },
    };
  } catch (err) {
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
}

async function measureDurableStorageBackend(backend) {
  const fixture = await createStorageFixture(backend);
  const targetChat = "bench-storage-0000@g.us";
  const storageDetails = {
    category: "local-storage",
    backend,
    fixtureChats: STORAGE_CHAT_COUNT,
    fixtureMessagesPerChat: STORAGE_MESSAGES_PER_CHAT,
    fixtureMessages: STORAGE_CHAT_COUNT * STORAGE_MESSAGES_PER_CHAT,
  };

  try {
    for (let chatIndex = 0; chatIndex < STORAGE_CHAT_COUNT; chatIndex++) {
      const chatId = `bench-storage-${String(chatIndex).padStart(4, "0")}@g.us`;
      fixture.store.enqueueChat({
        id: chatId,
        subject: `Synthetic storage chat ${chatIndex}`,
        conversationTimestamp: 1_700_000_000 + chatIndex,
      });
      for (let messageIndex = 0; messageIndex < STORAGE_MESSAGES_PER_CHAT; messageIndex++) {
        fixture.store.enqueueMessage(
          makeStorageMessage(
            chatId,
            chatIndex * STORAGE_MESSAGES_PER_CHAT + messageIndex,
          ),
        );
      }
    }
    await fixture.store.flush();

    const expectedReadCount = 50;
    const expectedSearchCount = Math.ceil(STORAGE_MESSAGES_PER_CHAT / 10);
    const verifyRead = (messages) => {
      if (messages.length !== expectedReadCount) {
        throw new Error(`${backend} fixture read returned ${messages.length} messages`);
      }
    };
    const verifySearch = (messages) => {
      if (messages.length !== expectedSearchCount) {
        throw new Error(`${backend} fixture search returned ${messages.length} messages`);
      }
    };
    verifyRead(await fixture.store.getMessages(targetChat, expectedReadCount));
    verifySearch(await fixture.store.search(targetChat, "search-token-7", 100));

    await benchmarkAsync(
      `${backend}/read-50`,
      () => fixture.store.getMessages(targetChat, expectedReadCount),
      { ...storageDetails, operation: "read", limit: expectedReadCount },
      verifyRead,
    );
    await benchmarkAsync(
      `${backend}/search-token-7`,
      () => fixture.store.search(targetChat, "search-token-7", 100),
      { ...storageDetails, operation: "search", limit: 100 },
      verifySearch,
    );
  } finally {
    await fixture.dispose();
  }

  const writeDetails = {
    category: "local-storage",
    backend,
    operation: "write-and-flush",
    insertedMessages: STORAGE_WRITE_COUNT,
    fixtureMessages: 0,
  };
  await benchmarkPreparedAsync(
    `${backend}/write-flush-${STORAGE_WRITE_COUNT}`,
    () => createStorageFixture(backend),
    async ({ store }) => {
      for (let index = 0; index < STORAGE_WRITE_COUNT; index++) {
        store.enqueueMessage(
          makeStorageMessage("bench-write@g.us", 1_000_000 + index),
        );
      }
      await store.flush();
    },
    writeDetails,
    async ({ store }) => {
      const messages = await store.getMessages(
        "bench-write@g.us",
        STORAGE_WRITE_COUNT,
      );
      if (messages.length !== STORAGE_WRITE_COUNT) {
        throw new Error(
          `${backend} flushed write benchmark persisted ${messages.length} messages`,
        );
      }
    },
  );
}

console.log(`Benchmark ${label}: ${RUNS} samples after ${WARMUPS} warmups`);
console.log(`Generating synthetic datasets (seed=${SEED}, chats=${CHAT_COUNT})…`);

for (const size of SIZES) {
  const { dataset } = measureStoreSize(size);
  measureInsertThroughput(dataset, 10_000);
  measureInsertThroughput(dataset, 100_000);
  dataset.messages.length = 0;
  global.gc();
}

const memory = measureMemory(500_000);
const oneHourMessages = createDataset(3_600);
const oneHourStore = createStore(oneHourMessages);
oneHourMessages.messages.length = 0;
global.gc();
const oneHourMemory = {
  simulatedEvents: 3_600,
  heapUsedBytesAfterGc: process.memoryUsage().heapUsed,
  retainedMessages: oneHourStore.messages.size,
};

for (const backend of ["sqlite", "json"]) {
  await measureDurableStorageBackend(backend);
}

measureColdProcess("cold-wa-version", ["bin/wa.js", "--version"]);
measureColdProcess("cold-repl-import", [
  "--input-type=module",
  "-e",
  "await import('./src/ui/repl.js')",
]);

const output = {
  label,
  createdAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    release: os.release(),
    arch: os.arch(),
    cpu: os.cpus()[0]?.model || "unknown",
    logicalCpus: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    warmups: WARMUPS,
    runs: RUNS,
    seed: SEED,
    chatCount: CHAT_COUNT,
  },
  results,
  memory,
  simulatedOneHour: oneHourMemory,
  retention: {
    maxInMemoryMessages: MAX_MESSAGES,
    maxInMemoryMessagesPerChat: MAX_MESSAGES_PER_CHAT,
    generatedMessagesForMemorySample: memory.messageCount,
    retainedMessagesForMemorySample: memory.retainedMessages,
  },
  localStorageFixture: {
    directory: "unique temporary directory under os.tmpdir()",
    backends: ["sqlite", "json"],
    chats: STORAGE_CHAT_COUNT,
    messagesPerChat: STORAGE_MESSAGES_PER_CHAT,
    messagesForReadAndSearch: STORAGE_CHAT_COUNT * STORAGE_MESSAGES_PER_CHAT,
    messagesPerWriteSample: STORAGE_WRITE_COUNT,
    writeTiming: "enqueue plus flush; fixture setup, verification, and cleanup excluded",
  },
  skipped: [
    {
      name: "live WhatsApp connection",
      reason: "No real account or network operations are used by this benchmark.",
    },
  ],
};

const resultsDir = path.join(ROOT, "bench-results");
mkdirSync(resultsDir, { recursive: true });
const resultsFile = path.join(resultsDir, `${label}.json`);
writeFileSync(resultsFile, `${JSON.stringify(output, null, 2)}\n`);

console.table(
  results.map(({ name, minMs, medianMs, p95Ms, maxMs }) => ({
    name,
    minMs: minMs.toFixed(2),
    medianMs: medianMs.toFixed(2),
    p95Ms: p95Ms.toFixed(2),
    maxMs: maxMs.toFixed(2),
  })),
);
console.log(`Memory after generating ${memory.messageCount} messages (retained ${memory.retainedMessages}): ${memory.heapUsedBytesAfterGc} heap bytes`);
console.log(`Results written to ${path.relative(ROOT, resultsFile)}`);

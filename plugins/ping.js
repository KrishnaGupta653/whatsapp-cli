/**
 * plugins/ping.js — Simple ping/pong health check
 */
export default {
  name: 'ping',
  description: 'Responds with pong + latency — /ping',
  handler: async (msg, client) => {
    const start = Date.now();
    await client.sendMessage(msg.chatId, `🏓 Pong! (${Date.now() - start}ms)`);
  },
};

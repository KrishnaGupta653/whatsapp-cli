# Performance methodology and results

`npm run bench` measures three separate scopes:

- **In-memory store:** synthetic Baileys chat/message listing, history, and
  insertion operations. Datasets range from 1,000 to 200,000 generated
  messages. The memory sample generates 500,000 and reports the retained count.
- **Local storage:** `MessageStore` reads, searches, and batched writes against
  SQLite and the JSON backend. Each backend uses synthetic data in a unique
  temporary directory under the operating system temp directory.
- **Cold local process:** fresh child-process timings for `wa --version` and
  importing the REPL module. These are not WhatsApp connection timings.

No live WhatsApp connection, QR pairing, message delivery, reconnect, or media
throughput is measured. The benchmark does not read or modify `.wa_auth/` or a
user profile.

## Reproduce

The harness uses 5 warmups and 30 measured samples, reports median and p95 (as
well as min/max), and records Node, OS, CPU, dataset, and retention metadata in
`bench-results/<label>.json`. Use a unique label to avoid replacing an earlier
result; the default label is `baseline`.

```powershell
$env:BENCH_LABEL = 'storage-YYYYMMDD'
npm run bench
Remove-Item Env:\BENCH_LABEL
```

`BENCH_SEED` and `BENCH_CHATS` can be set to change the in-memory fixture.
SQLite/JSON reads run on an already-open store with 8 chats and 250 messages
per chat (2,000 messages total); JSON loads its fixture into memory when the
store opens. Read/search fixture setup and teardown are excluded from timings.
Each write sample creates an empty store and times enqueueing 100 synthetic
messages plus `MessageStore.flush()`; setup, verification, and cleanup are
excluded. These figures describe local API operations on this fixture, not
cold-start file loading or guaranteed physical-media flush latency.

## Sample results

Run: `storage-20261201` on 2026-12-01
Environment: Node `v22.12.0`; Windows `win32 10.0.26300`; x64; 12th Gen Intel
Core i7-12650H; 16 logical CPUs; 16.83 GB RAM. In-memory seed: `20261129`,
400 chats. Values are milliseconds; each row is median / p95.

| Scope | Operation | Fixture | Median | p95 |
|---|---|---:|---:|---:|
| In-memory | Chat listing, limit 20 | 200,000 generated messages | 0.0561 | 0.0624 |
| In-memory | History read, limit 30 | 200,000 generated messages | 0.0009 | 0.0010 |
| In-memory | Older history, limit 20 | 200,000 generated messages | 0.0013 | 0.0014 |
| In-memory | Insert 100,000 messages | 200,000 existing messages | 228.9457 | 244.0719 |
| SQLite | Read 50 messages | 250 messages in target chat | 0.2038 | 0.2761 |
| SQLite | Search `search-token-7` | 250 messages in target chat | 0.1673 | 0.2326 |
| SQLite | Write and flush 100 messages | Empty store | 0.6112 | 0.8672 |
| JSON | Read 50 messages | 250 messages in target chat | 0.0055 | 0.0176 |
| JSON | Search `search-token-7` | 250 messages in target chat | 0.0243 | 0.0565 |
| JSON | Write and flush 100 messages | Empty store | 1.5693 | 1.8621 |
| Cold process | `wa --version` | Fresh child process | 88.5690 | 94.3087 |
| Cold process | Import REPL module | Fresh child process | 532.3687 | 553.6357 |

The memory sample generated 500,000 messages and retained 50,000, matching the
in-memory store's global cap. Compare results only with the same harness,
fixture settings, and a recorded environment; synthetic local timings do not
predict WhatsApp service or network performance.

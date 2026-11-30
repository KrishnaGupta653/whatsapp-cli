# Quick start

## Requirements

- Node.js 20 or newer
- A WhatsApp account available to link as a device

## Install from source

```bash
git clone https://github.com/KrishnaGupta653/whatsapp-cli.git
cd whatsapp-cli
npm install
npm test
npm start
```

On first launch, scan the QR code using WhatsApp **Settings → Linked devices →
Link a device**. Connection and synchronization time depend on WhatsApp and
your network.

## First commands

```bash
wa help
wa list
wa contacts --search john
wa read "Family" --no-read
wa send John "Hi"
wa status
```

Use `wa --profile work repl` to keep a separate linked account and local data.

## Safety

- Baileys is unofficial; use it responsibly and comply with WhatsApp's terms.
- Never share `.wa_auth/` or `data/` because they contain account and message data.
- Plugins are fully trusted local code. Review them before installing.
- `npm run bench` measures synthetic local-store operations only; it does not
  predict WhatsApp connection or delivery performance.

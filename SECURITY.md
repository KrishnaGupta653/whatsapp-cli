# Security policy

## Reporting a vulnerability

Please do not open a public issue for suspected credential exposure, auth-data
leaks, remote code execution, or message/privacy vulnerabilities. Contact the
repository owner privately through the contact details on the GitHub profile and
include a minimal reproduction, affected version, and mitigation if known.

## Local data

`.wa_auth/` contains long-lived Baileys authentication keys. `data/` can contain
message history and downloaded media. Treat both as sensitive, keep them out of
version control, and do not attach them to issues.

Plugins run as fully trusted local JavaScript and can access the authenticated
client, filesystem, process, and network. Only install plugins you have reviewed.

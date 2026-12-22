# Craft Podium MCP Tools

Local, deterministic MCP tools for B2B documents and marketing utilities. No network calls, credentials, or external APIs are used.

## Connect in 30 seconds

Add this to Claude Desktop or Cursor MCP settings:

```json
{"mcpServers":{"craftpodium-tools":{"command":"npx","args":["-y","@craftpodium/mcp-tools"]}}}
```

No API key is required and payloads are not stored. The server provides deterministic finance, validation, document, conversion, and accessibility utilities for Claude, Cursor, Windsurf, and other MCP clients.

```bash
npm install && npm run build
craftpodium-mcp                 # stdio
craftpodium-mcp --http --port 3100 --host 127.0.0.1
```

Configure the command as `@craftpodium/mcp-tools` in Claude Desktop, Cursor, Windsurf, or ChatGPT. See [Craft Podium MCP](https://craftpodium.com/en/mcp/) and [Invoice Audit](https://craftpodium.com/en/tools/invoice-audit/).

MIT License.

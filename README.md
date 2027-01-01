# Craft Podium MCP Tools

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-signmark-craftpodium-mcp-a9dbe8eb/badge.svg)](https://www.tensorblock.co/mcp/servers/github-signmark-craftpodium-mcp-a9dbe8eb)

[![Craft Podium MCP server](https://glama.ai/mcp/servers/signmark/craftpodium-mcp/badge)](https://glama.ai/mcp/servers/signmark/craftpodium-mcp)
[![M8ven Score](https://m8ven.ai/badge/mcp/signmark/craftpodium-mcp)](https://m8ven.ai/mcp/signmark/craftpodium-mcp?s=readme)

Fourteen tools for invoice checks, B2B documents, developer workflows, and YouTube 9:16 clipping. Connect an MCP client to the hosted remote endpoint (`https://mcp.craftpodium.com/mcp`) or run a local process over stdio or Streamable HTTP. No API key is required. The 12 core tools process inputs deterministically in memory with no outbound calls; `clips_create_job` and `clips_job_status` communicate with `https://clips.craftpodium.com`.

## Quick start

Requires Node.js 20 or later. Run directly from npm with `npx` (no clone needed):

```bash
npx -y craftpodium-mcp
```

Package on npm: [npmjs.com/package/craftpodium-mcp](https://www.npmjs.com/package/craftpodium-mcp)

### Claude Desktop and Cursor over stdio

Add the entry to Claude Desktop's `claude_desktop_config.json` or Cursor's `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "craftpodium-tools": {
      "command": "npx",
      "args": ["-y", "craftpodium-mcp"]
    }
  }
}
```

### Run from a local clone

```bash
git clone https://github.com/signmark/craftpodium-mcp.git
cd craftpodium-mcp
npm ci
npm run build
node dist/index.js
```

Or point `command` to `node` with `args: ["/absolute/path/to/craftpodium-mcp/dist/index.js"]`. See the [MCP guide to connecting local servers](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

### Streamable HTTP

```bash
npx -y craftpodium-mcp --http --port 3100
curl http://127.0.0.1:3100/health
```

Add the local endpoint to a client that supports Streamable HTTP. For Cursor, use this entry in `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "craftpodium-tools": {
      "url": "http://127.0.0.1:3100/mcp"
    }
  }
}
```

The HTTP server binds to `127.0.0.1` and accepts the matching `Host` authorities for `127.0.0.1` and `localhost`. If an `Origin` header is supplied, it must be a matching loopback origin. The endpoint is stateless and uses JSON responses for MCP requests. HTTP clients send JSON-RPC to `POST /mcp` with `Content-Type: application/json` and `Accept: application/json, text/event-stream`. There is no authentication. Run it on the same machine as your client. [Streamable HTTP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## Tools

`tools/list` describes each input with JSON Schema. Pass the fields directly in `tools/call` arguments. Results are returned in a JSON text content item.

| Tool | What it returns |
| --- | --- |
| `audit_invoice_lines` | Row calculations, subtotal and tax checks, duplicate entries and rate differences. |
| `validate_iban` | Normalized IBAN, structural checks and MOD-97 result. |
| `validate_tax_id` | Russian INN, OGRN and OGRNIP checksum results, KPP format and country-specific EU VAT formats. |
| `calculate_vat_and_margin` | VAT-inclusive or VAT-exclusive amounts, profit, margin, markup and break-even units. |
| `generate_invoice_document` | An invoice as HTML, Markdown and structured JSON. |
| `generate_nda_document` | An English or Russian NDA draft, with mutual or unilateral obligations and optional governing law, term and penalty. |
| `build_payment_qr_payload` | Text to encode as an EPC SEPA or GOST R 56042-2014 payment QR code. |
| `explain_cron_schedule` | Next UTC occurrence times for numeric five-field cron expressions. |
| `json_to_typescript` | TypeScript declarations inferred from one JSON sample. |
| `diff_structured_csv` | Added and removed rows, plus changed fields when a unique key column is supplied. |
| `build_utm_url` | An HTTP or HTTPS campaign URL with encoded query parameters. |
| `check_wcag_contrast` | Contrast ratio with AA and AAA thresholds for normal and large text. |
| `clips_create_job` | Create a vertical 9:16 clipping job on clips.craftpodium.com from a YouTube URL. |
| `clips_job_status` | Check the processing phase, clips and outputs of a clips.craftpodium.com job. |

### Tool details

- The argument limit is 200,000 UTF-8 bytes of compact JSON per call. HTTP requests and stdio messages allow a small envelope for MCP framing. Deeper or overly complex inputs and oversized fields are rejected.
- Use decimal strings for money and quantities, such as `"122.00"`. Money uses integer cents with half-up line rounding. Set `taxRate` to check a single stated rate. Provide one `invoiceNumbers` entry per document to detect duplicate numbers in a batch. For older clients, repeated per-line `invoiceNo` values are treated as duplicate records when `invoiceNumbers` is absent.
- `totalDiscrepancy` sums absolute monetary differences per finding. Independent checks can flag the same dollars, so use the breakdown to investigate the total. Duplicate numbers without amounts are counted but have no monetary delta.
- Tax identifiers are checked offline. EU VAT checks cover national formats without VIES registration lookup. The comparison and document tools use only the supplied data. Review draft agreements before signing. [European Commission guide to VAT identification numbers](https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/vat-identification-numbers_en)
- For SEPA or GOST, use `scheme: "sepa"` or `scheme: "ru"`. GOST needs the bank name, nine-digit BIC and correspondent account. SEPA needs the BIC when the transaction involves a payment provider outside the EEA. The tool enforces this for a non-EEA beneficiary and accepts a BIC when the payer's provider requires it. [EPC SEPA QR guidelines](https://www.europeanpaymentscouncil.eu/sites/default/files/kb/file/2024-03/EPC069-12%20v3.1%20Quick%20Response%20Code%20-%20Guidelines%20to%20Enable%20the%20Data%20Capture%20for%20the%20Initiation%20of%20an%20SCT.pdf)
- For repeatable cron results pass an ISO timestamp in `from`. The search starts strictly after that time and scans up to eight years. CSV comparison reads quoted values and CRLF or LF records. Both tables must have the same columns.

See the [Craft Podium MCP](https://craftpodium.com/en/mcp/) project page and the browser-based [Invoice & 3PL PDF Audit](https://craftpodium.com/en/tools/invoice-audit/).

## Verify and package

```bash
npm run build
npm test
npm run e2e
node test/mutations.mjs
npm pack --dry-run
```

The end-to-end test launches real MCP clients over both transports. The mutation test edits and rebuilds temporary copies of the TypeScript source before checking that each regression fails its test. Generated files in `dist/` ship with the npm package and are ignored by Git.

MIT licensed. See [LICENSE](LICENSE).

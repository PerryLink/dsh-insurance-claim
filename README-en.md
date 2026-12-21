# dsh-insurance-claim

Arithmetic and consistency checker for medical-insurance settlement lists / DRG-DIP settlements, as a DeepSeek Harness plugin. MVP version **0.1.2** · Apache-2.0 · host-only · pure ESM JavaScript, no build step, zero runtime dependencies, no network, no disk writes.

> **Community plugin — not affiliated with DeepSeek.** DeepSeek and DeepSeek Harness are names of their respective owners.
>
> **It does not replace official medical-insurance settlement or DRG/DIP grouping.** It performs arithmetic and internal-consistency checks on the JSON passed by the caller. It does **not** group DRG/DIP, make clinical judgments, interpret local insurance policy, or constitute a settlement/legal/compliance conclusion. Official results and human review prevail.
>
> **Status (2026-12-19):** `npm test` **28/28 pass**; **no CLI** (no `bin/`, only the `insurance_claim_check` tool); temporary-profile install/uninstall smoke succeeded, but activation/invocation inside a running DSH profile is **unverified**; no icon/locale display metadata.

- Chinese README: [README.md](README.md)
- npm: [`dsh-insurance-claim@0.1.2`](https://www.npmjs.com/package/dsh-insurance-claim) — first published 2026-12-19 with a manual npm token (**no provenance / OIDC attestation**)
- GitHub: <https://github.com/PerryLink/dsh-insurance-claim>
- Verified against DeepSeek Harness `0.3.0-rc.4` (2026-12-18); see [Verification](#verification)

## What it is

One model-visible tool, `insurance_claim_check`, takes an inline medical-insurance settlement / DRG-DIP JSON (`claim`), and checks item arithmetic, subtotals/totals, optional `policy` fields and optional `drg` parameters. It returns:

- structured `findings` (`code`, `severity`, `message`, `expected`, `actual`, `difference`), `summary` and `clean`;
- by default a Chinese Markdown workpaper: item table, totals check, policy check (when present), DRG calculation (when present), findings list and disclaimer.

It does **not** read files or databases, use the network, call a model, write to disk or store patient information; it does not query DRG/DIP groupers or code catalogs, make clinical-reasonableness judgments, decide "violation/compliance/fraud", validate invoices/fee catalogs/pricing policy, or compare multiple periods or duplicate claims.

## Install

```sh
# npm channel (0.1.2)
dsh plugin --profile web add dsh-insurance-claim

# local tarball channel
npm pack
dsh plugin --profile web add ./dsh-insurance-claim-0.1.1.tgz
```

The bundle declares `dsh: { manifestVersion: 1, bundle: { patch: "./cordis.patch.yml" } }`; the patch inserts one host row `id/name: dsh-insurance-claim` with default `tolerance: 0.01`. No client/UI entry, no icon/locale metadata (the plugin list falls back to package name/description/default icon; appearance unverified), no exported `Config` schema — the config is validated manually in `apply(ctx, config)` and invalid values fail activation.

2026-12-19: temporary-profile install/uninstall smoke (`dsh plugin --profile smoke add ./dsh-insurance-claim-0.1.1.tgz`) and `dsh --profile smoke --dump-config` composition on DSH `0.3.0-rc.4` succeeded.

## Tool `insurance_claim_check`

| Parameter | Type | Required | Description |
|---|---|---|---|
| `claim` | object | yes | JSON object, schema below. |
| `tolerance` | number | no | Absolute amount tolerance (CNY); default from config (`0.01`); must be a finite number ≥ 0; `0` is allowed. |
| `format` | `markdown` \| `json` | no | Default `markdown` returns `markdown`; `json` omits it. Structured fields are returned in both formats. |

The tool never throws: validation failures return `{ "ok": false, "error": "..." }`; `render` outputs `insurance_claim_check 失败：<error>`. Config: `tolerance` (default `0.01`), validated on activation.

### Input schema (`claim`)

```jsonc
{
  "claimId": "CLM-2026-11-001",           // optional string
  "period": "2026-11",                    // optional string
  "patient": { "maskedId": "P-****-001" }, // optional; only maskedId is read
  "drg": {                                // optional
    "groupCode": "AB12-34",               // optional string
    "weight": 1.2,                        // optional finite number
    "rate": 1000,                         // optional finite number (CNY)
    "coefficient": 1                      // optional finite number; default 1
  },
  "items": [                              // required array; may be []
    { "code": "A01", "name": "blood test", "category": "lab",
      "quantity": 2, "unitPrice": 10, "amount": 20 }
  ],
  "totals": {                             // required; all four finite numbers
    "itemsTotal": 320, "fundPayment": 240, "selfPay": 80, "total": 320
  },
  "policy": {                             // optional
    "deductible": 200,                    // optional, >= 0
    "reimbursementRate": 0.8,             // optional, 0–1 decimal (0.8 = 80%)
    "cap": 500                            // optional, >= 0
  }
}
```

Validation: `claim` must be an object; `items` must be an array (may be `[]`); `totals` must contain finite numbers for all four fields; each item needs a non-empty `code` (trimmed) and finite `quantity`/`unitPrice`/`amount`; `name`/`category` are optional strings. Numeric strings, booleans, `NaN` and `Infinity` are rejected. `null` for optional fields means "not provided"; strings are trimmed and empty strings are treated as absent. `policy.reimbursementRate` accepts only `0–1` (passing `80` is a validation error). Unknown fields are ignored and never echoed, including `patient` fields other than `maskedId`; `drg.weight`/`rate`/`coefficient` may be negative (warning path) but must be finite; a non-string `drg.groupCode` is a validation error.

### Finding codes

`severity` is `error` or `warning`. `clean = (summary.errors === 0 && summary.warnings === 0)`; any warning also makes `clean` false.

Comparison: `|actual - expected| <= tolerance + 1e-9` (the `1e-9` absorbs IEEE-754 noise); default tolerance `0.01` CNY; `difference = actual - expected`; reported numbers are rounded to 6 decimals (`-0` normalized to `0`). Output is deterministic (fixed ordering, no time/random/host state).

| code | severity | condition |
|---|---|---|
| `ITEM_AMOUNT_MISMATCH` | error | `\|amount - quantity × unitPrice\| > tolerance` |
| `ITEM_NEGATIVE` | warning | any of an item's `quantity`/`unitPrice`/`amount` < 0 (one per field) |
| `ITEM_ZERO_QUANTITY` | warning | `quantity === 0` |
| `ITEM_ZERO_AMOUNT` | warning | `amount === 0` |
| `ITEM_DUPLICATE` | warning | ≥ 2 items with the same trimmed `code`, `quantity` and `amount` (one per group) |
| `ITEMS_TOTAL_MISMATCH` | error | `\|totals.itemsTotal - Σ items[].amount\| > tolerance` |
| `TOTAL_MISMATCH` | error | `\|totals.total - (totals.fundPayment + totals.selfPay)\| > tolerance` |
| `FUND_PAYMENT_NEGATIVE` | error | `totals.fundPayment < 0` |
| `SELF_PAY_NEGATIVE` | error | `totals.selfPay < 0` |
| `POLICY_FUND_MISMATCH` | error | `\|totals.fundPayment - expectedFundPayment\| > tolerance` |
| `POLICY_INCOMPLETE` | warning | `policy` given but `deductible` and `reimbursementRate` are not both present |
| `POLICY_CAP_EXCEEDED` | warning | policy formula incomplete, `cap` given, and `fundPayment - cap > tolerance` |
| `DRG_INCOMPLETE` | warning | at least one of `drg.weight`/`rate`/`coefficient` given without both `weight` and `rate` |
| `DRG_NEGATIVE` | warning | any of `drg.weight`/`rate`/`coefficient` < 0 (one per field) |
| `GROUP_CODE_FORMAT` | warning | `drg.groupCode` non-empty and does not match the loose format heuristic |
| `DRG_FUND_PAYMENT_DIFF` | warning | `weight` and `rate` given (coefficient defaults to 1) and `\|totals.fundPayment - drgPayment\| > tolerance`; **hint only** |

Policy arithmetic template (not a medical-insurance policy interpretation), applied only when both `deductible` and `reimbursementRate` are given:

```text
expectedFundPayment = min( max(0, totals.itemsTotal - deductible) × reimbursementRate, cap )
```

`cap` omitted means no cap. Only `totals.fundPayment` is compared; `total` (which includes self-pay) is not. The formula uses the declared `totals.itemsTotal`, not a recomputed sum.

DRG/DIP reference (hint only, never an error, not a grouping result): when `weight` and `rate` are given, `drgPayment = weight × rate × coefficient` (coefficient defaults to 1). It is compared only with `totals.fundPayment` and flagged `DRG_FUND_PAYMENT_DIFF` on difference. `GROUP_CODE_FORMAT` uses `^[A-Za-z0-9]{1,16}([-_][A-Za-z0-9]{1,16}){0,3}$`, total length 2–40 and at least one digit; it is a heuristic, not an official encoding rule.

## Output

Success (`format=markdown`) returns `{ ok: true, claimId, findings, summary: {errors, warnings}, clean, markdown }`. `claimId` is `null` when absent/blank. Failure returns only `{ ok: false, error }`. The output JSON Schema uses only the DSH-supported subset (`type`, `properties`, `required`, `additionalProperties: false`, `items`, scalar `enum`, exact `oneOf`), with the full definition in [`index.js`](index.js) `OUTPUT_SCHEMA`.

The Markdown workpaper contains: header metadata; item table; totals check; policy check (if any); DRG calculation (if any); findings list (or a no-findings statement); disclaimer. Caller strings in table cells and metadata are Markdown-escaped (`|`, newlines, `<`/`>`/`&`); content is not truncated; no generation timestamp is included, keeping output deterministic.

## Privacy and de-identification (required reading)

- **No network, no files, no storage, no patient data retained, no telemetry:** the tool computes in memory on the passed `claim` JSON and returns only the tool result. Code imports no filesystem/HTTP/`fetch` modules (static assertions in tests).
- **De-identify before calling anyway:** tool arguments and results enter the DSH session record (persisted by the host), so do not put real names, national IDs, phone numbers, addresses or medical-record numbers in `claim`. `patient` should contain only `maskedId` (e.g. `P-****-001`); all other `patient` fields are ignored and not echoed.
- Do not put real patient names/identifiers into `code`, `name`, `category`, `claimId`, `period` or `drg.groupCode`, which are echoed into messages/workpapers.
- Unknown fields are ignored and not echoed (not a security boundary; still pass only what you need). The plugin is not a DLP/secret scanner. Persisting the workpaper is the caller's choice; apply appropriate storage/access controls.

## Security, permissions and telemetry

- **Capability surface:** host-only bundle with one model-visible tool. No client/UI entry, no CLI, no background/child process, no storage and no services. One config value (`tolerance`).
- **Files / network / model:** no filesystem, network or model access. Output is deterministic and stays in memory. The plugin imports no Node built-in modules.
- **Telemetry:** none; nothing is sent to PerryLink or any third party; no analytics or crash reporting.
- **Permissions:** the plugin requests no host permission service or capability. Tool invocation is subject to the host's tool policy/approval layer. No built-in access control or DLP.
- **Not official / not certified:** community plugin, **not** a DeepSeek official plugin, not reviewed, certified or audited by DeepSeek; it is not an official market listing and no such claim is made.
- **Supply chain:** Apache-2.0, zero runtime dependencies, no build step, no install scripts. The first npm publication (`0.1.2`) was made manually with an npm token, **no provenance**.

## Limits (MVP)

- **No DRG/DIP grouping, no clinical judgment**, no diagnosis/procedure/encoding reasonableness check, no medical-insurance/legal/compliance conclusion.
- **No policy interpretation:** `policy` is a generic arithmetic template; no catalog-in/out, class-B co-pay, hospital-level, insurance-type, deductible accumulation or cap semantics. `reimbursementRate` is 0–1 only.
- **DRG comparison is warning-only**; differences from local rules may be legitimate.
- **Group-code format is a loose heuristic** (no catalog/version/grouper lookup); false positives/negatives possible.
- **One claim at a time**; no multi-period, duplicate-claim, cross-claim or cross-patient comparison; no invoice/catalog/pricing/inventory data.
- **Absolute tolerance in CNY**, not relative; adjust `tolerance` for large/small amounts.
- **Floating point/display:** comparisons use absolute difference; report values round to 6 decimals. If intermediate arithmetic (multiplication, sum, `weight × rate × coefficient`) leaves the finite IEEE-754 range, the tool returns `{ ok: false, error: "... numeric overflow" }` instead of `Infinity`/`NaN`.
- **Empty `items`** is allowed, but all four `totals` are still required; empty items with `itemsTotal=0` can be clean.
- No unit/currency checks (all amounts assumed CNY); negative `itemsTotal`/`total` are not separately flagged.
- No CLI, no `ctx` service (one tool only), no history/audit storage, no icon/locale metadata.

## Verification

Tests (`npm test` = `node --test tests/*.test.mjs`), 2026-12-18, Node `v24.22.3`: **28/28 pass** (Node `v22.22.3` also 28/28 on 2026-12-14, covering both ends of `engines.node`). CI runs Node 22 and 24.

- `tests/claim.test.mjs`: clean output/workpaper determinism; amount, items-total and total-equation errors; tolerance defaults/overrides/boundaries/floating-point noise; negative fund/self-pay; policy matching/mismatch/cap/`max(0)`; policy incomplete and cap hints; DRG matching/default coefficient/difference-hint/only-vs-fundPayment; DRG incomplete/negative; group-code format; duplicate items; negatives/zeros; empty items; missing/non-number validation; optional `null`/unknown-field privacy; Markdown escaping; extreme values/overflow; fixed finding order.
- `tests/plugin.test.mjs`: manifest/patch/layout/zero dependencies; README claims; Cordis registration and cleanup, config validation; parameter/output schema against the DSH subset and representative outputs; markdown/json execution; invalid input/parameter handling; no filesystem/network imports.
- 2026-12-18: DSH checkout (`dsh-v0.3.0-rc.4-258-g9e7a095561`) JSON-Schema subset validation of parameters/outputs and semver probing of `engines.dsh` (`0.3.0-rc.4`, `0.3.0`, `0.2.9`, `0.2.1` accepted; `0.4.0-0` rejected).
- 2026-12-19: npm first publication of `0.1.2`; temporary-profile install/uninstall smoke and `dsh --profile smoke --dump-config` composition on DSH `0.3.0-rc.4` succeeded.

**Unverified / not included:**

- Installation/activation inside a **running DSH profile**, Plugin Manager card/detail page, icon/locale (none provided) and HMR/restart behavior.
- Runtime on DSH versions other than `0.3.0-rc.4`; `engines.dsh: >=0.2.1-0 <0.4.0-0 || >=0.3.0-0 <0.4.0-0` is a declared range. 0.3.0 final not verified; plan-time latest was `0.3.0-rc.4`.
- Real hospital/settlement data; formulas are only the arithmetic checks in this README and are not official local policy; no comparison with any official grouper or settlement system.
- Complex `policy` features, multi-claim checks, external catalog validation, invoice/fee checks, attachment parsing.
- Performance benchmarks, extreme/long strings, non-UTF-8 input in the host.
- Windows/NFS or cross-Node byte differences of Markdown output.
- npm provenance.

## License

Apache-2.0 (see [LICENSE](LICENSE)). Community plugin, not affiliated with DeepSeek.

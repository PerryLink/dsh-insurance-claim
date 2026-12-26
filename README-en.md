# dsh-insurance-claim

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) [![DSH plugin](https://img.shields.io/badge/dsh--plugin-✅-green)](https://github.com/topics/dsh-plugin)

[中文](README.md)

Offline medical insurance settlement and DRG/DIP arithmetic consistency checker for DeepSeek Harness (DSH). Host-only pure JS with zero runtime dependencies, zero network calls, and zero disk writes; checks item amounts, totals, optional policy templates, and DRG parameter calculations, returning structured findings and a Markdown workpaper.

## Overview

`dsh-insurance-claim` registers a single tool, `insurance_claim_check`, performing deterministic in-memory arithmetic checks across 16 finding codes on a de-identified settlement JSON (`claim`). It verifies item math (`quantity × unitPrice = amount`), negatives/zeros/duplicates, item sum vs. `itemsTotal`, `total = fundPayment + selfPay`, optional generic `policy` formulas, and reference `drg` parameter calculations, outputting structured findings and a Chinese Markdown workpaper. It does not perform DRG/DIP grouping or clinical judgment and never replaces official payer systems.

## Quick Start

1. Install the plugin in your DSH profile:

```bash
dsh plugin --profile web add dsh-insurance-claim
```

2. Optionally adjust the default currency tolerance (`tolerance`, default `0.01`) in `cordis.patch.yml`.

3. Try in chat: `Run insurance_claim_check on this de-identified claim JSON (patient.maskedId only) and output a Markdown workpaper`, passing `claim` and optional `tolerance` / `format` (`"markdown"` or `"json"`).

## Core Capabilities

- **16 Deterministic Arithmetic & Consistency Checks**: Emits `error` and `warning` findings in fixed order for item amounts (`ITEM_AMOUNT_MISMATCH`), negatives/zeros/duplicates, item totals (`ITEMS_TOTAL_MISMATCH`), grand total composition (`TOTAL_MISMATCH`), and non-negative fund/self-pay checks.
- **Optional Generic Policy Template**: When both `policy.deductible` and `policy.reimbursementRate` (`0–1` decimal) are supplied, compares `min(max(0, itemsTotal - deductible) × reimbursementRate, cap)` against `totals.fundPayment`; flags incomplete policy inputs with warnings.
- **Reference DRG/DIP Parameter Check**: When `drg.weight` and `drg.rate` are supplied (`coefficient` defaults to `1`), computes `weight × rate × coefficient` and emits a non-blocking `DRG_FUND_PAYMENT_DIFF` warning if it differs from `fundPayment`, plus a heuristic `GROUP_CODE_FORMAT` check.
- **Deterministic Markdown Workpaper**: Escapes user-supplied strings for Markdown/HTML safety and omits timestamps or randomness so identical inputs produce byte-identical workpapers.
- **Zero-Dependency In-Memory Execution**: Imports no filesystem or network modules and returns `{ ok: false, error }` on invalid inputs without throwing.

## How It Works

`insurance_claim_check` strictly validates `claim` (`items[]` and all four `totals` fields required; rejects numeric strings, booleans, `NaN`/`Infinity`; ignores and never echoes unknown fields or patient fields beyond `maskedId`), evaluates all 16 checks with `|actual - expected| <= tolerance + 1e-9`, and returns `findings`, `summary`, `clean` (`errors === 0 && warnings === 0`), and the optional Markdown workpaper.

## Commands, Tools & UI

This plugin registers 1 host tool, with no CLI or custom Web UI:

| Tool | Purpose | Parameters |
| --- | --- | --- |
| `insurance_claim_check` | Run 16 arithmetic and consistency checks on a de-identified settlement JSON and render a workpaper | `claim` (required), `tolerance` (default `0.01`), `format` (`"markdown"` \| `"json"`) |

See [docs/configuration.md](docs/configuration.md) for the full input schema, all 16 check codes, and formulas.

## Configuration

Configure defaults in `cordis.patch.yml` (validated manually inside `apply(ctx, config)`; invalid values fail activation):

| Key | Default | Description |
| --- | --- | --- |
| `tolerance` | `0.01` | Default absolute amount tolerance (finite number ≥ `0`, `0` allowed) |

See [docs/configuration.md](docs/configuration.md) for full details.

## Security Boundaries, Permissions & Known Limitations

- **De-Identify Before Calling**: Although the plugin performs zero network calls, zero disk writes, and zero telemetry, tool inputs and outputs are persisted in DSH session history. Strip real names, national IDs, phone numbers, addresses, and medical record numbers, passing only `patient.maskedId`.
- **Arithmetic Hints Only**: Does not perform DRG/DIP grouping, interpret local insurance catalogs/rules, evaluate fraud/compliance, or replace official settlement systems and human review.
- **Scope Boundaries**: Single-claim scope only (no cross-period or cross-patient comparisons); absolute currency tolerance only; no standalone CLI, storage, or icon/locale metadata.

## Compatibility

<!-- automd:compat -->
Node >=24.9.0 <25 | DSH >=0.4.0-alpha.1 <0.5.0-0 | License: Apache-2.0
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm total downloads: **525** (2026-12-19 to 2026-12-21, [official API](https://api.npmjs.org/downloads/point/2026-12-19:2026-12-21/dsh-insurance-claim); raw npm count incl. CI/mirrors/bots)
<!-- /automd:npm-downloads -->

Pure ESM, zero runtime dependencies, no build step.

## Extensions & Advanced Usage

- **Embed Pure Check Logic**: Import directly from `dsh-insurance-claim/lib/claim.mjs` for internal de-identified QA scripts.
- **Healthcare QA Stack**: Pair with `dsh-medrec-qc` and `dsh-icd-rule-check` to validate clinical documentation and settlement arithmetic together.

## FAQ

**Should `policy.reimbursementRate` be `80` or `0.8`?**
Pass a `0–1` decimal (e.g. `0.8` for 80%); passing `80` returns a validation error to prevent 80× miscalculation.

**Why is a DRG calculation difference reported as a warning instead of an error?**
Local payer rules include non-covered items, caps, and co-sharing adjustments, so `DRG_FUND_PAYMENT_DIFF` is surfaced strictly as a review hint rather than an error.

**Does the plugin store patient records or send data over the network?**
No. It imports no filesystem or network modules and collects zero telemetry; still de-identify inputs before calling because DSH persists session transcripts.

## Ecosystem & Interoperability

`dsh-insurance-claim` is the settlement arithmetic checker in PerryLink's DSH healthcare QA suite, complementing `dsh-medrec-qc`, `dsh-icd-rule-check`, and `dsh-nurse-record-check`. Browse the full catalog in [docs/family.md](docs/family.md).

## Development & License

```bash
npm test
# or
node --test tests/*.test.mjs
```

Released under the [Apache-2.0](LICENSE) license. Community plugin, not affiliated with DeepSeek.

<!-- automd:footer -->

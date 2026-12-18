/**
 * dsh-insurance-claim — arithmetic and consistency checks for an insurance
 * settlement checklist (医保结算清单) / DRG-DIP claim JSON.
 *
 * Scope (MVP 0.1.0): strictly arithmetic and internal consistency of the JSON
 * passed in by the caller. It does NOT perform DRG/DIP grouping, clinical
 * judgement, coding-directory lookup or any insurance-policy interpretation,
 * and it never gives a settlement, legal or compliance conclusion. It does not
 * read files, write files, or use the network; the only processing is in-memory
 * over the supplied `claim` object.
 *
 * Every formula and threshold is documented in README.md. The check functions
 * are pure: the same input and tolerance always produce the same findings and
 * Markdown draft (no timestamps, randomness, or host state).
 */

export const VERSION = '0.1.1'
export const TOOL_NAME = 'insurance_claim_check'
export const DEFAULT_TOLERANCE = 0.01
export const FORMATS = Object.freeze(['markdown', 'json'])

export const SEVERITY = Object.freeze({
  ERROR: 'error',
  WARNING: 'warning',
})

/**
 * Finding codes. Severity, condition and expected/actual/difference semantics
 * are documented in README.md ("检查项与 finding 代码").
 */
export const FINDING_CODES = Object.freeze({
  ITEM_AMOUNT_MISMATCH: 'ITEM_AMOUNT_MISMATCH',
  ITEM_NEGATIVE: 'ITEM_NEGATIVE',
  ITEM_ZERO_QUANTITY: 'ITEM_ZERO_QUANTITY',
  ITEM_ZERO_AMOUNT: 'ITEM_ZERO_AMOUNT',
  ITEM_DUPLICATE: 'ITEM_DUPLICATE',
  ITEMS_TOTAL_MISMATCH: 'ITEMS_TOTAL_MISMATCH',
  TOTAL_MISMATCH: 'TOTAL_MISMATCH',
  FUND_PAYMENT_NEGATIVE: 'FUND_PAYMENT_NEGATIVE',
  SELF_PAY_NEGATIVE: 'SELF_PAY_NEGATIVE',
  POLICY_FUND_MISMATCH: 'POLICY_FUND_MISMATCH',
  POLICY_INCOMPLETE: 'POLICY_INCOMPLETE',
  POLICY_CAP_EXCEEDED: 'POLICY_CAP_EXCEEDED',
  DRG_INCOMPLETE: 'DRG_INCOMPLETE',
  DRG_NEGATIVE: 'DRG_NEGATIVE',
  GROUP_CODE_FORMAT: 'GROUP_CODE_FORMAT',
  DRG_FUND_PAYMENT_DIFF: 'DRG_FUND_PAYMENT_DIFF',
})

/**
 * Permissive "common DRG/DIP group-code shape" used only for a format warning.
 * It is intentionally not an official coding-directory check:
 *  - 2–40 characters;
 *  - ASCII letters/digits, optionally split by `-` or `_` (at most 3 separators);
 *  - at least one ASCII digit.
 * Examples that pass: `AB12-34`, `AA19`, `DRG-001`, `DIP_2026_01`.
 * Examples that warn: `分组一`, `AB 12`, `12/34`, `A`, `AB`.
 */
export const COMMON_GROUP_CODE = /^(?=.*[0-9])[A-Za-z0-9]{1,16}(?:[-_][A-Za-z0-9]{1,16}){0,3}$/

export const GROUP_CODE_EXPECTATION =
  '常见 DRG/DIP 分组编码形态（字母数字，可含 - 或 _ 分段，至少 2 位且含数字，如 AB12-34、AA19、DRG-001）'

export const POLICY_FORMULA_DESCRIPTION =
  'expectedFundPayment = min(max(0, totals.itemsTotal - deductible) × reimbursementRate, cap)'

export const DISCLAIMER =
  '免责声明：本底稿由 dsh-insurance-claim 自动生成，仅对传入 JSON 做算术与一致性核对；' +
  '不进行 DRG/DIP 分组，不做临床判断，不构成医保结算、法律或合规结论，' +
  '不替代官方医保结算系统、DRG/DIP 分组器及主管部门的结果。' +
  'policy 公式与 DRG 对照均为通用算术模板/提示，不表示对当地医保政策的解释。' +
  '请以官方结果和人工复核为准。'

const MONEY_FINDING_CODES = new Set([
  FINDING_CODES.ITEM_AMOUNT_MISMATCH,
  FINDING_CODES.ITEMS_TOTAL_MISMATCH,
  FINDING_CODES.TOTAL_MISMATCH,
  FINDING_CODES.FUND_PAYMENT_NEGATIVE,
  FINDING_CODES.SELF_PAY_NEGATIVE,
  FINDING_CODES.POLICY_FUND_MISMATCH,
  FINDING_CODES.POLICY_CAP_EXCEEDED,
  FINDING_CODES.DRG_FUND_PAYMENT_DIFF,
])

/** Input validation error. Callers can catch this; the tool maps it to `{ ok:false, error }`. */
export class ClaimInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ClaimInputError'
    this.code = 'INVALID_INPUT'
  }
}

// ---------------------------------------------------------------------------
// Small numeric / string helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeZero(value) {
  return Object.is(value, -0) ? 0 : value
}

/** Round to 6 decimal places (元 precision far below 0.01 tolerance); normalise -0 to 0. */
export function round6(value) {
  if (!Number.isFinite(value)) return 0
  // Above 1e15, 6-decimal rounding is meaningless and scaling by 1e6 could
  // overflow; keep the finite value as-is (lossless JSON still accepts it).
  if (Math.abs(value) >= 1e15) return normalizeZero(value)
  const scaled = Math.abs(value) * 1e6
  const rounded = Math.sign(value) * Math.round(scaled) / 1e6
  return normalizeZero(rounded === 0 ? 0 : rounded)
}

/** `|actual - expected| <= tolerance + 1e-9`; the 1e-9 only absorbs IEEE-754 noise. */
function withinTolerance(actual, expected, tolerance) {
  return Math.abs(actual - expected) <= tolerance + 1e-9
}

/**
 * Guard computed values against IEEE-754 overflow. Finite inputs can still
 * multiply/sum to Infinity (e.g. 1e308 × 10); throwing ClaimInputError keeps
 * the output lossless and turns the case into `{ ok:false, error }`.
 */
function finiteResult(value, label) {
  if (!Number.isFinite(value)) {
    throw new ClaimInputError(`${label} is too large to check safely (numeric overflow)`)
  }
  return value
}

function requiresNonNegative(value, path) {
  if (value < 0) {
    throw new ClaimInputError(`${path} must be a finite number >= 0`)
  }
}

function optionalString(object, key, path) {
  const value = object[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ClaimInputError(`${path}.${key} must be a string`)
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function requiredCode(object, key, path) {
  const value = object[key]
  if (value === undefined || value === null) throw new ClaimInputError(`${path}.${key} is required`)
  if (typeof value !== 'string') throw new ClaimInputError(`${path}.${key} must be a non-empty string`)
  const trimmed = value.trim()
  if (trimmed === '') throw new ClaimInputError(`${path}.${key} must be a non-empty string`)
  return trimmed
}

function optionalNumber(object, key, path) {
  const value = object[key]
  if (value === undefined || value === null) return null
  if (!isFiniteNumber(value)) throw new ClaimInputError(`${path}.${key} must be a finite number`)
  return normalizeZero(value)
}

function requiredNumber(object, key, path) {
  const value = object[key]
  if (value === undefined || value === null) throw new ClaimInputError(`${path}.${key} is required`)
  if (!isFiniteNumber(value)) throw new ClaimInputError(`${path}.${key} must be a finite number`)
  return normalizeZero(value)
}

/**
 * Format a number deterministically: integers keep `minDecimals` zeros; other
 * values use at most 6 decimals with trailing zeros stripped down to
 * `minDecimals`. No locale separators.
 */
export function formatNumber(value, minDecimals = 0) {
  const rounded = round6(value)
  if (Number.isInteger(rounded)) return rounded.toFixed(minDecimals)
  const trimmed = rounded.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  const decimals = trimmed.includes('.') ? trimmed.split('.')[1].length : 0
  return decimals < minDecimals ? rounded.toFixed(minDecimals) : trimmed
}

function fmtMoney(value) {
  return formatNumber(value, 2)
}

function fmtNumber(value) {
  return formatNumber(value, 0)
}

function fmtSigned(value, formatter) {
  const rounded = round6(value)
  if (rounded === 0) return formatter(0)
  return `${rounded > 0 ? '+' : '-'}${formatter(Math.abs(rounded))}`
}

function fmtSignedMoney(value) {
  return fmtSigned(value, fmtMoney)
}

function fmtSignedNumber(value) {
  return fmtSigned(value, fmtNumber)
}

/** Escape one Markdown table cell: HTML entities, pipes and line breaks. */
function mdCell(value) {
  return String(value)
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .trim()
}

/** Whether a non-empty group code has a common DRG/DIP-like shape (format hint only). */
export function isCommonGroupCode(code) {
  if (typeof code !== 'string') return false
  const trimmed = code.trim()
  return trimmed.length >= 2 && trimmed.length <= 40 && COMMON_GROUP_CODE.test(trimmed)
}

// ---------------------------------------------------------------------------
// Input validation / normalisation
// ---------------------------------------------------------------------------

function validateItems(raw) {
  if (raw === undefined) throw new ClaimInputError('items is required (use [] when empty)')
  if (!Array.isArray(raw)) throw new ClaimInputError('items must be an array (use [] when empty)')
  return raw.map((item, index) => {
    const path = `items[${index}]`
    if (!isPlainObject(item)) throw new ClaimInputError(`${path} must be a JSON object`)
    return {
      code: requiredCode(item, 'code', path),
      name: optionalString(item, 'name', path),
      category: optionalString(item, 'category', path),
      quantity: requiredNumber(item, 'quantity', path),
      unitPrice: requiredNumber(item, 'unitPrice', path),
      amount: requiredNumber(item, 'amount', path),
    }
  })
}

function validateTotals(raw) {
  if (raw === undefined || raw === null) throw new ClaimInputError('totals is required')
  if (!isPlainObject(raw)) throw new ClaimInputError('totals must be a JSON object')
  return {
    itemsTotal: requiredNumber(raw, 'itemsTotal', 'totals'),
    fundPayment: requiredNumber(raw, 'fundPayment', 'totals'),
    selfPay: requiredNumber(raw, 'selfPay', 'totals'),
    total: requiredNumber(raw, 'total', 'totals'),
  }
}

function validatePatient(raw) {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) throw new ClaimInputError('patient must be a JSON object')
  // Only `maskedId` is read; any other patient field is ignored and never echoed.
  const maskedId = optionalString(raw, 'maskedId', 'patient')
  return maskedId === null ? null : { maskedId }
}

function validateDrg(raw) {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) throw new ClaimInputError('drg must be a JSON object')
  const drg = {
    groupCode: optionalString(raw, 'groupCode', 'drg'),
    weight: optionalNumber(raw, 'weight', 'drg'),
    rate: optionalNumber(raw, 'rate', 'drg'),
    coefficient: optionalNumber(raw, 'coefficient', 'drg'),
  }
  if (drg.groupCode === null && drg.weight === null && drg.rate === null && drg.coefficient === null) return null
  return drg
}

function validatePolicy(raw) {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) throw new ClaimInputError('policy must be a JSON object')
  const deductible = optionalNumber(raw, 'deductible', 'policy')
  const reimbursementRate = optionalNumber(raw, 'reimbursementRate', 'policy')
  const cap = optionalNumber(raw, 'cap', 'policy')
  if (deductible !== null) requiresNonNegative(deductible, 'policy.deductible')
  if (reimbursementRate !== null && (reimbursementRate < 0 || reimbursementRate > 1)) {
    throw new ClaimInputError(
      'policy.reimbursementRate must be a finite number between 0 and 1 (decimal ratio, e.g. 0.8 for 80%)',
    )
  }
  if (cap !== null) requiresNonNegative(cap, 'policy.cap')
  if (deductible === null && reimbursementRate === null && cap === null) return null
  return { deductible, reimbursementRate, cap }
}

/**
 * Validate and normalise an input claim. Throws {@link ClaimInputError} with a
 * message naming the offending field; never echoes unknown/ignored fields.
 *
 * Optional fields accept `null` as "not provided". `items` must be an array
 * (it may be `[]`). `totals` must contain all four finite numeric fields.
 */
export function validateClaimInput(raw) {
  if (raw === undefined) throw new ClaimInputError('claim is required')
  if (!isPlainObject(raw)) throw new ClaimInputError('claim must be a JSON object')
  return {
    claimId: optionalString(raw, 'claimId', 'claim'),
    period: optionalString(raw, 'period', 'claim'),
    patient: validatePatient(raw.patient),
    drg: validateDrg(raw.drg),
    items: validateItems(raw.items),
    totals: validateTotals(raw.totals),
    policy: validatePolicy(raw.policy),
  }
}

/** Resolve a tolerance value: finite number >= 0; `undefined`/`null` -> default 0.01. */
export function resolveTolerance(value = undefined) {
  const candidate = value === undefined || value === null ? DEFAULT_TOLERANCE : value
  if (!isFiniteNumber(candidate) || candidate < 0) {
    throw new ClaimInputError('tolerance must be a finite number >= 0 (unit: 元)')
  }
  return normalizeZero(candidate)
}

/** Resolve a format value: `markdown` (default) or `json`. */
export function resolveFormat(value = undefined) {
  const candidate = value === undefined || value === null ? 'markdown' : value
  if (candidate !== 'markdown' && candidate !== 'json') {
    throw new ClaimInputError('format must be "markdown" or "json"')
  }
  return candidate
}

/** Normalise an arbitrary thrown value into a single-line tool error string. */
export function errorMessage(error) {
  const text = error instanceof Error ? error.message : String(error)
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine === '' ? 'unknown error' : singleLine.slice(0, 500)
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

function normalizeFindingValue(value) {
  return typeof value === 'number' ? round6(value) : value
}

function makeFinding(code, severity, message, expected = null, actual = null, difference = null) {
  return {
    code,
    severity,
    message,
    expected: normalizeFindingValue(expected),
    actual: normalizeFindingValue(actual),
    difference: typeof difference === 'number' ? round6(difference) : difference,
  }
}

function presentFieldList(entries) {
  return entries.filter(([, value]) => value !== null).map(([name]) => name)
}

// ---------------------------------------------------------------------------
// Analysis: every deterministic check
// ---------------------------------------------------------------------------

/**
 * Run all checks and return both the public fields and internal `computed`
 * details used by the Markdown renderer. Throws {@link ClaimInputError} on
 * invalid input/tolerance. Pure and deterministic.
 */
export function analyzeClaim(rawClaim, options = {}) {
  const tolerance = resolveTolerance(options.tolerance)
  const claim = validateClaimInput(rawClaim)
  const { items, totals, policy, drg } = claim
  const findings = []

  const push = (code, severity, message, expected = null, actual = null, difference = null) => {
    findings.push(makeFinding(code, severity, message, expected, actual, difference))
  }
  const toleranceText = fmtNumber(tolerance)

  // --- 1. Per-item checks (index order) -----------------------------------
  let itemsSumRaw = 0
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const label = `项目 #${index + 1}（${item.code}）`
    const expectedRaw = finiteResult(item.quantity * item.unitPrice, `items[${index}].quantity × unitPrice`)
    itemsSumRaw = finiteResult(itemsSumRaw + item.amount, 'sum of item amounts')

    if (!withinTolerance(item.amount, expectedRaw, tolerance)) {
      const difference = round6(finiteResult(item.amount - expectedRaw, `items[${index}] amount difference`))
      push(
        FINDING_CODES.ITEM_AMOUNT_MISMATCH,
        SEVERITY.ERROR,
        `${label}金额与 数量×单价 不一致：申报 ${fmtMoney(item.amount)} 元，` +
          `重算 ${fmtNumber(item.quantity)} × ${fmtMoney(item.unitPrice)} = ${fmtMoney(expectedRaw)} 元，` +
          `差额 ${fmtSignedMoney(difference)} 元（容差 ${toleranceText} 元）`,
        expectedRaw,
        item.amount,
        difference,
      )
    }

    for (const field of ['quantity', 'unitPrice', 'amount']) {
      const value = item[field]
      if (value < 0) {
        push(
          FINDING_CODES.ITEM_NEGATIVE,
          SEVERITY.WARNING,
          `${label}的 ${field} 为负数：${fmtNumber(value)}（要求 ≥ 0）`,
          0,
          value,
          value,
        )
      }
    }

    if (item.quantity === 0) {
      push(FINDING_CODES.ITEM_ZERO_QUANTITY, SEVERITY.WARNING, `${label}数量为 0`, null, 0, null)
    }
    if (item.amount === 0) {
      push(FINDING_CODES.ITEM_ZERO_AMOUNT, SEVERITY.WARNING, `${label}金额为 0`, null, 0, null)
    }
  }

  // --- 2. Duplicate items: same code, quantity and amount ------------------
  const duplicateGroups = new Map()
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const key = JSON.stringify([item.code, item.quantity, item.amount])
    const group = duplicateGroups.get(key)
    if (group === undefined) duplicateGroups.set(key, { first: item, positions: [index + 1] })
    else group.positions.push(index + 1)
  }
  for (const group of duplicateGroups.values()) {
    if (group.positions.length < 2) continue
    const positions = group.positions.map((position) => `#${position}`).join('、')
    push(
      FINDING_CODES.ITEM_DUPLICATE,
      SEVERITY.WARNING,
      `${positions} 重复：code=${group.first.code}、quantity=${fmtNumber(group.first.quantity)}、` +
        `amount=${fmtMoney(group.first.amount)}（同 code 且同 quantity/amount；请人工确认是否为重复计费或重复行）`,
      null,
      null,
      null,
    )
  }

  // --- 3. totals.itemsTotal vs sum of item amounts --------------------------
  const itemsTotalRawDifference = finiteResult(totals.itemsTotal - itemsSumRaw, 'totals.itemsTotal difference')
  const itemsTotalMatches = Math.abs(itemsTotalRawDifference) <= tolerance + 1e-9
  const itemsTotalDifference = round6(itemsTotalRawDifference)
  if (!itemsTotalMatches) {
    push(
      FINDING_CODES.ITEMS_TOTAL_MISMATCH,
      SEVERITY.ERROR,
      `items 金额合计 ${fmtMoney(itemsSumRaw)} 元（Σ items[].amount）与 totals.itemsTotal ${fmtMoney(totals.itemsTotal)} 元不一致，` +
        `差额 ${fmtSignedMoney(itemsTotalDifference)} 元（容差 ${toleranceText} 元）`,
      itemsSumRaw,
      totals.itemsTotal,
      itemsTotalDifference,
    )
  }

  // --- 4. totals.total vs fundPayment + selfPay ------------------------------
  const expectedTotalRaw = finiteResult(totals.fundPayment + totals.selfPay, 'totals.fundPayment + totals.selfPay')
  const totalRawDifference = finiteResult(totals.total - expectedTotalRaw, 'totals.total difference')
  const totalMatches = Math.abs(totalRawDifference) <= tolerance + 1e-9
  const totalDifference = round6(totalRawDifference)
  if (!totalMatches) {
    push(
      FINDING_CODES.TOTAL_MISMATCH,
      SEVERITY.ERROR,
      `totals.total ${fmtMoney(totals.total)} 元与 totals.fundPayment + totals.selfPay = ` +
        `${fmtMoney(totals.fundPayment)} + ${fmtMoney(totals.selfPay)} = ${fmtMoney(expectedTotalRaw)} 元不一致，` +
        `差额 ${fmtSignedMoney(totalDifference)} 元（容差 ${toleranceText} 元）`,
      expectedTotalRaw,
      totals.total,
      totalDifference,
    )
  }

  // --- 5. fundPayment / selfPay non-negative --------------------------------
  if (totals.fundPayment < 0) {
    push(
      FINDING_CODES.FUND_PAYMENT_NEGATIVE,
      SEVERITY.ERROR,
      `totals.fundPayment 为负数：${fmtMoney(totals.fundPayment)} 元（要求 ≥ 0）`,
      0,
      totals.fundPayment,
      totals.fundPayment,
    )
  }
  if (totals.selfPay < 0) {
    push(
      FINDING_CODES.SELF_PAY_NEGATIVE,
      SEVERITY.ERROR,
      `totals.selfPay 为负数：${fmtMoney(totals.selfPay)} 元（要求 ≥ 0）`,
      0,
      totals.selfPay,
      totals.selfPay,
    )
  }

  // --- 6. Optional policy arithmetic (generic template; see README) --------
  let policyComputed = null
  if (policy !== null) {
    const hasDeductible = policy.deductible !== null
    const hasRate = policy.reimbursementRate !== null
    const hasCap = policy.cap !== null
    const complete = hasDeductible && hasRate
    const present = presentFieldList([
      ['deductible', policy.deductible],
      ['reimbursementRate', policy.reimbursementRate],
      ['cap', policy.cap],
    ])

    let expected = null
    let fundDifference = null
    let fundMatches = null

    if (complete) {
      const base = finiteResult(
        Math.max(0, totals.itemsTotal - policy.deductible) * policy.reimbursementRate,
        'policy expected fund payment',
      )
      expected = hasCap ? Math.min(base, policy.cap) : base
      const fundRawDifference = finiteResult(totals.fundPayment - expected, 'policy fundPayment difference')
      fundDifference = round6(fundRawDifference)
      fundMatches = Math.abs(fundRawDifference) <= tolerance + 1e-9
      if (!fundMatches) {
        const formula = hasCap
          ? `min(max(0, totals.itemsTotal - deductible) × reimbursementRate, cap) = ` +
            `min(max(0, ${fmtMoney(totals.itemsTotal)} - ${fmtMoney(policy.deductible)}) × ` +
            `${fmtNumber(policy.reimbursementRate)}, ${fmtMoney(policy.cap)})`
          : `max(0, totals.itemsTotal - deductible) × reimbursementRate = ` +
            `max(0, ${fmtMoney(totals.itemsTotal)} - ${fmtMoney(policy.deductible)}) × ` +
            `${fmtNumber(policy.reimbursementRate)}`
        push(
          FINDING_CODES.POLICY_FUND_MISMATCH,
          SEVERITY.ERROR,
          `按 policy 公式 ${formula} = ${fmtMoney(expected)} 元测算基金支付，与 totals.fundPayment ` +
            `${fmtMoney(totals.fundPayment)} 元不一致，差额 ${fmtSignedMoney(fundDifference)} 元` +
            `（容差 ${toleranceText} 元）；该公式为通用算术模板，不对应具体医保政策`,
          expected,
          totals.fundPayment,
          fundDifference,
        )
      }
    } else {
      push(
        FINDING_CODES.POLICY_INCOMPLETE,
        SEVERITY.WARNING,
        `policy 仅提供了 ${present.join('、')}，无法按 (itemsTotal - deductible) × reimbursementRate 核对基金支付；` +
          '需同时提供 deductible 与 reimbursementRate（cap 可选）',
        'deductible 与 reimbursementRate 同时提供（cap 可选）',
        `仅提供：${present.join('、')}`,
        null,
      )
      // Only subtract when fundPayment already exceeds cap: both sides are then
      // non-negative, so the difference cannot overflow (fundPayment is finite).
      if (hasCap && totals.fundPayment > policy.cap) {
        const capRawDifference = finiteResult(totals.fundPayment - policy.cap, 'policy cap difference')
        if (capRawDifference > tolerance + 1e-9) {
          const capDifference = round6(capRawDifference)
          push(
            FINDING_CODES.POLICY_CAP_EXCEEDED,
            SEVERITY.WARNING,
            `totals.fundPayment ${fmtMoney(totals.fundPayment)} 元超过 policy.cap ${fmtMoney(policy.cap)} 元` +
              `（超出 ${fmtMoney(capDifference)} 元）；policy 公式未完整提供，此处仅作上限提示`,
            policy.cap,
            totals.fundPayment,
            capDifference,
          )
        }
      }
    }

    policyComputed = {
      provided: true,
      deductible: policy.deductible,
      reimbursementRate: policy.reimbursementRate,
      cap: policy.cap,
      complete,
      expected: expected === null ? null : round6(expected),
      fundDifference,
      fundMatches,
    }
  }

  // --- 7. Optional DRG/DIP arithmetic (hint only; see README) ---------------
  let drgComputed = null
  if (drg !== null) {
    const hasWeight = drg.weight !== null
    const hasRate = drg.rate !== null
    const hasCoefficient = drg.coefficient !== null
    const complete = hasWeight && hasRate
    const coefficientUsed = complete ? (hasCoefficient ? drg.coefficient : 1) : null
    const numericPresent = presentFieldList([
      ['weight', drg.weight],
      ['rate', drg.rate],
      ['coefficient', drg.coefficient],
    ])

    if (drg.groupCode !== null && !isCommonGroupCode(drg.groupCode)) {
      push(
        FINDING_CODES.GROUP_CODE_FORMAT,
        SEVERITY.WARNING,
        `drg.groupCode "${drg.groupCode}" 不属于${GROUP_CODE_EXPECTATION}；仅作格式提示，不做编码目录校验或临床判定`,
        GROUP_CODE_EXPECTATION,
        drg.groupCode,
        null,
      )
    }

    let payment = null
    let fundDifference = null
    let fundMatches = null

    if (complete) {
      payment = finiteResult(
        drg.weight * drg.rate * coefficientUsed,
        'DRG payment weight × rate × coefficient',
      )
      const fundRawDifference = finiteResult(totals.fundPayment - payment, 'DRG fundPayment difference')
      fundDifference = round6(fundRawDifference)
      fundMatches = Math.abs(fundRawDifference) <= tolerance + 1e-9
    } else if (numericPresent.length > 0) {
      push(
        FINDING_CODES.DRG_INCOMPLETE,
        SEVERITY.WARNING,
        `drg 仅提供了 ${numericPresent.join('、')}，无法计算 drgPayment = weight × rate × coefficient；` +
          '需同时提供 weight 与 rate（coefficient 可选，缺省按 1）',
        'weight 与 rate 同时提供（coefficient 可选，缺省按 1）',
        `仅提供：${numericPresent.join('、')}`,
        null,
      )
    }

    for (const field of ['weight', 'rate', 'coefficient']) {
      const value = drg[field]
      if (value !== null && value < 0) {
        push(
          FINDING_CODES.DRG_NEGATIVE,
          SEVERITY.WARNING,
          `drg.${field} 为负数：${fmtNumber(value)}（要求 ≥ 0）`,
          0,
          value,
          value,
        )
      }
    }

    if (complete && !fundMatches) {
      push(
        FINDING_CODES.DRG_FUND_PAYMENT_DIFF,
        SEVERITY.WARNING,
        `DRG 测算值 weight × rate × coefficient = ${fmtNumber(drg.weight)} × ${fmtMoney(drg.rate)} × ` +
          `${fmtNumber(coefficientUsed)} = ${fmtMoney(payment)} 元，与 totals.fundPayment ` +
          `${fmtMoney(totals.fundPayment)} 元相差 ${fmtSignedMoney(fundDifference)} 元` +
          '（仅提示，不判错；DRG 测算不是分组结果，也不代表官方基金支付口径）',
        payment,
        totals.fundPayment,
        fundDifference,
      )
    }

    drgComputed = {
      provided: true,
      groupCode: drg.groupCode,
      weight: drg.weight,
      rate: drg.rate,
      coefficient: drg.coefficient,
      coefficientUsed,
      coefficientDefaulted: complete && !hasCoefficient,
      complete,
      payment: payment === null ? null : round6(payment),
      fundDifference,
      fundMatches,
    }
  }

  // --- Summary ---------------------------------------------------------------
  let errors = 0
  let warnings = 0
  for (const finding of findings) {
    if (finding.severity === SEVERITY.ERROR) errors += 1
    else warnings += 1
  }

  return {
    claim,
    tolerance,
    findings,
    summary: { errors, warnings },
    clean: errors === 0 && warnings === 0,
    computed: {
      itemsSum: round6(itemsSumRaw),
      itemsTotalDifference,
      itemsTotalMatches,
      totalFromParts: round6(expectedTotalRaw),
      totalDifference,
      totalMatches,
      policy: policyComputed,
      drg: drgComputed,
    },
  }
}

// ---------------------------------------------------------------------------
// Markdown draft ("核对底稿")
// ---------------------------------------------------------------------------

function formatFindingCell(finding, field) {
  const value = finding[field]
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return mdCell(value)
  const isMoney = MONEY_FINDING_CODES.has(finding.code)
  if (field === 'difference') return isMoney ? fmtSignedMoney(value) : fmtSignedNumber(value)
  return isMoney ? fmtMoney(value) : fmtNumber(value)
}

function renderPolicySection(analysis) {
  const { claim, computed } = analysis
  const policy = computed.policy
  if (policy === null) return []
  const totals = claim.totals
  const lines = []
  lines.push('## 政策字段核对（如有）')
  lines.push('')
  lines.push(
    `- 公式（通用算术模板，不代表对当地医保政策的解释）：\`${POLICY_FORMULA_DESCRIPTION}\`（未提供 \`cap\` 时不封顶）；` +
      '`max(0, …)` 表示 itemsTotal 低于 deductible 时按 0 计。',
  )
  lines.push(
    `- 参数：deductible=${policy.deductible === null ? '未提供' : `${fmtMoney(policy.deductible)} 元`}；` +
      `reimbursementRate=${policy.reimbursementRate === null ? '未提供' : fmtNumber(policy.reimbursementRate)}；` +
      `cap=${policy.cap === null ? '未提供' : `${fmtMoney(policy.cap)} 元`}`,
  )
  if (policy.complete) {
    const capNote = policy.cap === null ? '（未提供 cap，不封顶）' : '（已应用 cap 上限）'
    const substitution = policy.cap === null
      ? `max(0, ${fmtMoney(totals.itemsTotal)} - ${fmtMoney(policy.deductible)}) × ` +
        `${fmtNumber(policy.reimbursementRate)} = ${fmtMoney(policy.expected)} 元`
      : `min(max(0, ${fmtMoney(totals.itemsTotal)} - ${fmtMoney(policy.deductible)}) × ` +
        `${fmtNumber(policy.reimbursementRate)}, ${fmtMoney(policy.cap)}) = ${fmtMoney(policy.expected)} 元`
    lines.push(
      `- 测算基金支付：${substitution}${capNote}；totals.fundPayment：${fmtMoney(totals.fundPayment)} 元；` +
        `差额（fundPayment - 测算值）：${fmtSignedMoney(policy.fundDifference)} 元 → ` +
        `${policy.fundMatches ? '一致' : '不一致（error，见差异清单）'}`,
    )
  } else {
    const present = presentFieldList([
      ['deductible', policy.deductible],
      ['reimbursementRate', policy.reimbursementRate],
      ['cap', policy.cap],
    ])
    lines.push(
      `- 参数不完整（仅提供 ${present.join('、')}），未应用公式；相关提示见差异清单 POLICY_INCOMPLETE / POLICY_CAP_EXCEEDED。`,
    )
  }
  lines.push('')
  return lines
}

function renderDrgSection(analysis) {
  const { claim, computed } = analysis
  const drg = computed.drg
  if (drg === null) return []
  const totals = claim.totals
  const lines = []
  let coefficientText
  if (drg.coefficient !== null) coefficientText = fmtNumber(drg.coefficient)
  else if (drg.complete) coefficientText = '1（未提供，按 1 计）'
  else coefficientText = '（未提供；计算时缺省按 1）'

  lines.push('## DRG/DIP 测算（如有）')
  lines.push('')
  lines.push(
    '> 仅按 `weight × rate × coefficient` 做算术测算，并与 `totals.fundPayment` 做参考对照（warning 级提示）；' +
      '不是 DRG/DIP 分组结果，也不代表官方基金支付口径，不构成结算结论。',
  )
  lines.push('')
  lines.push('| 项目 | 值 |')
  lines.push('|---|---|')
  lines.push(`| 分组编码 groupCode | ${drg.groupCode === null ? '（未提供）' : mdCell(drg.groupCode)} |`)
  lines.push(`| 权重 weight | ${drg.weight === null ? '（未提供）' : fmtNumber(drg.weight)} |`)
  lines.push(`| 费率 rate | ${drg.rate === null ? '（未提供）' : fmtMoney(drg.rate)} |`)
  lines.push(`| 系数 coefficient | ${coefficientText} |`)
  if (drg.complete) {
    lines.push(`| DRG 测算值 drgPayment = weight × rate × coefficient | ${fmtMoney(drg.payment)} |`)
    lines.push(`| totals.fundPayment | ${fmtMoney(totals.fundPayment)} |`)
    lines.push(`| 差额（fundPayment - drgPayment） | ${fmtSignedMoney(drg.fundDifference)} |`)
    lines.push(`| 参考对照结果 | ${drg.fundMatches ? '一致（仅提示，不判错）' : '不一致（仅提示，不判错）'} |`)
  } else {
    lines.push('| DRG 测算值 drgPayment | 未计算（需同时提供 weight 与 rate） |')
  }
  lines.push('')
  lines.push(
    '- 说明：`totals.total` 含个人自付，不与 `drgPayment` 直接对照；`fundPayment` 与 `drgPayment` 的差异仅输出 warning 供人工复核，不判错。',
  )
  lines.push('')
  return lines
}

/**
 * Render the deterministic review draft (核对底稿) from an analysis object.
 * Contains: metadata + result, item table, totals table, optional policy
 * section, optional DRG section, findings list and disclaimer.
 */
export function renderMarkdown(analysis) {
  const { claim, tolerance, findings, summary, clean, computed } = analysis
  const totals = claim.totals
  const lines = []

  lines.push('# 医保结算清单核对底稿')
  lines.push('')
  lines.push('> 本底稿仅做算术与一致性核对，不进行 DRG/DIP 分组、不做临床判断，不构成医保结算或法律结论；请以官方结算与分组结果为准。')
  lines.push('')
  const patientText = claim.patient?.maskedId == null ? '（未提供）' : mdCell(claim.patient.maskedId)
  lines.push(`- 清单编号：${claim.claimId === null ? '（未提供）' : mdCell(claim.claimId)}`)
  lines.push(`- 期间：${claim.period === null ? '（未提供）' : mdCell(claim.period)}`)
  lines.push(`- 患者标识（脱敏）：${patientText}`)
  lines.push(`- 项目数：${claim.items.length}`)
  lines.push(`- 容差：${fmtNumber(tolerance)} 元`)
  lines.push(`- 核对结果：错误 ${summary.errors} 条，警告 ${summary.warnings} 条；clean: ${clean ? 'true' : 'false'}`)
  lines.push('')

  // Items table
  lines.push('## 项目明细')
  lines.push('')
  if (claim.items.length === 0) {
    lines.push('（items 为空，无项目明细。）')
  } else {
    lines.push('| # | 编码 | 名称 | 类别 | 数量 | 单价(元) | 金额(元) | 计算金额(元) | 差额(元) |')
    lines.push('|---|---|---|---|---:|---:|---:|---:|---:|')
    claim.items.forEach((item, index) => {
      const expected = item.quantity * item.unitPrice
      lines.push(
        `| ${index + 1} | ${mdCell(item.code)} | ${mdCell(item.name ?? '-')} | ${mdCell(item.category ?? '-')} | ` +
          `${fmtNumber(item.quantity)} | ${fmtMoney(item.unitPrice)} | ${fmtMoney(item.amount)} | ` +
          `${fmtMoney(expected)} | ${fmtSignedMoney(item.amount - expected)} |`,
      )
    })
  }
  lines.push('')

  // Totals table
  lines.push('## 总额核对')
  lines.push('')
  lines.push('| 核对项 | 申报值(元) | 对照/重算值(元) | 差额(元) | 结果 |')
  lines.push('|---|---:|---:|---:|---|')
  lines.push(
    `| items 金额合计 → totals.itemsTotal | ${fmtMoney(totals.itemsTotal)} | ` +
      `Σ items = ${fmtMoney(computed.itemsSum)} | ${fmtSignedMoney(computed.itemsTotalDifference)} | ` +
      `${computed.itemsTotalMatches ? '一致' : '不一致'} |`,
  )
  lines.push(
    `| totals.total ← fundPayment + selfPay | ${fmtMoney(totals.total)} | ` +
      `${fmtMoney(totals.fundPayment)} + ${fmtMoney(totals.selfPay)} = ${fmtMoney(computed.totalFromParts)} | ` +
      `${fmtSignedMoney(computed.totalDifference)} | ${computed.totalMatches ? '一致' : '不一致'} |`,
  )
  lines.push(
    `| totals.fundPayment ≥ 0 | ${fmtMoney(totals.fundPayment)} | ≥ 0.00 | — | ` +
      `${totals.fundPayment >= 0 ? '通过' : '不通过'} |`,
  )
  lines.push(
    `| totals.selfPay ≥ 0 | ${fmtMoney(totals.selfPay)} | ≥ 0.00 | — | ` +
      `${totals.selfPay >= 0 ? '通过' : '不通过'} |`,
  )
  lines.push('')

  lines.push(...renderPolicySection(analysis))
  lines.push(...renderDrgSection(analysis))

  // Findings
  lines.push('## 差异清单')
  lines.push('')
  if (findings.length === 0) {
    lines.push('未发现错误或警告。')
  } else {
    lines.push('| # | 级别 | 代码 | 说明 | 期望 | 实际 | 差额 |')
    lines.push('|---|---|---|---|---|---|---|')
    findings.forEach((finding, index) => {
      lines.push(
        `| ${index + 1} | ${finding.severity} | ${mdCell(finding.code)} | ${mdCell(finding.message)} | ` +
          `${formatFindingCell(finding, 'expected')} | ${formatFindingCell(finding, 'actual')} | ` +
          `${formatFindingCell(finding, 'difference')} |`,
      )
    })
  }
  lines.push('')

  // Disclaimer
  lines.push('## 免责声明')
  lines.push('')
  lines.push(DISCLAIMER)
  lines.push('')
  lines.push('---')
  lines.push(
    `由 dsh-insurance-claim ${VERSION} 生成（\`${TOOL_NAME}\`）；不联网、不落盘、不保存患者信息。` +
      '请确保传入数据已脱敏；本插件与 DeepSeek 官方无关联。',
  )
  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------------------
// Public check API
// ---------------------------------------------------------------------------

/**
 * Check one claim and return the tool output object (throws ClaimInputError
 * on invalid input). `format: 'markdown'` (default) includes `markdown`;
 * `format: 'json'` omits it. Pure and deterministic.
 *
 * @param {unknown} rawClaim - claim JSON object (see README for the schema).
 * @param {{ tolerance?: number|null, format?: 'markdown'|'json'|null }} [options]
 */
export function checkClaim(rawClaim, options = {}) {
  const format = resolveFormat(options.format)
  const analysis = analyzeClaim(rawClaim, { tolerance: options.tolerance })
  const result = {
    ok: true,
    claimId: analysis.claim.claimId,
    findings: analysis.findings,
    summary: analysis.summary,
    clean: analysis.clean,
  }
  if (format === 'markdown') result.markdown = renderMarkdown(analysis)
  return result
}

/**
 * Never-throwing wrapper around {@link checkClaim}: invalid input/tolerance/
 * format returns `{ ok: false, error }` instead of throwing. Used by the tool
 * so malformed calls never escape to the host as exceptions.
 */
export function safeCheckClaim(rawClaim, options = {}) {
  try {
    return checkClaim(rawClaim, options)
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

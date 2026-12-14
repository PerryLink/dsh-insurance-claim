import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ClaimInputError,
  DEFAULT_TOLERANCE,
  DISCLAIMER,
  analyzeClaim,
  checkClaim,
  isCommonGroupCode,
  renderMarkdown,
  resolveFormat,
  resolveTolerance,
  safeCheckClaim,
  validateClaimInput,
} from '../lib/claim.mjs'

function claimFixture(overrides = {}) {
  return {
    claimId: 'CLM-2026-11-001',
    period: '2026-11',
    patient: { maskedId: 'P-****-001' },
    items: [
      { code: 'A01', name: '血常规', category: '检验', quantity: 2, unitPrice: 10, amount: 20 },
      { code: 'B02', name: 'CT 平扫', category: '检查', quantity: 1, unitPrice: 300, amount: 300 },
    ],
    totals: { itemsTotal: 320, fundPayment: 240, selfPay: 80, total: 320 },
    ...overrides,
  }
}

function codes(result) {
  return result.findings.map((finding) => finding.code)
}

function policyClaim(overrides = {}) {
  return claimFixture({
    items: [{ code: 'A01', quantity: 10, unitPrice: 100, amount: 1000 }],
    totals: { itemsTotal: 1000, fundPayment: 640, selfPay: 360, total: 1000 },
    policy: { deductible: 200, reimbursementRate: 0.8 },
    ...overrides,
  })
}

function drgClaim(overrides = {}) {
  return claimFixture({
    drg: { groupCode: 'AB12-34', weight: 1.2, rate: 1000, coefficient: 1 },
    items: [],
    totals: { itemsTotal: 0, fundPayment: 1200, selfPay: 0, total: 1200 },
    ...overrides,
  })
}

// ---------------------------------------------------------------------------
// Clean path and Markdown draft
// ---------------------------------------------------------------------------

test('valid claim is clean and renders a deterministic review draft', () => {
  const claim = claimFixture()
  const result = checkClaim(claim)
  assert.equal(result.ok, true)
  assert.equal(result.claimId, 'CLM-2026-11-001')
  assert.deepEqual(result.findings, [])
  assert.deepEqual(result.summary, { errors: 0, warnings: 0 })
  assert.equal(result.clean, true)
  assert.equal(typeof result.markdown, 'string')

  const md = result.markdown
  assert.match(md, /^# 医保结算清单核对底稿/)
  assert.match(md, /## 项目明细/)
  assert.ok(md.includes('| 1 | A01 | 血常规 | 检验 | 2 | 10.00 | 20.00 | 20.00 | 0.00 |'))
  assert.ok(md.includes('| 2 | B02 | CT 平扫 | 检查 | 1 | 300.00 | 300.00 | 300.00 | 0.00 |'))
  assert.match(md, /## 总额核对/)
  assert.ok(md.includes('| items 金额合计 → totals.itemsTotal | 320.00 | Σ items = 320.00 | 0.00 | 一致 |'))
  assert.ok(md.includes('| totals.total ← fundPayment + selfPay | 320.00 | 240.00 + 80.00 = 320.00 | 0.00 | 一致 |'))
  assert.ok(md.includes('| totals.fundPayment ≥ 0 | 240.00 | ≥ 0.00 | — | 通过 |'))
  assert.match(md, /## 差异清单\n\n未发现错误或警告。/)
  assert.match(md, /## 免责声明/)
  assert.ok(md.includes(DISCLAIMER))
  assert.match(md, /不构成医保结算/)
  assert.match(md, /不替代官方医保结算系统/)
  assert.equal(md.includes('## DRG/DIP 测算'), false)
  assert.equal(md.includes('## 政策字段核对'), false)

  // Deterministic: identical input -> identical JSON and Markdown; no clock/time.
  const again = checkClaim(claim)
  assert.deepEqual(again, result)
  assert.equal(again.markdown, md)
  const analysis = analyzeClaim(claim)
  assert.equal(renderMarkdown(analysis), md)

  // format=json omits markdown but keeps the structured fields.
  const jsonResult = checkClaim(claim, { format: 'json' })
  assert.equal('markdown' in jsonResult, false)
  assert.deepEqual(jsonResult, {
    ok: true,
    claimId: 'CLM-2026-11-001',
    findings: [],
    summary: { errors: 0, warnings: 0 },
    clean: true,
  })
  assert.equal(resolveFormat(undefined), 'markdown')
  assert.equal(resolveFormat(null), 'markdown')
  assert.equal(resolveFormat('json'), 'json')
  assert.throws(() => resolveFormat('yaml'), ClaimInputError)
})

// ---------------------------------------------------------------------------
// Calculation errors
// ---------------------------------------------------------------------------

test('item amount mismatch reports expected, actual and signed difference', () => {
  const result = checkClaim(claimFixture({
    items: [{ code: 'A01', quantity: 2, unitPrice: 10, amount: 25 }],
    totals: { itemsTotal: 25, fundPayment: 20, selfPay: 5, total: 25 },
  }))
  assert.equal(result.clean, false)
  assert.deepEqual(result.summary, { errors: 1, warnings: 0 })
  assert.deepEqual(codes(result), ['ITEM_AMOUNT_MISMATCH'])
  const finding = result.findings[0]
  assert.equal(finding.severity, 'error')
  assert.equal(finding.expected, 20)
  assert.equal(finding.actual, 25)
  assert.equal(finding.difference, 5)
  assert.match(finding.message, /项目 #1（A01）/)
  assert.match(finding.message, /2 × 10\.00 = 20\.00/)
  assert.match(finding.message, /差额 \+5\.00 元/)
  assert.ok(result.markdown.includes('| 1 | A01 | - | - | 2 | 10.00 | 25.00 | 20.00 | +5.00 |'))
  assert.ok(result.markdown.includes('| 1 | error | ITEM_AMOUNT_MISMATCH |'))
  assert.ok(result.markdown.includes('| 20.00 | 25.00 | +5.00 |'))
})

test('items total and totals equation mismatches are errors with consistent difference sign', () => {
  const result = checkClaim(claimFixture({
    items: [{ code: 'A01', quantity: 2, unitPrice: 10, amount: 20 }],
    totals: { itemsTotal: 30, fundPayment: 20, selfPay: 5, total: 30 },
  }))
  assert.deepEqual(codes(result), ['ITEMS_TOTAL_MISMATCH', 'TOTAL_MISMATCH'])
  assert.deepEqual(result.summary, { errors: 2, warnings: 0 })
  const [itemsTotal, total] = result.findings
  assert.equal(itemsTotal.severity, 'error')
  assert.equal(itemsTotal.expected, 20)
  assert.equal(itemsTotal.actual, 30)
  assert.equal(itemsTotal.difference, 10)
  assert.match(itemsTotal.message, /items 金额合计 20\.00 元/)
  assert.match(itemsTotal.message, /totals\.itemsTotal 30\.00 元不一致/)
  assert.equal(total.severity, 'error')
  assert.equal(total.expected, 25)
  assert.equal(total.actual, 30)
  assert.equal(total.difference, 5)
  assert.match(total.message, /20\.00 \+ 5\.00 = 25\.00/)
  assert.ok(result.markdown.includes('| items 金额合计 → totals.itemsTotal | 30.00 | Σ items = 20.00 | +10.00 | 不一致 |'))
  assert.ok(result.markdown.includes('| totals.total ← fundPayment + selfPay | 30.00 | 20.00 + 5.00 = 25.00 | +5.00 | 不一致 |'))
})

test('tolerance defaults to 0.01 元, absorbs float noise, and can be overridden', () => {
  const claimAt = (difference) => claimFixture({
    items: [{ code: 'A01', quantity: 1, unitPrice: 10, amount: 10 + difference }],
    totals: { itemsTotal: 10 + difference, fundPayment: 10 + difference, selfPay: 0, total: 10 + difference },
  })
  assert.equal(checkClaim(claimAt(0.01)).clean, true)
  const mismatch = checkClaim(claimAt(0.02))
  assert.deepEqual(codes(mismatch), ['ITEM_AMOUNT_MISMATCH'])
  assert.equal(mismatch.findings[0].expected, 10)
  assert.equal(mismatch.findings[0].actual, 10.02)
  assert.equal(mismatch.findings[0].difference, 0.02)
  assert.equal(checkClaim(claimAt(0.02), { tolerance: 0.05 }).clean, true)
  assert.deepEqual(codes(checkClaim(claimAt(0.02), { tolerance: 0 })), ['ITEM_AMOUNT_MISMATCH'])

  // 3 × 0.1 = 0.30000000000000004 in IEEE-754; tolerance 0 must still pass.
  const noisy = claimFixture({
    items: [{ code: 'A01', quantity: 3, unitPrice: 0.1, amount: 0.3 }],
    totals: { itemsTotal: 0.3, fundPayment: 0.3, selfPay: 0, total: 0.3 },
  })
  assert.equal(checkClaim(noisy, { tolerance: 0 }).clean, true)

  // Sub-cent values keep precision in the draft instead of rounding to 2 decimals.
  const subCent = checkClaim(claimFixture({
    items: [{ code: 'A01', quantity: 1, unitPrice: 3.333, amount: 3.34 }],
    totals: { itemsTotal: 3.34, fundPayment: 3.34, selfPay: 0, total: 3.34 },
  }))
  assert.equal(subCent.clean, true)
  assert.ok(subCent.markdown.includes('| 1 | A01 | - | - | 1 | 3.333 | 3.34 | 3.333 | +0.007 |'))

  // Tolerance validation.
  for (const bad of [-0.01, NaN, Infinity, '0.01', true, {}]) {
    const failed = safeCheckClaim(claimAt(0), { tolerance: bad })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /tolerance must be a finite number >= 0/)
  }
  assert.equal(resolveTolerance(undefined), DEFAULT_TOLERANCE)
  assert.equal(resolveTolerance(null), DEFAULT_TOLERANCE)
  assert.equal(resolveTolerance(0), 0)
  assert.equal(resolveTolerance(0.5), 0.5)
  assert.throws(() => resolveTolerance(-1), ClaimInputError)
})

test('negative fundPayment and selfPay are errors', () => {
  const fundResult = checkClaim(claimFixture({
    items: [],
    totals: { itemsTotal: 0, fundPayment: -10, selfPay: 5, total: -5 },
  }))
  assert.deepEqual(codes(fundResult), ['FUND_PAYMENT_NEGATIVE'])
  assert.deepEqual(fundResult.summary, { errors: 1, warnings: 0 })
  assert.equal(fundResult.findings[0].expected, 0)
  assert.equal(fundResult.findings[0].actual, -10)
  assert.equal(fundResult.findings[0].difference, -10)
  assert.match(fundResult.findings[0].message, /totals\.fundPayment 为负数/)
  assert.ok(fundResult.markdown.includes('| totals.fundPayment ≥ 0 | -10.00 | ≥ 0.00 | — | 不通过 |'))

  const selfResult = checkClaim(claimFixture({
    items: [],
    totals: { itemsTotal: 0, fundPayment: 10, selfPay: -5, total: 5 },
  }))
  assert.deepEqual(codes(selfResult), ['SELF_PAY_NEGATIVE'])
  assert.equal(selfResult.findings[0].actual, -5)
  assert.ok(selfResult.markdown.includes('| totals.selfPay ≥ 0 | -5.00 | ≥ 0.00 | — | 不通过 |'))
})

// ---------------------------------------------------------------------------
// Optional policy arithmetic
// ---------------------------------------------------------------------------

test('policy formula matches, mismatch error, cap and max(0, …) floor', () => {
  // (1000 - 200) × 0.8 = 640
  const matched = checkClaim(policyClaim())
  assert.equal(matched.clean, true)
  assert.deepEqual(matched.findings, [])
  assert.match(matched.markdown, /## 政策字段核对（如有）/)
  assert.match(matched.markdown, /expectedFundPayment = min\(max\(0, totals\.itemsTotal - deductible\) × reimbursementRate, cap\)/)
  assert.ok(matched.markdown.includes('测算基金支付：max(0, 1000.00 - 200.00) × 0.8 = 640.00 元（未提供 cap，不封顶）'))
  assert.ok(matched.markdown.includes('差额（fundPayment - 测算值）：0.00 元 → 一致'))

  // Mismatch: reported 600 vs expected 640 -> difference -40.
  const mismatch = checkClaim(policyClaim({
    totals: { itemsTotal: 1000, fundPayment: 600, selfPay: 400, total: 1000 },
  }))
  assert.deepEqual(codes(mismatch), ['POLICY_FUND_MISMATCH'])
  assert.deepEqual(mismatch.summary, { errors: 1, warnings: 0 })
  const finding = mismatch.findings[0]
  assert.equal(finding.severity, 'error')
  assert.equal(finding.expected, 640)
  assert.equal(finding.actual, 600)
  assert.equal(finding.difference, -40)
  assert.match(finding.message, /max\(0, 1000\.00 - 200\.00\) × 0\.8 = 640\.00 元/)
  assert.match(finding.message, /差额 -40\.00 元/)
  assert.match(finding.message, /通用算术模板，不对应具体医保政策/)

  // Cap: min(640, 500) = 500.
  const capped = checkClaim(policyClaim({
    totals: { itemsTotal: 1000, fundPayment: 500, selfPay: 500, total: 1000 },
    policy: { deductible: 200, reimbursementRate: 0.8, cap: 500 },
  }))
  assert.equal(capped.clean, true)
  assert.match(capped.markdown, /已应用 cap 上限/)
  assert.ok(capped.markdown.includes('min(max(0, 1000.00 - 200.00) × 0.8, 500.00) = 500.00 元'))

  // itemsTotal below deductible: max(0, 100 - 200) × 0.8 = 0.
  const floored = checkClaim(policyClaim({
    items: [{ code: 'A01', quantity: 1, unitPrice: 100, amount: 100 }],
    totals: { itemsTotal: 100, fundPayment: 0, selfPay: 100, total: 100 },
    policy: { deductible: 200, reimbursementRate: 0.8 },
  }))
  assert.equal(floored.clean, true)
  assert.ok(floored.markdown.includes('测算基金支付：max(0, 100.00 - 200.00) × 0.8 = 0.00 元（未提供 cap，不封顶）'))

  // An empty policy object is treated as "not provided" (no policy section).
  const emptyPolicy = checkClaim(policyClaim({ policy: {} }))
  assert.equal(emptyPolicy.clean, true)
  assert.equal(emptyPolicy.markdown.includes('## 政策字段核对'), false)
})

test('incomplete policy warns and only checks cap as an upper-bound hint', () => {
  const claim = claimFixture({
    items: [{ code: 'A01', quantity: 1, unitPrice: 100, amount: 100 }],
    totals: { itemsTotal: 100, fundPayment: 60, selfPay: 40, total: 100 },
    policy: { cap: 50 },
  })
  const result = checkClaim(claim)
  assert.deepEqual(codes(result), ['POLICY_INCOMPLETE', 'POLICY_CAP_EXCEEDED'])
  assert.deepEqual(result.summary, { errors: 0, warnings: 2 })
  assert.equal(result.clean, false)
  const [incomplete, cap] = result.findings
  assert.equal(incomplete.severity, 'warning')
  assert.match(incomplete.message, /仅提供了 cap/)
  assert.equal(incomplete.expected, 'deductible 与 reimbursementRate 同时提供（cap 可选）')
  assert.equal(incomplete.actual, '仅提供：cap')
  assert.equal(incomplete.difference, null)
  assert.equal(cap.severity, 'warning')
  assert.equal(cap.expected, 50)
  assert.equal(cap.actual, 60)
  assert.equal(cap.difference, 10)
  assert.match(cap.message, /仅作上限提示/)

  // cap only, fundPayment within bound -> only POLICY_INCOMPLETE.
  assert.deepEqual(codes(checkClaim({ ...claim, policy: { cap: 80 } })), ['POLICY_INCOMPLETE'])
  // cap exactly equal -> within tolerance, no cap-exceeded warning.
  const equalCap = checkClaim({
    ...claim,
    totals: { itemsTotal: 100, fundPayment: 50, selfPay: 50, total: 100 },
    policy: { cap: 50 },
  })
  assert.deepEqual(codes(equalCap), ['POLICY_INCOMPLETE'])
  // deductible only / rate only -> incomplete, no cap hint.
  assert.deepEqual(codes(checkClaim({ ...claim, policy: { deductible: 20 } })), ['POLICY_INCOMPLETE'])
  assert.match(checkClaim({ ...claim, policy: { deductible: 20 } }).findings[0].message, /仅提供了 deductible/)
  assert.deepEqual(codes(checkClaim({ ...claim, policy: { reimbursementRate: 0.8 } })), ['POLICY_INCOMPLETE'])
  assert.match(checkClaim({ ...claim, policy: { reimbursementRate: 0.8 } }).findings[0].message, /仅提供了 reimbursementRate/)
})

test('invalid policy fields fail input validation; null policy fields mean absent', () => {
  const base = claimFixture()
  const invalid = [
    [{ policy: 'nope' }, /policy must be a JSON object/],
    [{ policy: [] }, /policy must be a JSON object/],
    [{ policy: { deductible: '100' } }, /policy\.deductible must be a finite number/],
    [{ policy: { deductible: -1 } }, /policy\.deductible must be a finite number >= 0/],
    [{ policy: { deductible: NaN } }, /policy\.deductible must be a finite number/],
    [{ policy: { reimbursementRate: 80 } }, /policy\.reimbursementRate must be a finite number between 0 and 1/],
    [{ policy: { reimbursementRate: -0.1 } }, /between 0 and 1/],
    [{ policy: { reimbursementRate: '0.8' } }, /policy\.reimbursementRate must be a finite number/],
    [{ policy: { cap: -5 } }, /policy\.cap must be a finite number >= 0/],
    [{ policy: { cap: Infinity } }, /policy\.cap must be a finite number/],
  ]
  for (const [overrides, pattern] of invalid) {
    const result = safeCheckClaim({ ...base, ...overrides })
    assert.equal(result.ok, false)
    assert.match(result.error, pattern)
    assert.throws(() => checkClaim({ ...base, ...overrides }), ClaimInputError)
  }
  // null fields are treated as not provided; rate boundaries 0 and 1 are valid.
  assert.equal(safeCheckClaim({ ...base, policy: { deductible: null, reimbursementRate: null, cap: null } }).clean, true)
  assert.equal(safeCheckClaim({ ...base, policy: { reimbursementRate: 0 } }).ok, true)
  assert.equal(safeCheckClaim({ ...base, policy: { reimbursementRate: 1 } }).ok, true)
})

// ---------------------------------------------------------------------------
// Optional DRG/DIP arithmetic
// ---------------------------------------------------------------------------

test('DRG formula matches, defaults coefficient to 1, and warns rather than errors on fundPayment difference', () => {
  // 1.2 × 1000 × 1 = 1200 == fundPayment; total includes selfPay and is not compared.
  const matched = checkClaim(drgClaim())
  assert.equal(matched.clean, true)
  assert.deepEqual(matched.findings, [])
  assert.match(matched.markdown, /## DRG\/DIP 测算（如有）/)
  assert.ok(matched.markdown.includes('| 分组编码 groupCode | AB12-34 |'))
  assert.ok(matched.markdown.includes('| 权重 weight | 1.2 |'))
  assert.ok(matched.markdown.includes('| 费率 rate | 1000.00 |'))
  assert.ok(matched.markdown.includes('| 系数 coefficient | 1 |'))
  assert.ok(matched.markdown.includes('| DRG 测算值 drgPayment = weight × rate × coefficient | 1200.00 |'))
  assert.ok(matched.markdown.includes('| 参考对照结果 | 一致（仅提示，不判错） |'))
  assert.match(matched.markdown, /`totals\.total` 含个人自付，不与 `drgPayment` 直接对照/)

  // coefficient omitted -> defaults to 1.
  const defaulted = checkClaim(drgClaim({ drg: { groupCode: 'AB12-34', weight: 1.2, rate: 1000 } }))
  assert.equal(defaulted.clean, true)
  assert.ok(defaulted.markdown.includes('| 系数 coefficient | 1（未提供，按 1 计） |'))
  assert.ok(defaulted.markdown.includes('| DRG 测算值 drgPayment = weight × rate × coefficient | 1200.00 |'))

  // coefficient supplied: 1.2 × 1000 × 0.9 = 1080.
  const withCoefficient = checkClaim(drgClaim({
    drg: { groupCode: 'AB12-34', weight: 1.2, rate: 1000, coefficient: 0.9 },
    totals: { itemsTotal: 0, fundPayment: 1080, selfPay: 0, total: 1080 },
  }))
  assert.equal(withCoefficient.clean, true)
  assert.ok(withCoefficient.markdown.includes('| 系数 coefficient | 0.9 |'))
  assert.ok(withCoefficient.markdown.includes('| DRG 测算值 drgPayment = weight × rate × coefficient | 1080.00 |'))

  // fundPayment 1000 vs drgPayment 1200 -> warning only (no error), difference -200.
  const mismatch = checkClaim(drgClaim({
    totals: { itemsTotal: 0, fundPayment: 1000, selfPay: 0, total: 1000 },
  }))
  assert.deepEqual(codes(mismatch), ['DRG_FUND_PAYMENT_DIFF'])
  assert.deepEqual(mismatch.summary, { errors: 0, warnings: 1 })
  assert.equal(mismatch.clean, false)
  const finding = mismatch.findings[0]
  assert.equal(finding.severity, 'warning')
  assert.equal(finding.expected, 1200)
  assert.equal(finding.actual, 1000)
  assert.equal(finding.difference, -200)
  assert.match(finding.message, /仅提示，不判错/)
  assert.match(finding.message, /不是分组结果/)
  assert.ok(mismatch.markdown.includes('| 差额（fundPayment - drgPayment） | -200.00 |'))
  assert.ok(mismatch.markdown.includes('| 参考对照结果 | 不一致（仅提示，不判错） |'))

  // total includes selfPay and is not compared to drgPayment: clean even though total != drgPayment.
  const withSelfPay = checkClaim(drgClaim({
    totals: { itemsTotal: 0, fundPayment: 1200, selfPay: 100, total: 1300 },
  }))
  assert.equal(withSelfPay.clean, true)
  assert.deepEqual(withSelfPay.findings, [])
})

test('incomplete or negative DRG parameters are warnings, not input errors', () => {
  const incomplete = checkClaim(drgClaim({ drg: { weight: 1.2 } }))
  assert.deepEqual(codes(incomplete), ['DRG_INCOMPLETE'])
  assert.equal(incomplete.findings[0].severity, 'warning')
  assert.match(incomplete.findings[0].message, /仅提供了 weight/)
  assert.equal(incomplete.findings[0].expected, 'weight 与 rate 同时提供（coefficient 可选，缺省按 1）')
  assert.equal(incomplete.findings[0].actual, '仅提供：weight')
  assert.match(incomplete.markdown, /未计算（需同时提供 weight 与 rate）/)

  // coefficient (or rate) without weight/rate -> incomplete, never a calculation error.
  const coeffOnly = checkClaim(drgClaim({ drg: { groupCode: 'AB12-34', coefficient: 1 } }))
  assert.deepEqual(codes(coeffOnly), ['DRG_INCOMPLETE'])
  assert.equal(coeffOnly.findings[0].actual, '仅提供：coefficient')
  const rateOnly = checkClaim(drgClaim({ drg: { rate: 1000 } }))
  assert.deepEqual(codes(rateOnly), ['DRG_INCOMPLETE'])
  assert.equal(rateOnly.findings[0].actual, '仅提供：rate')

  // negative weight with rate: DRG_NEGATIVE + DRG_FUND_PAYMENT_DIFF (payment -1000).
  const negative = checkClaim(drgClaim({ drg: { weight: -1, rate: 1000, coefficient: 1 } }))
  assert.deepEqual(codes(negative), ['DRG_NEGATIVE', 'DRG_FUND_PAYMENT_DIFF'])
  assert.deepEqual(negative.summary, { errors: 0, warnings: 2 })
  const [neg, diff] = negative.findings
  assert.equal(neg.severity, 'warning')
  assert.equal(neg.expected, 0)
  assert.equal(neg.actual, -1)
  assert.equal(neg.difference, -1)
  assert.match(neg.message, /drg\.weight 为负数/)
  assert.equal(diff.expected, -1000)
  assert.equal(diff.actual, 1200)
  assert.equal(diff.difference, 2200)

  // all three parameters negative -> three warnings in field order, then funding diff.
  const allNegative = checkClaim(drgClaim({ drg: { groupCode: 'AB12-34', weight: -1, rate: -2, coefficient: -3 } }))
  const negativeFindings = allNegative.findings.filter((finding) => finding.code === 'DRG_NEGATIVE')
  assert.equal(negativeFindings.length, 3)
  assert.deepEqual(
    negativeFindings.map((finding) => finding.message.match(/drg\.(\w+)/)[1]),
    ['weight', 'rate', 'coefficient'],
  )
  assert.deepEqual(codes(allNegative), ['DRG_NEGATIVE', 'DRG_NEGATIVE', 'DRG_NEGATIVE', 'DRG_FUND_PAYMENT_DIFF'])
  // -1 × -2 × -3 = -6; fundPayment 1200 -> difference 1206.
  assert.equal(allNegative.findings.at(-1).expected, -6)
  assert.equal(allNegative.findings.at(-1).difference, 1206)
})

test('groupCode format is a warning only for unusual shapes', () => {
  for (const code of ['AB12-34', 'AA19', 'DRG-001', 'DIP_2026_01']) {
    assert.equal(isCommonGroupCode(code), true)
    const result = checkClaim(claimFixture({ drg: { groupCode: code } }))
    assert.deepEqual(result.findings, [])
    assert.equal(result.clean, true)
  }
  for (const code of ['分组一', 'AB 12', '12/34', 'A', 'AB', 'AB12-34-56-78-90']) {
    assert.equal(isCommonGroupCode(code), false)
    const result = checkClaim(claimFixture({ drg: { groupCode: code } }))
    assert.deepEqual(codes(result), ['GROUP_CODE_FORMAT'])
    assert.deepEqual(result.summary, { errors: 0, warnings: 1 })
    assert.equal(result.clean, false)
    const finding = result.findings[0]
    assert.equal(finding.severity, 'warning')
    assert.equal(finding.actual, code)
    assert.equal(typeof finding.expected, 'string')
    assert.equal(finding.difference, null)
    assert.match(finding.message, /仅作格式提示，不做编码目录校验或临床判定/)
  }

  // groupCode alone is rendered in the DRG section without calculating a payment.
  const md = checkClaim(claimFixture({ drg: { groupCode: 'AA19' } })).markdown
  assert.match(md, /## DRG\/DIP 测算（如有）/)
  assert.match(md, /分组编码 groupCode \| AA19 \|/)
  assert.match(md, /未计算（需同时提供 weight 与 rate）/)
  // non-string groupCode is an input error.
  assert.match(safeCheckClaim(claimFixture({ drg: { groupCode: 123 } })).error, /drg\.groupCode must be a string/)
})

// ---------------------------------------------------------------------------
// Duplicates, negatives, zero values, empty items
// ---------------------------------------------------------------------------

test('duplicate items with the same code, quantity and amount produce one warning per group', () => {
  const result = checkClaim(claimFixture({
    items: [
      { code: 'A01', quantity: 2, unitPrice: 10, amount: 20 },
      { code: 'A01', quantity: 2, unitPrice: 10, amount: 20 },
      { code: 'A01', quantity: 2, unitPrice: 10, amount: 20 },
      { code: ' A01 ', quantity: 1, unitPrice: 10, amount: 10 },
      { code: 'B02', quantity: 2, unitPrice: 10, amount: 20 },
    ],
    totals: { itemsTotal: 90, fundPayment: 90, selfPay: 0, total: 90 },
  }))
  assert.deepEqual(codes(result), ['ITEM_DUPLICATE'])
  assert.deepEqual(result.summary, { errors: 0, warnings: 1 })
  assert.equal(result.clean, false)
  const finding = result.findings[0]
  assert.equal(finding.severity, 'warning')
  assert.equal(finding.expected, null)
  assert.equal(finding.actual, null)
  assert.equal(finding.difference, null)
  assert.match(finding.message, /#1、#2、#3 重复/)
  assert.match(finding.message, /code=A01、quantity=2、amount=20\.00/)
  // #4 differs in quantity and #5 differs in code -> neither is part of the duplicate group.
  assert.equal(finding.message.includes('#4'), false)
  assert.equal(finding.message.includes('#5'), false)

  // Codes are trimmed before comparison: " A01 " and "A01" with same qty/amount duplicate.
  const trimmed = checkClaim(claimFixture({
    items: [
      { code: 'A01', quantity: 2, unitPrice: 10, amount: 20 },
      { code: ' A01 ', quantity: 2, unitPrice: 10, amount: 20 },
    ],
    totals: { itemsTotal: 40, fundPayment: 40, selfPay: 0, total: 40 },
  }))
  assert.deepEqual(codes(trimmed), ['ITEM_DUPLICATE'])
  assert.match(trimmed.findings[0].message, /#1、#2 重复/)
})

test('negative quantities/prices/amounts and zero quantities/amounts are warnings', () => {
  const negQty = checkClaim(claimFixture({
    items: [{ code: 'N1', quantity: -2, unitPrice: 10, amount: -20 }],
    totals: { itemsTotal: -20, fundPayment: 0, selfPay: 0, total: 0 },
  }))
  assert.deepEqual(codes(negQty), ['ITEM_NEGATIVE', 'ITEM_NEGATIVE'])
  assert.deepEqual(negQty.summary, { errors: 0, warnings: 2 })
  assert.equal(negQty.findings[0].expected, 0)
  assert.equal(negQty.findings[0].actual, -2)
  assert.equal(negQty.findings[0].difference, -2)
  assert.match(negQty.findings[0].message, /quantity 为负数/)
  assert.equal(negQty.findings[1].actual, -20)
  assert.match(negQty.findings[1].message, /amount 为负数/)

  const negPrice = checkClaim(claimFixture({
    items: [{ code: 'N2', quantity: 2, unitPrice: -10, amount: -20 }],
    totals: { itemsTotal: -20, fundPayment: 0, selfPay: 0, total: 0 },
  }))
  assert.deepEqual(codes(negPrice), ['ITEM_NEGATIVE', 'ITEM_NEGATIVE'])
  assert.match(negPrice.findings[0].message, /unitPrice 为负数/)
  assert.match(negPrice.findings[1].message, /amount 为负数/)

  const zero = checkClaim(claimFixture({
    items: [{ code: 'Z1', quantity: 0, unitPrice: 10, amount: 0 }],
    totals: { itemsTotal: 0, fundPayment: 0, selfPay: 0, total: 0 },
  }))
  assert.deepEqual(codes(zero), ['ITEM_ZERO_QUANTITY', 'ITEM_ZERO_AMOUNT'])
  assert.equal(zero.findings[0].expected, null)
  assert.equal(zero.findings[0].actual, 0)
  assert.equal(zero.findings[0].difference, null)
  assert.match(zero.findings[0].message, /项目 #1（Z1）数量为 0/)
  assert.match(zero.findings[1].message, /项目 #1（Z1）金额为 0/)

  const zeroAmountOnly = checkClaim(claimFixture({
    items: [{ code: 'Z2', quantity: 2, unitPrice: 0, amount: 0 }],
    totals: { itemsTotal: 0, fundPayment: 0, selfPay: 0, total: 0 },
  }))
  assert.deepEqual(codes(zeroAmountOnly), ['ITEM_ZERO_AMOUNT'])
  assert.equal(zeroAmountOnly.findings[0].actual, 0)

  // Negative quantity together with an inconsistent positive amount: both findings appear.
  const mixed = checkClaim(claimFixture({
    items: [{ code: 'M1', quantity: -2, unitPrice: 10, amount: 20 }],
    totals: { itemsTotal: 20, fundPayment: 20, selfPay: 0, total: 20 },
  }))
  assert.deepEqual(codes(mixed), ['ITEM_AMOUNT_MISMATCH', 'ITEM_NEGATIVE'])
  assert.equal(mixed.findings[0].expected, -20)
  assert.equal(mixed.findings[0].actual, 20)
  assert.equal(mixed.findings[0].difference, 40)
  assert.match(mixed.findings[1].message, /quantity 为负数/)
})

test('empty items are allowed when totals are complete and consistent', () => {
  const claim = claimFixture({
    items: [],
    totals: { itemsTotal: 0, fundPayment: 0, selfPay: 0, total: 0 },
  })
  const result = checkClaim(claim)
  assert.equal(result.clean, true)
  assert.deepEqual(result.findings, [])
  assert.match(result.markdown, /（items 为空，无项目明细。）/)

  const mismatch = checkClaim({
    ...claim,
    totals: { itemsTotal: 10, fundPayment: 10, selfPay: 0, total: 10 },
  })
  assert.deepEqual(codes(mismatch), ['ITEMS_TOTAL_MISMATCH'])
  assert.equal(mismatch.findings[0].expected, 0)
  assert.equal(mismatch.findings[0].actual, 10)
})

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

test('missing fields and non-numeric values return { ok:false, error } without throwing', () => {
  const base = claimFixture()
  const withItems = (items) => ({ ...base, items })
  const withTotals = (totals) => ({ ...base, totals })
  const cases = [
    ['missing claim', undefined, /claim is required/],
    ['null claim', null, /claim must be a JSON object/],
    ['array claim', [], /claim must be a JSON object/],
    ['string claim', 'claim', /claim must be a JSON object/],
    ['claimId non-string', { ...base, claimId: 5 }, /claimId must be a string/],
    ['period non-string', { ...base, period: 202611 }, /period must be a string/],
    ['patient non-object', { ...base, patient: 'P1' }, /patient must be a JSON object/],
    ['patient.maskedId non-string', { ...base, patient: { maskedId: 7 } }, /patient\.maskedId must be a string/],
    ['drg non-object', { ...base, drg: 'AB12-34' }, /drg must be a JSON object/],
    ['drg.groupCode non-string', { ...base, drg: { groupCode: 12 } }, /drg\.groupCode must be a string/],
    ['drg.weight non-number', { ...base, drg: { weight: '1.2' } }, /drg\.weight must be a finite number/],
    ['drg.rate NaN', { ...base, drg: { rate: NaN } }, /drg\.rate must be a finite number/],
    ['drg.coefficient Infinity', { ...base, drg: { coefficient: Infinity } }, /drg\.coefficient must be a finite number/],
    ['items missing', { ...base, items: undefined }, /items is required \(use \[\] when empty\)/],
    ['items null', { ...base, items: null }, /items must be an array \(use \[\] when empty\)/],
    ['items object', { ...base, items: {} }, /items must be an array \(use \[\] when empty\)/],
    ['item non-object', withItems([null]), /items\[0\] must be a JSON object/],
    ['item.code missing', withItems([{ quantity: 1, unitPrice: 1, amount: 1 }]), /items\[0\]\.code is required/],
    ['item.code empty', withItems([{ code: '  ', quantity: 1, unitPrice: 1, amount: 1 }]), /items\[0\]\.code must be a non-empty string/],
    ['item.code non-string', withItems([{ code: 5, quantity: 1, unitPrice: 1, amount: 1 }]), /items\[0\]\.code must be a non-empty string/],
    ['item.name non-string', withItems([{ code: 'A', name: 5, quantity: 1, unitPrice: 1, amount: 1 }]), /items\[0\]\.name must be a string/],
    ['item.category non-string', withItems([{ code: 'A', category: true, quantity: 1, unitPrice: 1, amount: 1 }]), /items\[0\]\.category must be a string/],
    ['item.quantity missing', withItems([{ code: 'A', unitPrice: 1, amount: 1 }]), /items\[0\]\.quantity is required/],
    ['item.quantity string', withItems([{ code: 'A', quantity: '2', unitPrice: 1, amount: 1 }]), /items\[0\]\.quantity must be a finite number/],
    ['item.unitPrice null', withItems([{ code: 'A', quantity: 1, unitPrice: null, amount: 1 }]), /items\[0\]\.unitPrice is required/],
    ['item.amount string', withItems([{ code: 'A', quantity: 1, unitPrice: 1, amount: '1' }]), /items\[0\]\.amount must be a finite number/],
    ['item.amount NaN', withItems([{ code: 'A', quantity: 1, unitPrice: 1, amount: NaN }]), /items\[0\]\.amount must be a finite number/],
    ['totals missing', { ...base, totals: undefined }, /totals is required/],
    ['totals null', { ...base, totals: null }, /totals is required/],
    ['totals array', { ...base, totals: [] }, /totals must be a JSON object/],
    ['totals.itemsTotal missing', withTotals({ fundPayment: 0, selfPay: 0, total: 0 }), /totals\.itemsTotal is required/],
    ['totals.fundPayment string', withTotals({ itemsTotal: 0, fundPayment: '0', selfPay: 0, total: 0 }), /totals\.fundPayment must be a finite number/],
    ['totals.selfPay null', withTotals({ itemsTotal: 0, fundPayment: 0, selfPay: null, total: 0 }), /totals\.selfPay is required/],
    ['totals.total Infinity', withTotals({ itemsTotal: 0, fundPayment: 0, selfPay: 0, total: Infinity }), /totals\.total must be a finite number/],
  ]
  for (const [name, claim, pattern] of cases) {
    const result = safeCheckClaim(claim)
    assert.equal(result.ok, false, `${name}: expected ok:false, got ${JSON.stringify(result)}`)
    assert.equal(typeof result.error, 'string', `${name}: error must be a string`)
    assert.deepEqual(Object.keys(result).sort(), ['error', 'ok'], `${name}: error output must only contain ok/error`)
    assert.match(result.error, pattern, `${name}: ${result.error}`)
    assert.throws(() => checkClaim(claim), ClaimInputError, `${name}: checkClaim must throw ClaimInputError`)
  }
})

test('validateClaimInput normalises optional fields and trims strings', () => {
  const normalized = validateClaimInput({
    claimId: '  CLM-1  ',
    period: ' 2026-11 ',
    patient: { maskedId: '  P-1  ' },
    drg: { groupCode: ' AB12-34 ', weight: 1.2, rate: 1000, coefficient: null },
    items: [{ code: ' A01 ', name: ' 血常规 ', category: '', quantity: 2, unitPrice: 10, amount: 20, extra: 'ignored' }],
    totals: { itemsTotal: 20, fundPayment: 20, selfPay: 0, total: 20, extra: 'ignored' },
    policy: { deductible: null, reimbursementRate: null, cap: null },
    extra: 'ignored',
  })
  assert.deepEqual(normalized, {
    claimId: 'CLM-1',
    period: '2026-11',
    patient: { maskedId: 'P-1' },
    drg: { groupCode: 'AB12-34', weight: 1.2, rate: 1000, coefficient: null },
    items: [{ code: 'A01', name: '血常规', category: null, quantity: 2, unitPrice: 10, amount: 20 }],
    totals: { itemsTotal: 20, fundPayment: 20, selfPay: 0, total: 20 },
    policy: null,
  })
  // Objects whose fields are all empty/null are treated as absent.
  assert.equal(validateClaimInput({ ...claimFixture(), drg: { groupCode: '  ', weight: null } }).drg, null)
  assert.equal(validateClaimInput({ ...claimFixture(), patient: {} }).patient, null)
  assert.equal(validateClaimInput({ ...claimFixture(), policy: {} }).policy, null)
})

test('optional null fields and unknown fields are ignored; extra patient fields are never echoed', () => {
  const secretName = 'SENSITIVE-NAME-张'
  const secretId = '110101199001011234'
  const secretNote = 'SENSITIVE-EXTRA-FIELD'
  const claim = {
    ...claimFixture(),
    claimId: null,
    period: null,
    patient: { maskedId: 'P-****-001', name: secretName, idCard: secretId },
    drg: null,
    policy: null,
    secret: secretNote,
    items: [
      { code: 'A01', quantity: 2, unitPrice: 10, amount: 20, secret: secretNote },
      { code: 'B02', quantity: 1, unitPrice: 300, amount: 300, secret: secretNote },
    ],
  }
  const result = checkClaim(claim)
  assert.equal(result.ok, true)
  assert.equal(result.claimId, null)
  assert.equal(result.clean, true)
  assert.deepEqual(result.findings, [])
  const serialized = JSON.stringify(result)
  for (const secret of [secretName, secretId, secretNote]) {
    assert.equal(serialized.includes(secret), false, `output must not echo ${secret}`)
  }
  assert.match(result.markdown, /患者标识（脱敏）：P-\*\*\*\*-001/)

  const nulls = checkClaim({ ...claimFixture(), claimId: null, period: null, patient: null, drg: null, policy: null })
  assert.equal(nulls.clean, true)
  assert.match(nulls.markdown, /清单编号：（未提供）/)
  assert.match(nulls.markdown, /患者标识（脱敏）：（未提供）/)
})

test('Markdown table cells escape pipes, newlines and HTML', () => {
  const { markdown } = checkClaim(claimFixture({
    items: [{ code: 'X|1', name: 'A|B\nC<script>&', category: '类|别', quantity: 1, unitPrice: 10, amount: 10 }],
    totals: { itemsTotal: 10, fundPayment: 10, selfPay: 0, total: 10 },
  }))
  assert.ok(markdown.includes('| 1 | X\\|1 | A\\|B C&lt;script&gt;&amp; | 类\\|别 | 1 | 10.00 | 10.00 | 10.00 | 0.00 |'))
  assert.equal(markdown.includes('<script>'), false)
  assert.equal(markdown.includes('A|B\nC'), false)

  const group = checkClaim(claimFixture({ drg: { groupCode: 'AB|12<script>' } }))
  assert.deepEqual(codes(group), ['GROUP_CODE_FORMAT'])
  assert.equal(group.markdown.includes('<script>'), false)
  assert.ok(group.markdown.includes('AB\\|12&lt;script&gt;'))
})

test('extreme magnitudes stay lossless or return a contained input error', () => {
  // Large but finite values remain finite and clean.
  const huge = checkClaim(claimFixture({
    items: [{ code: 'H1', quantity: 1, unitPrice: 1e300, amount: 1e300 }],
    totals: { itemsTotal: 1e300, fundPayment: 1e300, selfPay: 0, total: 1e300 },
  }))
  assert.equal(huge.ok, true)
  assert.equal(huge.clean, true)
  assert.ok(Number.isFinite(huge.findings.length))

  // Multiplication / sum / total overflow -> { ok:false, error }, never Infinity/NaN in output.
  const overflowCases = [
    {
      items: [{ code: 'O1', quantity: 1e200, unitPrice: 1e200, amount: 1 }],
      totals: { itemsTotal: 1e200, fundPayment: 0, selfPay: 0, total: 0 },
    },
    {
      items: [
        { code: 'O2', quantity: 1, unitPrice: 1e308, amount: 1e308 },
        { code: 'O3', quantity: 1, unitPrice: 1e308, amount: 1e308 },
      ],
      totals: { itemsTotal: 1e308, fundPayment: 0, selfPay: 0, total: 0 },
    },
    {
      items: [],
      totals: { itemsTotal: 0, fundPayment: 1e308, selfPay: 1e308, total: 1e308 },
    },
    {
      items: [],
      drg: { weight: 1e200, rate: 1e200, coefficient: 1 },
      totals: { itemsTotal: 0, fundPayment: 1e308, selfPay: 0, total: 1e308 },
    },
  ]
  for (const claim of overflowCases) {
    const result = safeCheckClaim(claim)
    assert.equal(result.ok, false)
    assert.match(result.error, /too large to check safely \(numeric overflow\)/)
    assert.equal(JSON.stringify(result).includes('Infinity'), false)
    assert.equal(JSON.stringify(result).includes('NaN'), false)
  }
})

test('metadata values are escaped in the draft and cannot break its structure', () => {
  const result = checkClaim(claimFixture({
    claimId: 'CLM|1<script>\n## injected',
    period: '2026-11\r\n> injected',
    patient: { maskedId: 'P-1<table>' },
  }))
  const { markdown } = result
  assert.equal(markdown.includes('<script>'), false)
  assert.equal(markdown.includes('<table>'), false)
  assert.equal(markdown.includes('\n## injected'), false)
  assert.equal(markdown.includes('\n> injected'), false)
  assert.ok(markdown.includes('- 清单编号：CLM\\|1&lt;script&gt; ## injected'))
  assert.ok(markdown.includes('- 期间：2026-11 &gt; injected'))
  assert.ok(markdown.includes('- 患者标识（脱敏）：P-1&lt;table&gt;'))
})

// ---------------------------------------------------------------------------
// Ordering and determinism
// ---------------------------------------------------------------------------

test('findings follow a fixed deterministic order and summary counts match severities', () => {
  const result = checkClaim({
    claimId: 'ORDER-1',
    items: [
      { code: 'A', quantity: 2, unitPrice: 10, amount: 25 },
      { code: 'A', quantity: 2, unitPrice: 10, amount: 25 },
      { code: 'B', quantity: 0, unitPrice: 10, amount: 0 },
      { code: 'C', quantity: -1, unitPrice: 10, amount: -10 },
    ],
    totals: { itemsTotal: 50, fundPayment: -5, selfPay: 10, total: 5 },
    policy: { cap: 3 },
    drg: { groupCode: 'bad code', weight: -1, rate: 100, coefficient: 0.5 },
  })
  assert.deepEqual(codes(result), [
    'ITEM_AMOUNT_MISMATCH',
    'ITEM_AMOUNT_MISMATCH',
    'ITEM_ZERO_QUANTITY',
    'ITEM_ZERO_AMOUNT',
    'ITEM_NEGATIVE',
    'ITEM_NEGATIVE',
    'ITEM_DUPLICATE',
    'ITEMS_TOTAL_MISMATCH',
    'FUND_PAYMENT_NEGATIVE',
    'POLICY_INCOMPLETE',
    'GROUP_CODE_FORMAT',
    'DRG_NEGATIVE',
    'DRG_FUND_PAYMENT_DIFF',
  ])
  assert.deepEqual(result.summary, { errors: 4, warnings: 9 })
  // Summary counts always equal the severity breakdown of findings.
  const errors = result.findings.filter((finding) => finding.severity === 'error').length
  const warnings = result.findings.filter((finding) => finding.severity === 'warning').length
  assert.deepEqual(result.summary, { errors, warnings })
  assert.equal(result.clean, false)
  // Findings appear in the draft in the same order, numbered 1..13.
  const tableRows = result.markdown.split('\n').filter((line) => /^\| \d+ \| (error|warning) \| /.test(line))
  assert.equal(tableRows.length, 13)
  assert.match(tableRows[0], /^\| 1 \| error \| ITEM_AMOUNT_MISMATCH \|/)
  assert.match(tableRows[12], /^\| 13 \| warning \| DRG_FUND_PAYMENT_DIFF \|/)
  // A second call with reversed object key construction is still byte-identical.
  const again = checkClaim({
    drg: { coefficient: 0.5, rate: 100, weight: -1, groupCode: 'bad code' },
    policy: { cap: 3 },
    totals: { total: 5, selfPay: 10, fundPayment: -5, itemsTotal: 50 },
    items: [
      { amount: 25, unitPrice: 10, quantity: 2, code: 'A' },
      { amount: 25, unitPrice: 10, quantity: 2, code: 'A' },
      { amount: 0, unitPrice: 10, quantity: 0, code: 'B' },
      { amount: -10, unitPrice: 10, quantity: -1, code: 'C' },
    ],
    claimId: 'ORDER-1',
  })
  assert.deepEqual(again, result)
})

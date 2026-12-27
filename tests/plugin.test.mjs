import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply, inject, name, TOOL_NAMES } from '../index.js'
import { ClaimInputError, DEFAULT_TOLERANCE, checkClaim, safeCheckClaim } from '../lib/claim.mjs'
import {
  assertSupportedSchema,
  callTool,
  mockContext,
  schemaErrors,
  setupPlugin,
} from './helpers.mjs'

const ROOT = new URL('../', import.meta.url)
const TOOL = 'insurance_claim_check'

function validClaim() {
  return {
    claimId: 'PLUGIN-1',
    period: '2026-11',
    patient: { maskedId: 'P-****-001' },
    items: [
      { code: 'A01', name: '血常规', category: '检验', quantity: 2, unitPrice: 10, amount: 20 },
      { code: 'B02', name: 'CT 平扫', category: '检查', quantity: 1, unitPrice: 300, amount: 300 },
    ],
    totals: { itemsTotal: 320, fundPayment: 240, selfPay: 80, total: 320 },
  }
}

function zeroTotals() {
  return { itemsTotal: 0, fundPayment: 0, selfPay: 0, total: 0 }
}

function claimWithItemDiff(difference) {
  return {
    claimId: 'DIFF',
    items: [{ code: 'A01', quantity: 1, unitPrice: 10, amount: 10 + difference }],
    totals: { itemsTotal: 10 + difference, fundPayment: 10 + difference, selfPay: 0, total: 10 + difference },
  }
}

function warningClaim() {
  return { ...validClaim(), drg: { groupCode: 'bad code' } }
}

function errorClaim() {
  return {
    ...validClaim(),
    items: [{ code: 'A01', quantity: 2, unitPrice: 10, amount: 25 }],
    totals: { itemsTotal: 25, fundPayment: 20, selfPay: 5, total: 25 },
  }
}

// ---------------------------------------------------------------------------
// Manifest, layout, docs
// ---------------------------------------------------------------------------

test('manifest, bundle patch and package layout are coherent', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'))
  assert.equal(pkg.name, 'dsh-insurance-claim')
  assert.equal(pkg.version, '0.1.5')
  assert.equal(pkg.license, 'Apache-2.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, './index.js')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./lib/claim.mjs'], './lib/claim.mjs')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.deepEqual(pkg.dsh, { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' }, capabilities: ['tools:register'] })
  assert.equal(pkg.engines.node, '>=24.9.0 <25 || >=26.13.1')
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.4 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0')
  assert.match(pkg.scripts.test, /node --test/)
  assert.match(pkg.scripts.check, /node --test/)
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.devDependencies, undefined)
  assert.equal(pkg.peerDependencies, undefined)
  assert.equal(pkg.optionalDependencies, undefined)
  for (const entry of ['index.js', 'lib', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), `files must include ${entry}`)
  }
  for (const file of [
    'index.js',
    'cordis.patch.yml',
    'README.md',
    'LICENSE',
    'lib/claim.mjs',
    'tests/claim.test.mjs',
    'tests/plugin.test.mjs',
    'tests/helpers.mjs',
  ]) {
    assert.ok(existsSync(fileURLToPath(new URL(file, ROOT))), `${file} must exist`)
  }
  const patch = await readFile(new URL('cordis.patch.yml', ROOT), 'utf8')
  assert.match(patch, /id: perrylink-insurance-claim/)
  assert.match(patch, /name: dsh-insurance-claim/)
  assert.match(patch, /tolerance: 0\.01/)
})

test('README documents formulas, finding codes, limitations and privacy requirements', async () => {
  const readme = await readFile(new URL('README.md', ROOT), 'utf8')
  const readmeEn = await readFile(new URL('README-en.md', ROOT), 'utf8')
  const configDoc = await readFile(new URL('docs/configuration.md', ROOT), 'utf8')
  const docs = [readme, readmeEn, configDoc].join('\n')
  for (const text of [
    'not affiliated with DeepSeek',
    '不替代官方医保结算',
    '临床判断',
    '不落盘',
    '不联网',
    '脱敏',
    '免责声明',
    'tolerance',
    'expectedFundPayment',
    'weight × rate × coefficient',
    'actual - expected',
    'ITEM_AMOUNT_MISMATCH',
    'ITEM_NEGATIVE',
    'ITEM_ZERO_QUANTITY',
    'ITEM_ZERO_AMOUNT',
    'ITEM_DUPLICATE',
    'ITEMS_TOTAL_MISMATCH',
    'TOTAL_MISMATCH',
    'FUND_PAYMENT_NEGATIVE',
    'SELF_PAY_NEGATIVE',
    'POLICY_FUND_MISMATCH',
    'POLICY_INCOMPLETE',
    'POLICY_CAP_EXCEEDED',
    'DRG_INCOMPLETE',
    'DRG_NEGATIVE',
    'GROUP_CODE_FORMAT',
    'DRG_FUND_PAYMENT_DIFF',
  ]) {
    assert.ok(docs.includes(text), `README/docs must document "${text}"`)
  }
})

// ---------------------------------------------------------------------------
// Cordis plugin registration
// ---------------------------------------------------------------------------

test('apply registers one schema-valid tool and cleans up via effect', () => {
  const mock = setupPlugin()
  assert.equal(name, 'dsh-insurance-claim')
  assert.deepEqual(inject, ['tools'])
  assert.deepEqual([...TOOL_NAMES], [TOOL])
  assert.deepEqual([...mock.tools.keys()], [TOOL])

  const tool = mock.tools.get(TOOL)
  assert.equal(typeof tool.description, 'string')
  assert.ok(tool.description.length > 100)
  assert.match(tool.description, /不进行 DRG\/DIP 分组/)
  assert.match(tool.description, /不做临床判断/)
  assert.match(tool.description, /不构成医保结算或法律结论/)
  assert.match(tool.description, /不落盘/)
  assertSupportedSchema(tool.parameters, 'parameters')
  assertSupportedSchema(tool.output.schema, 'output.schema')
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(typeof tool.execute, 'function')
  assert.deepEqual(tool.parameters.required, ['claim'])
  assert.deepEqual(tool.parameters.properties.format.enum, ['markdown', 'json'])
  assert.equal(tool.parameters.properties.claim.type, 'object')

  assert.equal(mock.effects.length, 1)
  assert.match(mock.effects[0].label, /dsh-insurance-claim/)
  mock.effects[0].cleanup()
  assert.equal(mock.tools.size, 0)

  // Invalid config fails activation loudly; null config falls back to defaults.
  assert.throws(() => apply(mockContext().ctx, { tolerance: -1 }), /invalid dsh-insurance-claim config/)
  assert.throws(() => apply(mockContext().ctx, { tolerance: '0.01' }), /invalid dsh-insurance-claim config/)
  assert.throws(() => apply(mockContext().ctx, { tolerance: NaN }), /invalid dsh-insurance-claim config/)
  assert.throws(() => apply(mockContext().ctx, []), /config must be an object/)
  const defaulted = setupPlugin(null)
  assert.equal(defaulted.tools.has(TOOL), true)
  assert.equal(DEFAULT_TOLERANCE, 0.01)
})

// ---------------------------------------------------------------------------
// Output schema and execution through the tool
// ---------------------------------------------------------------------------

test('output schema is a strict DSH-subset contract for success, warning, error and failure outputs', async () => {
  const mock = setupPlugin()
  const tool = mock.tools.get(TOOL)
  assertSupportedSchema(tool.output.schema)

  const clean = await callTool(mock.tools, TOOL, { claim: validClaim() })
  assert.equal(clean.value.ok, true)
  assert.equal(clean.value.clean, true)
  assert.equal(clean.text, clean.value.markdown)

  const json = await callTool(mock.tools, TOOL, { claim: validClaim(), format: 'json' })
  assert.equal('markdown' in json.value, false)
  assert.deepEqual(JSON.parse(json.text), json.value)

  const warned = await callTool(mock.tools, TOOL, { claim: warningClaim() })
  assert.equal(warned.value.ok, true)
  assert.equal(warned.value.clean, false)
  assert.deepEqual(warned.value.summary, { errors: 0, warnings: 1 })
  assert.ok(warned.value.findings.some((finding) => finding.severity === 'warning'))

  const errored = await callTool(mock.tools, TOOL, { claim: errorClaim() })
  assert.equal(errored.value.ok, true)
  assert.equal(errored.value.clean, false)
  assert.deepEqual(errored.value.summary, { errors: 1, warnings: 0 })
  assert.ok(errored.value.findings.some((finding) => finding.severity === 'error'))

  const failed = await callTool(mock.tools, TOOL, { claim: { items: [] } })
  assert.deepEqual(failed.value, { ok: false, error: 'totals is required' })
  assert.match(failed.text, /^insurance_claim_check 失败：totals is required$/)

  // The output schema is meaningful, not an unconstrained object:
  assert.ok(schemaErrors(tool.output.schema, { ok: 'yes' }).length > 0)
  assert.ok(schemaErrors(tool.output.schema, { ok: true, claimId: 5 }).length > 0)
  assert.ok(schemaErrors(tool.output.schema, {
    ok: true,
    findings: [{ code: 'X', severity: 'info', message: 'm', expected: null, actual: null, difference: null }],
  }).length > 0)
  assert.ok(schemaErrors(tool.output.schema, {
    ok: true, claimId: null, findings: [], summary: { errors: 0, warnings: 0 }, clean: true, extra: 1,
  }).length > 0)
  assert.ok(schemaErrors(tool.output.schema, { ok: true, findings: 'none' }).length > 0)
  assert.ok(schemaErrors(tool.output.schema, { ok: true, summary: { errors: 0 } }).length > 0)

  // Parameters schema rejects missing claim and invalid format values.
  assert.ok(schemaErrors(tool.parameters, {}).length > 0)
  assert.ok(schemaErrors(tool.parameters, { claim: {}, format: 'xml' }).length > 0)
  assert.deepEqual(schemaErrors(tool.parameters, { claim: {}, format: 'json', tolerance: 0.01 }), [])
})

test('tool executes checks, honors config tolerance and per-call overrides', async () => {
  const defaultMock = setupPlugin()
  const near = claimWithItemDiff(0.02)

  // Default tolerance 0.01: 0.01 passes, 0.02 fails.
  const atTolerance = await callTool(defaultMock.tools, TOOL, { claim: claimWithItemDiff(0.01) })
  assert.equal(atTolerance.value.clean, true)
  const defaultResult = await callTool(defaultMock.tools, TOOL, { claim: near })
  assert.deepEqual(defaultResult.value.findings.map((finding) => finding.code), ['ITEM_AMOUNT_MISMATCH'])

  // Config tolerance 0.05 makes the 0.02 difference clean.
  const tolerantMock = setupPlugin({ tolerance: 0.05 })
  const relaxed = await callTool(tolerantMock.tools, TOOL, { claim: near })
  assert.equal(relaxed.value.clean, true)

  // Per-call tolerance overrides config in both directions.
  const strict = await callTool(tolerantMock.tools, TOOL, { claim: near, tolerance: 0.001 })
  assert.deepEqual(strict.value.findings.map((finding) => finding.code), ['ITEM_AMOUNT_MISMATCH'])
  const relaxedByCall = await callTool(defaultMock.tools, TOOL, { claim: near, tolerance: 0.05 })
  assert.equal(relaxedByCall.value.clean, true)

  // Explicit tolerance 0 still absorbs IEEE-754 noise (3 × 0.1 = 0.30000000000000004).
  const noisy = {
    items: [{ code: 'A01', quantity: 3, unitPrice: 0.1, amount: 0.3 }],
    totals: { itemsTotal: 0.3, fundPayment: 0.3, selfPay: 0, total: 0.3 },
  }
  const zeroTol = await callTool(defaultMock.tools, TOOL, { claim: noisy, tolerance: 0 })
  assert.equal(zeroTol.value.clean, true)

  // Markdown (default) and JSON formats; tool output matches the library API.
  const claim = validClaim()
  const mdResult = await callTool(defaultMock.tools, TOOL, { claim })
  assert.deepEqual(mdResult.value, checkClaim(claim))
  assert.equal(mdResult.text, mdResult.value.markdown)
  const jsonResult = await callTool(defaultMock.tools, TOOL, { claim, format: 'json' })
  assert.equal(jsonResult.value.markdown, undefined)
  assert.deepEqual(JSON.parse(jsonResult.text), jsonResult.value)
})

test('tool converts invalid inputs and arguments into { ok:false, error } without throwing', async () => {
  const mock = setupPlugin()
  const tool = mock.tools.get(TOOL)
  const cases = [
    [{}, /claim is required/],
    [null, /claim is required/],
    [[], /claim is required/],
    ['claim', /claim is required/],
    [{ claim: null }, /claim must be a JSON object/],
    [{ claim: [] }, /claim must be a JSON object/],
    [{ claim: { items: 'x', totals: zeroTotals() } }, /items must be an array/],
    [{ claim: { items: [], totals: { itemsTotal: 0, fundPayment: 0, selfPay: 0 } } }, /totals\.total is required/],
    [{
      claim: { items: [{ code: 'A', quantity: '1', unitPrice: 1, amount: 1 }], totals: zeroTotals() },
    }, /items\[0\]\.quantity must be a finite number/],
    [{ claim: validClaim(), format: 'xml' }, /format must be "markdown" or "json"/],
    [{ claim: validClaim(), tolerance: -0.01 }, /tolerance must be a finite number >= 0/],
    [{ claim: validClaim(), tolerance: '0.01' }, /tolerance must be a finite number >= 0/],
    [{ claim: validClaim(), tolerance: NaN }, /tolerance must be a finite number >= 0/],
    [{ claim: validClaim(), tolerance: Infinity }, /tolerance must be a finite number >= 0/],
  ]
  for (const [args, pattern] of cases) {
    let value
    await assert.doesNotReject(async () => { value = await tool.execute(args, {}) })
    assert.equal(value.ok, false)
    assert.equal(typeof value.error, 'string')
    assert.match(value.error, pattern)
    assert.deepEqual(Object.keys(value).sort(), ['error', 'ok'])
    assert.deepEqual(schemaErrors(tool.output.schema, value), [])
    const blocks = tool.output.render(args, value)
    assert.equal(blocks.length, 1)
    assert.match(blocks[0].text, /^insurance_claim_check 失败：/)
  }

  // Even an unexpected internal failure (a throwing getter) is contained.
  const evil = { get items() { throw new Error('unexpected boom') } }
  const contained = await tool.execute({ claim: evil }, {})
  assert.equal(contained.ok, false)
  assert.match(contained.error, /unexpected boom/)
  assert.deepEqual(schemaErrors(tool.output.schema, contained), [])

  // Raw library contract: safeCheckClaim never throws; checkClaim throws ClaimInputError.
  assert.equal(safeCheckClaim(null).ok, false)
  assert.equal(safeCheckClaim(undefined).ok, false)
  assert.throws(() => checkClaim(null), ClaimInputError)
  assert.throws(() => checkClaim(undefined), ClaimInputError)
})

// ---------------------------------------------------------------------------
// Purity / zero dependencies
// ---------------------------------------------------------------------------

test('plugin is pure JS with zero runtime dependencies and no network or filesystem imports', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'))
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.peerDependencies, undefined)
  assert.equal(pkg.optionalDependencies, undefined)
  for (const file of ['index.js', 'lib/claim.mjs']) {
    const source = await readFile(new URL(file, ROOT), 'utf8')
    assert.equal(/\bfrom\s+['"]node:/.test(source), false, `${file} must not import node:* modules`)
    assert.equal(/\brequire\s*\(/.test(source), false, `${file} must not use require()`)
    assert.equal(/\bfetch\s*\(/.test(source), false, `${file} must not call fetch()`)
    assert.equal(
      /\b(?:readFile|writeFile|appendFile|createWriteStream|mkdir|unlink|rm)\s*\(/.test(source),
      false,
      `${file} must not touch the filesystem`,
    )
    const imports = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1])
    for (const specifier of imports) {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), `${file}: unexpected import "${specifier}"`)
    }
  }
})

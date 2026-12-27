/**
 * dsh-insurance-claim — Host-only Cordis plugin exposing one model-visible
 * tool, `insurance_claim_check`.
 *
 * The tool performs deterministic arithmetic and internal-consistency checks
 * on an inline insurance settlement checklist / DRG-DIP claim JSON object. It
 * does not group DRG/DIP cases, make clinical judgements, interpret local
 * insurance policy, read files, write files, or use the network. All check
 * logic lives in lib/claim.mjs; this file only adapts it to the DSH tool
 * contract (JSON-Schema-subset parameters/output, render, error containment).
 */
import {
  DEFAULT_TOLERANCE,
  TOOL_NAME,
  checkClaim,
  errorMessage,
  resolveTolerance,
} from './lib/claim.mjs'

export const name = 'dsh-insurance-claim'
export const inject = ['tools']
export const TOOL_NAMES = Object.freeze([TOOL_NAME])

// ---------------------------------------------------------------------------
// Tool schemas.
//
// DSH accepts a JSON-Schema subset: one scalar `type` per node (or exact-one
// `oneOf`), object `properties`/`required`/boolean `additionalProperties`,
// array `items`, scalar `enum`/`const`, plus annotations (description/title/
// default/examples). No `$ref`, `minimum`, `format`, `pattern`, type arrays,
// or `anyOf`/`allOf`.
//
// `claim` is an open object in the parameter schema: all field-level rules are
// enforced by lib/claim.mjs so that malformed claims come back as
// `{ ok: false, error }` from execute instead of a host-level schema error.
// The full nesting is documented in `claim.description` and README.md.
// ---------------------------------------------------------------------------

const FINDING_VALUE_SCHEMA = {
  oneOf: [{ type: 'number' }, { type: 'string' }, { type: 'null' }],
  description: '期望值/实际值：算术核对为数字，格式/完整性提示为字符串，非比较类告警为 null。',
}

const FINDING_DIFFERENCE_SCHEMA = {
  oneOf: [{ type: 'number' }, { type: 'null' }],
  description: 'difference = actual - expected（按 6 位小数取整）；非数值比较为 null。',
}

const FINDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'severity', 'message', 'expected', 'actual', 'difference'],
  properties: {
    code: { type: 'string', description: '稳定 finding 代码，如 ITEM_AMOUNT_MISMATCH、ITEM_DUPLICATE。' },
    severity: { type: 'string', enum: ['error', 'warning'], description: 'error = 算术/一致性不一致；warning = 提示类告警。' },
    message: { type: 'string', description: '面向人工复核的中文说明，含项目序号/编码等定位信息。' },
    expected: FINDING_VALUE_SCHEMA,
    actual: FINDING_VALUE_SCHEMA,
    difference: FINDING_DIFFERENCE_SCHEMA,
  },
}

const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['errors', 'warnings'],
  properties: {
    errors: { type: 'integer', description: 'error 级 finding 数量。' },
    warnings: { type: 'integer', description: 'warning 级 finding 数量。' },
  },
}

export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', description: 'true = 输入有效并完成核对；false = 输入/参数无效，仅附 error。' },
    claimId: { oneOf: [{ type: 'string' }, { type: 'null' }], description: '清单编号；未提供时为 null。' },
    findings: { type: 'array', items: FINDING_SCHEMA, description: '差异清单（顺序固定，见 README）。' },
    summary: SUMMARY_SCHEMA,
    clean: { type: 'boolean', description: 'errors === 0 && warnings === 0 时为 true。' },
    markdown: { type: 'string', description: 'format=markdown 时的中文核对底稿；format=json 时省略。' },
    error: { type: 'string', description: 'ok=false 时的错误说明（单行）。' },
  },
}

export const PARAMETERS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claim: {
      type: 'object',
      description:
        '医保结算清单/DRG-DIP 核对输入（JSON 对象）。字段：claimId?（字符串）、period?（如 "2026-11"）、' +
        'patient?{maskedId?}（只读取 maskedId，其余字段忽略且不回显）、' +
        'drg?{groupCode?, weight?, rate?, coefficient?}（coefficient 缺省按 1）、' +
        'items[]{code, name?, category?, quantity, unitPrice, amount}（必须为数组，可为空 []；' +
        'code 为必填非空字符串，quantity/unitPrice/amount 为必填有限数字）、' +
        'totals{itemsTotal, fundPayment, selfPay, total}（四项均必填且为有限数字）、' +
        'policy?{deductible?, reimbursementRate?, cap?}（reimbursementRate 用 0–1 小数，0.8 表示 80%；' +
        'deductible/cap ≥ 0）。所有金额单位为元。可选字段传 null 视为未提供；未知字段忽略。',
    },
    tolerance: {
      type: 'number',
      description: '金额比较容差（元），默认取插件配置（0.01）；须为 ≥ 0 的有限数。',
    },
    format: {
      type: 'string',
      enum: ['markdown', 'json'],
      description: '输出格式：markdown（默认）返回核对底稿 markdown 与结构化字段；json 不返回 markdown 字段。',
    },
  },
  required: ['claim'],
}

// ---------------------------------------------------------------------------
// Tool
// ---------------------------------------------------------------------------

function inputObject(args) {
  return args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {}
}

function mergeSignals(fiberSignal, execSignal) {
  const signals = [fiberSignal, execSignal].filter(Boolean)
  if (signals.length === 0) return undefined
  if (signals.length === 1) return signals[0]
  return typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0]
}

function makeCheckTool(settings, fiberSignal) {
  return {
    name: TOOL_NAME,
    description: [
      '医保结算清单 / DRG-DIP 算术与一致性核对（dsh-insurance-claim）。',
      '只做确定性算术核对与提示：逐项核对 amount ≈ quantity × unitPrice、items 金额合计 ≈ totals.itemsTotal、',
      'totals.total ≈ totals.fundPayment + totals.selfPay、fundPayment/selfPay 非负；',
      '并按 README 公式核对可选的 policy 字段与 DRG 参数（weight × rate × coefficient 与 fundPayment 的差异仅为 warning 提示）。',
      '不进行 DRG/DIP 分组，不做临床判断，不解释当地医保政策，不构成医保结算或法律结论，不替代官方结算系统/分组器。',
      '输入为内联 JSON（不读文件、不联网、不落盘）；请只传入脱敏样例（patient 仅填 maskedId，勿传真实姓名/证件号）。',
      '默认返回中文「核对底稿」Markdown（项目明细表、总额核对、可选政策/DRG 测算、差异清单、免责声明）与结构化 findings；',
      'format=json 时只返回结构化结果。输入/参数无效时返回 { ok: false, error }，不抛异常。',
    ].join(''),
    isConcurrencySafe: () => true,
    parameters: PARAMETERS_SCHEMA,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        if (typeof value.error === 'string') {
          return [{ type: 'text', text: `insurance_claim_check 失败：${value.error}` }]
        }
        if (typeof value.markdown === 'string') {
          return [{ type: 'text', text: value.markdown }]
        }
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, exec) {
      try {
        const signal = mergeSignals(fiberSignal, exec?.signal)
        if (signal?.aborted) return { ok: false, error: 'insurance_claim_check aborted' }
        const input = inputObject(args)
        const tolerance = input.tolerance === undefined || input.tolerance === null
          ? settings.tolerance
          : input.tolerance
        const format = input.format === undefined || input.format === null ? 'markdown' : input.format
        return checkClaim(input.claim, { tolerance, format })
      } catch (error) {
        // Everything (including malformed claims and unexpected failures) is
        // contained here: the tool returns { ok:false, error } to the model.
        return { ok: false, error: errorMessage(error) }
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Config and Cordis entry
// ---------------------------------------------------------------------------

function normalizeConfig(config) {
  if (config === undefined || config === null) return { tolerance: DEFAULT_TOLERANCE }
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('dsh-insurance-claim config must be an object')
  }
  try {
    return { tolerance: resolveTolerance(config.tolerance) }
  } catch (error) {
    throw new Error(`invalid dsh-insurance-claim config: ${errorMessage(error)}`)
  }
}

/**
 * Apply the dsh-insurance-claim bundle row.
 * @param {object} ctx Cordis host plugin context (requires `tools`)
 * @param {{ tolerance?: number }} [config] row config: tolerance (元, default 0.01)
 */
export function apply(ctx, config = {}) {
  const fiberSignal = ctx?.fiber?.signal
  if (fiberSignal?.aborted) return
  const settings = normalizeConfig(config)
  const tool = makeCheckTool(settings, fiberSignal)
  ctx.effect(() => {
    const dispose = ctx.tools.register(tool)
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }, 'dsh-insurance-claim: insurance_claim_check tool')
}

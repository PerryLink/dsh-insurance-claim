# dsh-insurance-claim 配置、工具参数与检查项参考

## 插件配置（`cordis.patch.yml`）

本插件在 `apply(ctx, config)` 中手动校验配置，非法值会导致激活失败：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `tolerance` | `0.01` | 默认金额比较容差（元，须为 ≥ 0 的有限数，`0` 允许）；调用工具时可通过 `tolerance` 参数覆盖 |

## 工具参数（`insurance_claim_check`）

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `claim` | object | 是 | — | 医保结算清单 JSON 对象（必填 `items[]` 与 `totals` 四项；可选 `claimId`、`period`、`patient.maskedId`、`policy`、`drg`） |
| `tolerance` | number | 否 | 插件配置值（`0.01`） | 金额容差（元），采用 `\|actual - expected\| <= tolerance + 1e-9` |
| `format` | `"markdown"` \| `"json"` | 否 | `"markdown"` | `markdown` 附带中文核对底稿字段 `markdown`；`json` 省略 `markdown` |

### 输入 Schema 约束

- `items` 必须为数组（允许 `[]`），每项必填 `code`（非空字符串）、`quantity`、`unitPrice`、`amount`（有限数字，不接受数字字符串或布尔）；`name` / `category` 可选。
- `totals` 四项 `itemsTotal`、`fundPayment`、`selfPay`、`total` 均必填且为有限数字。
- `policy.reimbursementRate` 仅接受 `0–1` 小数（如 `0.8` 表示 80%）；`deductible` 与 `cap` 须 ≥ 0。
- `patient` 仅读取 `maskedId`，其余字段与所有未知字段均静默忽略且不回显。
- 校验失败不抛异常，统一返回 `{ ok: false, error }`；若中间计算溢出 IEEE-754 有限范围，返回 `{ ok: false, error: "... numeric overflow" }`。

## 16 项检查代码

`clean = (summary.errors === 0 && summary.warnings === 0)`；结果按固定顺序排列，报告数值四舍五入至 6 位小数：

| 代码 | 级别 | 触发条件 / 公式 |
| --- | --- | --- |
| `ITEM_AMOUNT_MISMATCH` | error | `\|amount - quantity × unitPrice\| > tolerance` |
| `ITEM_NEGATIVE` | warning | `quantity`、`unitPrice` 或 `amount` `< 0` |
| `ITEM_ZERO_QUANTITY` | warning | `quantity === 0` |
| `ITEM_ZERO_AMOUNT` | warning | `amount === 0` |
| `ITEM_DUPLICATE` | warning | 同 `code`（trim 后）、同 `quantity`、同 `amount` 出现 ≥ 2 次 |
| `ITEMS_TOTAL_MISMATCH` | error | `\|totals.itemsTotal - Σ items[].amount\| > tolerance` |
| `TOTAL_MISMATCH` | error | `\|totals.total - (fundPayment + selfPay)\| > tolerance` |
| `FUND_PAYMENT_NEGATIVE` | error | `totals.fundPayment < 0` |
| `SELF_PAY_NEGATIVE` | error | `totals.selfPay < 0` |
| `POLICY_FUND_MISMATCH` | error | `expectedFundPayment = min(max(0, itemsTotal - deductible) × reimbursementRate, cap)`（无 `cap` 时不封顶），与 `fundPayment` 差额超容差 |
| `POLICY_INCOMPLETE` | warning | 提供 `policy` 但未同时提供 `deductible` 与 `reimbursementRate` |
| `POLICY_CAP_EXCEEDED` | warning | `policy` 不完整但提供 `cap`，且 `fundPayment - cap > tolerance` |
| `DRG_INCOMPLETE` | warning | 提供 `drg` 数值字段之一但未同时提供 `weight` 与 `rate` |
| `DRG_NEGATIVE` | warning | `drg.weight`、`rate` 或 `coefficient` `< 0` |
| `GROUP_CODE_FORMAT` | warning | `drg.groupCode` 非空且不匹配宽松形态正则 `^[A-Za-z0-9]{1,16}([-_][A-Za-z0-9]{1,16}){0,3}$`（总长 2–40 且含至少 1 位数字） |
| `DRG_FUND_PAYMENT_DIFF` | warning | `drgPayment = weight × rate × coefficient`（`coefficient` 默认 `1`）与 `fundPayment` 差额超容差（仅提示，不判错） |

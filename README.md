# dsh-insurance-claim

DeepSeek Harness 的**医保结算清单 / DRG-DIP 算术与一致性核对**插件（MVP `0.1.1`，host-only、纯 JS、零运行时依赖、无构建、不联网、不落盘）。

> **声明 / Disclaimer**：本项目是 PerryLink 社区插件，**与 DeepSeek 官方无关联（not affiliated with DeepSeek）**。DeepSeek、DeepSeek Harness 等名称归其各自权利人所有。许可证：Apache-2.0。
>
> **它不替代官方医保结算 / DRG/DIP 分组**：本插件只对调用方传入的 JSON 做算术与内部一致性核对，**不做 DRG/DIP 分组、不做临床判断、不解释当地医保政策、不构成医保结算或法律结论**，也不替代官方医保结算系统、分组器及主管部门的结果。请以官方结果和人工复核为准。
>
> **当前验证状态（2026-12-19）**：`npm test` **28/28 通过**；**不提供 CLI**（无 `bin/`、无独立命令，仅工具 `insurance_claim_check`）；临时 profile 安装/卸载 smoke 通过，**未在运行中的 DSH profile 中激活/调用验证**；无 icon/locale 显示元数据。
>
> **npm 发布状态（2026-12-19）**：已发布 [`dsh-insurance-claim@0.1.1`](https://www.npmjs.com/package/dsh-insurance-claim)（首次发布，手工 token，**无 npm provenance / OIDC 证明**）；GitHub tag/Release 为 `v0.1.1`。英文说明见 [README-en.md](README-en.md)。

最近一次核验：DeepSeek Harness `dsh-v0.3.0-rc.4`（2026-12-18）。

## 它是什么

暴露一个模型可见工具 `insurance_claim_check`：接收一份内联医保结算清单 / DRG-DIP 结算的 JSON（`claim`），逐项核对金额算术、合计与总额构成、可选的 `policy` 字段与 `drg` 参数，输出：

- 结构化 `findings`（每条含 `code`、`severity`、`message`、`expected`、`actual`、`difference`）与 `summary`、`clean`；
- 默认同时生成中文**核对底稿** Markdown：项目明细表、总额核对、政策字段核对（如有）、DRG 测算（如有）、差异清单、免责声明。

**它不做什么**：不抓取/读取任何文件或数据库，不联网，不调用模型，不写盘，不保存患者信息；不查 DRG/DIP 分组器或编码目录，不做临床合理性判断，不判断是否「违规/合规/骗保」，不校验发票/收费目录/价格政策，不做多期或重复 claim 比对。

## 安装与启用（临时 profile smoke 通过；真实 DSH GUI 未验证）

```sh
# npm 渠道（0.1.1）
dsh plugin --profile web add dsh-insurance-claim

# 或本地 tarball 渠道
npm pack
dsh plugin --profile web add ./dsh-insurance-claim-0.1.1.tgz
```

2026-12-19：在临时 `DSH_HOME` 的临时 profile 中执行 `dsh plugin --profile smoke add ./dsh-insurance-claim-0.1.1.tgz` 安装成功（pnpm 输出 `+ dsh-insurance-claim 0.1.1`），并已卸载；`dsh --profile smoke --dump-config` 在 DSH `0.3.0-rc.4` 下成功把本包组合进 profile（`- id: dsh-insurance-claim`）。**真实 GUI 会话中的激活与工具调用仍未验证。**

本包是标准 DSH host-only bundle：

- `package.json` 声明 `dsh: { manifestVersion: 1, bundle: { patch: "./cordis.patch.yml" } }`；`cordis.patch.yml` 插入 id/name 为 `dsh-insurance-claim` 的 Host 行，默认 `tolerance: 0.01`。
- 通过 DSH 的插件安装入口（Plugin Manager / `install_bundle`）安装本目录或打包产物；具体激活流程以宿主版本为准。**本版本未在运行中的 DSH profile 里执行安装/激活验证**（未验证）；本地仅用 Node `node --test` 与 checkout 的 JSON-Schema/版本范围校验做了离线验证（见「验证与未验证」）。
- 无 Client/UI 入口、无 icon / `locale/*.json` 显示元数据：插件列表会回退到包名/描述/默认图标，显示效果**未验证**。
- 无 `Config` schema 导出；配置在 `apply(ctx, config)` 内手动校验，非法值会使激活失败并抛错。

## 工具与配置

### 工具 `insurance_claim_check`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `claim` | object | 是 | 核对输入，schema 见下节；必须是 JSON 对象 |
| `tolerance` | number | 否 | 金额比较容差（元）；默认取配置（`0.01`）；须为 ≥ 0 的有限数，`0` 允许 |
| `format` | `markdown` \| `json` | 否 | 默认 `markdown`：返回 `markdown` 字段；`json`：不返回 `markdown` 字段。两种格式都返回结构化字段 |

工具**不抛异常**：输入/参数校验失败统一返回 `{ "ok": false, "error": "..." }`；`render` 对错误输出 `insurance_claim_check 失败：<error>`。

### 插件配置（`cordis.patch.yml`）

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `tolerance` | `0.01` | 默认金额容差（元）；工具调用可用 `tolerance` 参数覆盖。须为 ≥ 0 的有限数，否则 `apply` 抛错、激活失败 |

## 输入 schema（`claim`）

```jsonc
{
  "claimId": "CLM-2026-11-001",          // 可选，字符串
  "period": "2026-11",                   // 可选，字符串
  "patient": { "maskedId": "P-****-001" }, // 可选，只读取 maskedId
  "drg": {                               // 可选；任一项非空即视为提供 drg
    "groupCode": "AB12-34",              // 可选，字符串
    "weight": 1.2,                       // 可选，有限数字
    "rate": 1000,                        // 可选，有限数字（元）
    "coefficient": 1                     // 可选，有限数字；缺省按 1 计
  },
  "items": [                             // 必填数组；可为 []；每项：
    { "code": "A01", "name": "血常规", "category": "检验",
      "quantity": 2, "unitPrice": 10, "amount": 20 }
  ],
  "totals": {                            // 必填；四项均必填且为有限数字
    "itemsTotal": 320, "fundPayment": 240, "selfPay": 80, "total": 320
  },
  "policy": {                            // 可选；任一项非空即视为提供 policy
    "deductible": 200,                   // 可选，≥ 0
    "reimbursementRate": 0.8,            // 可选，0–1 小数（0.8 = 80%）
    "cap": 500                           // 可选，≥ 0
  }
}
```

校验规则（违反返回 `{ ok: false, error }`，不产生 `findings`）：

- `claim` 必须是 JSON 对象；`items` 必须是数组（可为空 `[]`，不可缺失或为 `null`）；`totals` 必须齐备，四项 `itemsTotal`/`fundPayment`/`selfPay`/`total` 均须为有限数字。
- 每个 item：`code` 必填非空字符串（会 `trim`）；`quantity`/`unitPrice`/`amount` 必填有限数字；`name`/`category` 可选，若提供须为字符串。
- 数值不接受数字字符串（如 `"20"`）、布尔、`NaN`、`Infinity`；`null` 对必填字段视为缺失。
- 可选字段（`claimId`/`period`/`patient.maskedId`/`drg.*`/`policy.*`/`item.name`/`item.category`）传 `null` 视为未提供；字符串会 `trim`，空串视为未提供；`drg`/`policy` 全为空视为未提供。
- `policy.reimbursementRate` 只接受 **0–1 小数**（`0.8` 表示 80%）；传 `80` 会返回校验错误，避免 80 倍误算。`deductible`/`cap` 须 ≥ 0；非法值返回校验错误。
- 未知字段一律忽略，且**不会回显**到输出或底稿（包括 `patient` 中除 `maskedId` 外的字段）。
- `drg.weight`/`rate`/`coefficient` 允许为负以触发 warning（见下），但必须是有限数字；`drg.groupCode` 非字符串会返回校验错误。

## 检查项与 finding 代码

`severity` 只有 `error`（算术/一致性不一致）与 `warning`（提示类）。`clean = (summary.errors === 0 && summary.warnings === 0)`；即只要有任何 warning，`clean` 也为 `false`。

### 公式与比较约定

- **容差比较**：`|actual - expected| <= tolerance + 1e-9`。`tolerance` 默认 `0.01` 元，可由工具参数或插件配置覆盖。`1e-9` 仅用于吸收 IEEE-754 浮点噪声（例如 `3 × 0.1 = 0.30000000000000004` 在 `tolerance=0` 时仍视为相等）。
- **数值报告**：`difference = actual - expected`；`expected`/`actual`/`difference` 在输出中按 6 位小数四舍五入（`-0` 归一为 `0`）；Markdown 中金额至少显示 2 位小数（必要时最多 6 位）。
- **非数值类 finding**：`expected`/`actual`/`difference` 使用 `null`（完整性/格式提示的 `expected`/`actual` 可为说明字符串；`difference` 始终为数字或 `null`）。
- **确定性**：同一输入 + 同一容差恒得同一 `findings` 与同一 Markdown；输出不含时间戳、随机数或宿主状态。`findings` 顺序固定：items 逐项（金额差异 → 负数 → 零数量 → 零金额）→ 重复项 → items 合计 → 总额构成 → 基金/自付非负 → policy → DRG（编码形态 → 参数不完整 → 负数 → 基金支付对照）。

### 检查项

| code | severity | 触发条件与公式 | expected / actual / difference |
|---|---|---|---|
| `ITEM_AMOUNT_MISMATCH` | error | 每个 item：`\|amount - quantity × unitPrice\| > tolerance` | `quantity × unitPrice` / `amount` / `amount - expected` |
| `ITEM_NEGATIVE` | warning | item 的 `quantity`、`unitPrice`、`amount` 任一字段 `< 0`（每个负字段各一条） | `0` / 该字段值 / 该字段值 |
| `ITEM_ZERO_QUANTITY` | warning | item 的 `quantity === 0` | `null` / `0` / `null` |
| `ITEM_ZERO_AMOUNT` | warning | item 的 `amount === 0`（`quantity=0` 且 `amount=0` 时与上一条同时出现） | `null` / `0` / `null` |
| `ITEM_DUPLICATE` | warning | 同 `code`（trim 后）且同 `quantity` 且同 `amount` 的项目出现 ≥ 2 次；**每个重复组一条**，`message` 列出全部序号（如 `#1、#2`） | `null` / `null` / `null` |
| `ITEMS_TOTAL_MISMATCH` | error | `\|totals.itemsTotal - Σ items[].amount\| > tolerance` | `Σ items[].amount` / `totals.itemsTotal` / `actual - expected` |
| `TOTAL_MISMATCH` | error | `\|totals.total - (totals.fundPayment + totals.selfPay)\| > tolerance` | `fundPayment + selfPay` / `totals.total` / `actual - expected` |
| `FUND_PAYMENT_NEGATIVE` | error | `totals.fundPayment < 0` | `0` / `fundPayment` / `fundPayment` |
| `SELF_PAY_NEGATIVE` | error | `totals.selfPay < 0` | `0` / `selfPay` / `selfPay` |
| `POLICY_FUND_MISMATCH` | error | 见下「policy 公式」；`\|totals.fundPayment - expectedFundPayment\| > tolerance` | `expectedFundPayment` / `fundPayment` / `actual - expected` |
| `POLICY_INCOMPLETE` | warning | 提供了 `policy` 但未同时提供 `deductible` 与 `reimbursementRate` | 要求说明字符串 / `仅提供：…` / `null` |
| `POLICY_CAP_EXCEEDED` | warning | policy 公式不完整（缺 `deductible` 或 `reimbursementRate`）且提供了 `cap`，并且 `fundPayment - cap > tolerance` | `cap` / `fundPayment` / `fundPayment - cap` |
| `DRG_INCOMPLETE` | warning | 提供了 `drg.weight`/`rate`/`coefficient` 中至少一项，但未同时提供 `weight` 与 `rate` | 要求说明字符串 / `仅提供：…` / `null` |
| `DRG_NEGATIVE` | warning | `drg.weight`/`rate`/`coefficient` 任一字段 `< 0`（每个负字段各一条） | `0` / 该字段值 / 该字段值 |
| `GROUP_CODE_FORMAT` | warning | `drg.groupCode` 非空且不符合常见形态正则（见下） | 形态说明字符串 / `groupCode` / `null` |
| `DRG_FUND_PAYMENT_DIFF` | warning | `weight` 与 `rate` 均提供（`coefficient` 缺省 1）且 `\|totals.fundPayment - drgPayment\| > tolerance`；**仅提示，不判错** | `drgPayment` / `fundPayment` / `actual - expected` |

### policy 公式（通用算术模板，不是医保政策解释）

当 `policy.deductible` 与 `policy.reimbursementRate` **同时**提供时：

```text
expectedFundPayment = min( max(0, totals.itemsTotal - deductible) × reimbursementRate, cap )
```

- `cap` 未提供时不封顶（即 `expectedFundPayment = max(0, totals.itemsTotal - deductible) × reimbursementRate`）；`max(0, …)` 表示低于起付线时按 0 计。
- 只与 `totals.fundPayment` 对照（差额超 `tolerance` 报 `POLICY_FUND_MISMATCH` error），**不与 `totals.total` 对照**（`total` 含个人自付）。
- 公式直接使用**申报的** `totals.itemsTotal`（不是重算的 items 合计）；若 `itemsTotal` 本身与 items 合计不一致，会另有 `ITEMS_TOTAL_MISMATCH`。
- `policy` 不完整时：报 `POLICY_INCOMPLETE` warning；若仅给了 `cap` 且 `fundPayment` 超出 cap，再报 `POLICY_CAP_EXCEEDED` warning（仅上限提示）。
- **不要臆造医保政策**：不同统筹区/险种/医院的起付线、报销比例、封顶线、目录内外分类、乙类先行自付等规则各不相同。本公式只是一个可核对的简单算术模板；当地政策不是这个形式时，请勿用本检查下结论，或只把 `policy` 当作你的本地公式输入。

### DRG/DIP 公式（仅算术提示，不判错）

当 `drg.weight` 与 `drg.rate` 均提供时：

```text
drgPayment = weight × rate × coefficient
```

- `coefficient` 未提供时按 `1` 计；只给 `coefficient` 或只给 `weight`/`rate` 之一 → `DRG_INCOMPLETE` warning，不计算。
- `drgPayment` 只与 `totals.fundPayment` 做参考对照：差异超 `tolerance` 报 `DRG_FUND_PAYMENT_DIFF` **warning**（不是 error，不影响 `summary.errors`），并在底稿 DRG 表列出。
- **不与 `totals.total` 对照**：`total = fundPayment + selfPay`，含个人自付，与 DRG 测算值直接比较会误导。底稿仍会展示 `total`，并注明不直接对照。
- **不是 DRG/DIP 分组结果**：本插件不做入组、不核对主诊断/手术/并发症，也不判断 `fundPayment` 是否应等于 `weight × rate × coefficient`（存在统筹区差异、目录外、封顶、分摊等官方口径）。该差异只是提示人工复核。
- `drg.groupCode` 形态提示：仅当非空且不匹配下列宽松正则时给 `GROUP_CODE_FORMAT` warning（**只给 warning，不做编码目录校验或临床判定**）：
  `^[A-Za-z0-9]{1,16}([-_][A-Za-z0-9]{1,16}){0,3}$` 且总长 2–40 且含至少一位数字。例如 `AB12-34`、`AA19`、`DRG-001`、`DIP_2026_01` 通过；`分组一`、`AB 12`、`12/34`、`A`、`AB` 会告警。这只是「常见形态」启发式，不是官方编码规范。
- `drg.weight`/`rate`/`coefficient` 为负 → 各自 `DRG_NEGATIVE` warning，并仍按公式计算（若 `fundPayment` 与结果不符，会再报 `DRG_FUND_PAYMENT_DIFF`）。0 值不单独告警。

### 重复、负数、零值

- **重复项**：同（trim 后）`code` 且同 `quantity` 且同 `amount`，每组报一条 `ITEM_DUPLICATE` warning，不自动去重、不自动改数；同 code 但数量/金额不同不算重复。
- **负数**：item 的 `quantity`/`unitPrice`/`amount` 为负 → 每字段一条 `ITEM_NEGATIVE` warning；`fundPayment`/`selfPay` 为负 → error；DRG 参数为负 → warning。
- **零值**：`quantity === 0` → `ITEM_ZERO_QUANTITY`；`amount === 0` → `ITEM_ZERO_AMOUNT`（两者可同时出现）。`unitPrice === 0` 不单独告警；若导致 `amount === 0` 则由零金额覆盖。

## 输出

成功（`format=markdown`）：

```json
{
  "ok": true,
  "claimId": "CLM-2026-11-001",
  "findings": [
    {
      "code": "ITEM_AMOUNT_MISMATCH",
      "severity": "error",
      "message": "项目 #1（A01）金额与 数量×单价 不一致：申报 25.00 元，重算 2 × 10.00 = 20.00 元，差额 +5.00 元（容差 0.01 元）",
      "expected": 20,
      "actual": 25,
      "difference": 5
    }
  ],
  "summary": { "errors": 1, "warnings": 0 },
  "clean": false,
  "markdown": "# 医保结算清单核对底稿\n..."
}
```

- `claimId`：未提供或为空白时为 `null`（输出 schema 用 `oneOf: [string, null]`）。
- `markdown`：仅 `format=markdown` 出现；`format=json` 省略。
- 失败：`{ "ok": false, "error": "totals is required" }`（仅含 `ok` 与 `error`）。
- 输出 JSON Schema 使用 DSH 工具支持的 JSON-Schema 子集：`type`（单一标量类型）/ `properties` / `required` / `additionalProperties: false` / `items` / 标量 `enum` / 精确匹配的 `oneOf`（仅用于 `number | string | null` 与 `number | null`），无 `$ref`、`minimum`、`pattern`、`anyOf`、`allOf`。完整定义见 [`index.js`](index.js) 的 `OUTPUT_SCHEMA`。

### 核对底稿 Markdown 结构

1. 标题、范围提示、清单编号/期间/脱敏患者标识/容差/结果摘要；
2. `## 项目明细`：`# | 编码 | 名称 | 类别 | 数量 | 单价(元) | 金额(元) | 计算金额(元) | 差额(元)`（items 为空时给出说明）；
3. `## 总额核对`：items 合计 vs `itemsTotal`、`total` vs `fundPayment + selfPay`、`fundPayment`/`selfPay` 非负；
4. `## 政策字段核对（如有）`：公式、参数、代入结果与对照（提供 policy 时）；
5. `## DRG/DIP 测算（如有）`：参数表、`weight × rate × coefficient` 测算值、与 `fundPayment` 差额与「仅提示，不判错」说明（提供 drg 时）；
6. `## 差异清单`：无差异时写明「未发现错误或警告。」；否则按固定顺序列表（级别、代码、说明、期望、实际、差额）；
7. `## 免责声明`与生成说明。

底稿中用户提供的字符串（表格单元与元数据）会做 Markdown 转义（`|` → `\|`、换行 → 空格、`<`/`>`/`&` → HTML 实体），避免破坏表格/结构或注入原始 HTML；不会截断内容。Markdown 不含生成时间，以保证确定性。

## 脱敏与隐私要求（调用方必读）

- 本插件**不联网、不写文件、不落盘、不保存患者信息、无遥测**：只对传入的 `claim` JSON 做内存计算，返回值仅回到工具结果。代码不导入 `node:fs`/`node:http`/`fetch` 等（测试有静态断言）。
- **但仍请先脱敏再调用**：工具参数与结果会进入 DSH 会话记录（由宿主保存），因此不要在 `claim` 中放真实姓名、身份证号、手机号、住址、病历号等直接标识符。`patient` 只填 `maskedId`（如 `P-****-001`）；本插件只读取 `maskedId`，其余 `patient` 字段忽略且不回显。
- 不要将真实患者姓名/证件号写进 `code`、`name`、`category`、`claimId`、`period`、`drg.groupCode` 等会被回显/进入底稿的字段；`message` 与底稿会引用这些字段（以及数值）。
- 未知字段会被忽略且不回显（不构成安全边界：仍建议只传需要的字段）。本插件不负责 DLP/密钥扫描；请自行确保样例已脱敏。
- 不持久化、不共享数据、不请求网络；如需保存底稿，由调用方/用户自行决定并注意存放位置与访问权限。

## 安全、权限与遥测

- **能力面**：host-only 插件，仅注册一个模型可见工具 `insurance_claim_check`；无 Client/UI 入口、无 CLI、无后台/子进程、无持久化、无 `ctx.provide` 服务；仅一个配置项 `tolerance`。
- **文件 / 网络 / 模型**：不导入任何 Node 内建模块，不读写文件、不联网、不调用模型；只在内存中处理传入的 `claim`，输出确定性结果。
- **遥测**：无遥测、无崩溃上报、无使用统计，不向 PerryLink 或任何第三方发送数据。
- **权限**：不申请/调用宿主权限服务或文件/网络能力；工具是否可被调用由宿主的工具策略/审批层决定；本插件没有自己的访问控制或 DLP 层。
- **数据与隐私**：工具参数与结果（含底稿）会进入 DSH 会话记录并由宿主持久化；调用前请按「脱敏与隐私要求」先脱敏。本插件不做脱敏、加密或访问控制。
- **非官方与认证**：社区插件，**不是 DeepSeek 官方插件**，未经官方审核、认证或安全审计；不声称已进入官方市场或获得官方背书；不构成医保结算、法律或合规结论。
- **依赖与构建**：Apache-2.0、零运行时依赖、无构建步骤、无安装脚本；`0.1.1` 首包为手工 token 发布，**无 provenance**。

## 局限（MVP 边界）

- **不做 DRG/DIP 分组**，不做临床判断，不判断诊断/手术/编码是否合理，不做医保/法律/合规结论。
- **不解释医保政策**：`policy` 公式是通用算术模板；没有目录内外、乙类先行自付、医院级别、险种、起付线累计、封顶线口径等真实政策逻辑。`reimbursementRate` 仅接受 0–1 小数。
- **DRG 对照仅 warning**：没有官方「应收基金支付」字段可对照，`fundPayment` 与 `weight × rate × coefficient` 的差异只作提示，可能因当地口径而正常存在。
- **编码格式只是宽松启发式**（不联网查目录/版本/分组器），可能漏报或误报；`groupCode` 可能包含本地自定义形态。
- **单份清单**：不做多期、重复 claim、跨清单、跨患者比对；不检查发票/收费目录/价格目录/进销存等外部数据。
- **绝对容差（元）**而非相对容差；大额/小额场景请按需调整 `tolerance`。
- **浮点与显示**：比较容差为绝对差，报告值按 6 位小数取整；极端超大/超小数值可能超出浮点精度或显示预期，需人工复核。若中间运算（如 `quantity × unitPrice`、求和、`weight × rate × coefficient`）超出 IEEE-754 有限范围，工具返回 `{ ok:false, error: "... numeric overflow" }`，不会输出 `Infinity`/`NaN`。
- **空 items**：允许 `items: []`，但 `totals` 四项仍必须齐备；空 items 且 `itemsTotal=0` 可 clean。
- **不做单位/币种检查**（假定所有数值单位均为元）；不检查负数 `itemsTotal`/`total` 的专门规则（一般由合计/总额等式或 item 规则暴露）。
- 不提供 CLI、不提供 `ctx` 服务（仅一个工具）；不提供历史记录/审计存储；不提供 icon/locale 显示元数据。

## 免责声明

> 免责声明：本底稿由 dsh-insurance-claim 自动生成，仅对传入 JSON 做算术与一致性核对；不进行 DRG/DIP 分组，不做临床判断，不构成医保结算、法律或合规结论，不替代官方医保结算系统、DRG/DIP 分组器及主管部门的结果。policy 公式与 DRG 对照均为通用算术模板/提示，不表示对当地医保政策的解释。请以官方结果和人工复核为准。

## 测试

```sh
cd plugins/dsh-insurance-claim
npm test        # = node --test tests/*.test.mjs
```

- `tests/claim.test.mjs`：有效账单 clean 与底稿内容/确定性；单项金额、items 合计、总额等式错误；容差默认/覆盖/边界/浮点噪声与校验；fundPayment/selfPay 负数；policy 匹配/不一致/cap/max(0)；policy 不完整与 cap 提示；policy 校验；DRG 匹配/系数缺省/不一致仅 warning/与 total 不直接对照；DRG 不完整与负数；groupCode 形态；重复项；负数与零值；空 items；缺字段/非数字输入校验；可选 null 与未知字段/隐私不回显；Markdown 表格/元数据转义；极端数值与溢出错误；finding 固定顺序与确定性。
- `tests/plugin.test.mjs`：manifest/patch/文件布局/零依赖；README 必备声明与代码；Cordis 注册与清理、配置校验；工具参数/输出 schema 符合 DSH 子集且输出经本地镜像校验；工具执行（markdown/json、配置容差与每次覆盖）；无效输入/参数与意外异常均返回 `{ ok:false, error }`；无 `node:*`/网络/文件系统 import。
- `tests/helpers.mjs`：DSH JSON-Schema 子集校验镜像与工具调用辅助。

结果（2026-12-18 复核，本机）：

- Node `v24.22.3`：`node --test tests/*.test.mjs` — **28/28 通过**（2026-12-14 记录：Node `v22.22.3` 同样 **28/28 通过**，覆盖 `engines.node` 两端）。
- 额外离线探针（不在单测内，见交付报告）：用 DSH checkout `0.3.0-rc.2` 自带的 `assertSupportedJsonSchema` / `validateJsonSchemaValue` 校验工具 parameters/output schema 及 11 组代表性输出，全部通过；用其 semver 校验 `engines.dsh`：`0.3.0-rc.2`/`0.2.1`/`0.2.9` 命中，`0.4.0-0` 不命中；`cordis.patch.yml` 经 `js-yaml` 解析通过。
- 2026-12-18 复核：用 DSH checkout（`dsh-v0.3.0-rc.4-258-g9e7a095561`，rc.4 之后）的 `assertSupportedJsonSchema` / `validateJsonSchemaValue` 校验工具 parameters/output schema 与代表性输出（clean、warning、error、format=json、缺字段、非法 tolerance）通过；semver 校验 `engines.dsh: >=0.2.1-0 <0.4.0-0 || >=0.3.0-0 <0.4.0-0` 接受 `0.3.0-rc.4`/`0.3.0`/`0.2.9`/`0.2.1`、拒绝 `0.4.0-0`。

## 验证与未验证（MVP 边界）

本地已验证：

- `node --test` 在 Node 24.22.3 与 Node 22.22.3 下通过（覆盖 `engines.node` 两端）。
- 使用 DSH checkout 的 JSON-Schema 子集校验器验证参数/输出 schema 与代表性输出全部通过；semver 范围实测接受 `0.3.0-rc.4`（及 `0.3.0-rc.2`）、拒绝 `0.4.0-0`（2026-12-18 复核）。
- 代码零运行时依赖，静态断言无 `node:*`/`fetch`/文件系统调用。
- 2026-12-19：首次发布 npm `0.1.1`（手工 token，无 provenance）；临时 profile 安装/卸载 smoke 与 `dsh --profile smoke --dump-config`（DSH `0.3.0-rc.4`）通过。

未验证 / 不包含：

- **未在运行中的 DSH profile 中激活/调用**（仅验证了临时 profile 安装/卸载与配置组合），未验证 Plugin Manager 卡片、详情页、图标、locale、HMR/重启行为；本包未提供 icon/locale 显示元数据。
- 未在运行中的 DSH profile 实跑；未在 `0.3.0-rc.4` 之外的 DSH 版本实跑（`>=0.2.1-0 <0.4.0-0 || >=0.3.0-0 <0.4.0-0` 仅声明范围与 semver 探测）。
- 未在真实医院/医保结算清单数据上验证；公式与 DRG 对照仅按本 README 定义做算术核对，不代表官方口径；未与任何官方分组器/结算系统比对。
- 未实现 `policy` 的复杂政策（目录内外、乙类自付、医院级别、封顶线口径、起付线累计等）；未实现多期/重复 claim 检测、外部目录校验、发票/收费核对、附件解析。
- 未做性能基准（大 items 数量下 Markdown 与 findings 为线性处理）；未验证极端数值/超长字符串/非 UTF-8 输入在宿主中的表现。
- 未验证 Windows/NFS 或不同 Node 版本上的 Markdown 输出字节差异（设计为平台无关，仅字符串拼接与十进制格式化）。

## License

Apache-2.0（见 [LICENSE](LICENSE)）。本项目与 DeepSeek 官方无关联。

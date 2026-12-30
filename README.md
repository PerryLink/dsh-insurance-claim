# dsh-insurance-claim

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) [![DSH plugin](https://img.shields.io/badge/dsh--plugin-✅-green)](https://github.com/topics/dsh-plugin)

[English](README-en.md)

面向 DeepSeek Harness（DSH）的离线医保结算清单 / DRG-DIP 算术与一致性核对插件（host-only 纯 JS、零运行时依赖、不联网、不落盘），逐项核对金额、总额构成、可选通用政策模板与 DRG 测算参数，输出结构化 findings 与中文 Markdown 核对底稿。


### 装完后第一句试试

> 用 `insurance_claim_check` 核对这份已脱敏的医保结算 JSON（仅含 `patient.maskedId`），输出中文 Markdown 核对底稿。

## 简介

`dsh-insurance-claim` 注册单个工具 `insurance_claim_check`，对调用方传入的脱敏医保结算清单 JSON 执行确定性内存算术核对，覆盖 16 类检查代码（逐项 `数量 × 单价 = 金额`、负数/零值/重复项、明细合计与基金+自付总额构成、可选通用 `policy` 模板对照及 `drg` 测算提示），并默认生成含明细表、总额核对、差异清单与免责声明的中文 Markdown 底稿。本插件不做 DRG/DIP 分组或临床判断，不替代官方医保结算系统与主管部门结论。

## 快速上手

1. 在 DSH profile 中安装插件：

```bash
dsh plugin --profile web add dsh-insurance-claim
```

2. 在 `cordis.patch.yml` 中按需调整默认金额容差 `tolerance`（默认 `0.01` 元）。

3. 在 DSH 会话中直接试一句：`用 insurance_claim_check 核对这份已脱敏的医保结算 JSON（仅含 patient.maskedId），输出中文 Markdown 核对底稿`，传入 `claim` 及可选 `tolerance`、`format`（`"markdown"` 或 `"json"`）。


### 从 DSH Desktop 市场安装

所有 PerryLink 插件均可在 DSH Desktop 内置市场中浏览：**市场 → 来源 → 添加来源 → 粘贴** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ 选中**。安装仍需通过市场的 npm 身份校验与你的确认。

## 核心能力

- **16 项确定性算术与一致性检查**：固定顺序输出 `error` 与 `warning`，覆盖逐项金额（`ITEM_AMOUNT_MISMATCH`）、负数/零值/重复项、明细合计（`ITEMS_TOTAL_MISMATCH`）、总额构成（`TOTAL_MISMATCH`）及基金/自付非负校验。
- **可选通用政策算术模板**：当同时提供 `policy.deductible` 与 `policy.reimbursementRate`（0–1 小数）时，按 `min(max(0, itemsTotal - deductible) × reimbursementRate, cap)` 与 `totals.fundPayment` 对照；不完整时发出 `POLICY_INCOMPLETE` / `POLICY_CAP_EXCEEDED` 警告。
- **可选 DRG/DIP 参数参考测算**：同时提供 `drg.weight` 与 `drg.rate`（`coefficient` 缺省 `1`）时计算 `weight × rate × coefficient`，与 `fundPayment` 存在差额仅发 `DRG_FUND_PAYMENT_DIFF` 警告提示，不判错；对 `drg.groupCode` 提供宽松形态启发式提示。
- **确定性 Markdown 核对底稿**：自动转义用户输入字符串中的表格竖线与 HTML 字符，不含时间戳或随机数，相同输入恒得逐字相同的底稿。
- **零依赖纯内存执行**：不导入 `node:fs` 或网络模块，校验失败不抛异常而是返回 `{ ok: false, error }`。

## 工作原理

工具在内存中先对 `claim`（必填 `items[]` 与四项 `totals`）执行严格类型校验（拒绝数字字符串、布尔、`NaN`/`Infinity`，忽略且不回显未知字段及除 `maskedId` 外的患者字段），随后按 `|actual - expected| <= tolerance + 1e-9` 顺序执行 16 项检查，汇总 `findings`、`summary`、`clean`（零 error 且零 warning）以及可选的中文 Markdown 核对底稿。

## 命令、工具与界面

插件仅注册 1 个宿主工具，不提供 CLI 或自定义 Web UI：

| 工具名 | 作用 | 主要参数 |
| --- | --- | --- |
| `insurance_claim_check` | 对传入的脱敏医保结算 JSON 执行 16 项算术与一致性核对并输出底稿 | `claim`（必填）、`tolerance`（默认 `0.01`）、`format`（`"markdown"` \| `"json"`） |

完整输入 Schema、16 项检查代码与公式说明见 [docs/configuration.md](docs/configuration.md)。

## 配置

在 `cordis.patch.yml` 中支持以下配置项（激活时由 `apply(ctx, config)` 手动校验，非法值将导致激活失败）：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `tolerance` | `0.01` | 默认金额比较容差（元，须为 ≥ 0 的有限数，`0` 允许） |

详细配置与输入约束见 [docs/configuration.md](docs/configuration.md)。

## 安全边界、权限与已知限制

- **先脱敏再调用**：插件本身不联网、不落盘、无遥测，但工具参数与结果会进入 DSH 会话历史。调用前务必去除真实姓名、身份证号、手机号、住址与病历号，仅在 `patient.maskedId` 中使用脱敏标识。
- **仅算术提示，非官方医保或临床结论**：不做 DRG/DIP 分组，不解释地方医保目录或统筹政策，不判断是否违规或骗保，也不替代官方医保结算系统与人工复核。
- **范围边界**：仅核对单份清单，不做跨期或跨患者比对；`tolerance` 为绝对金额（元）容差；无独立 CLI、无持久化存储，且不提供 `icon` / `locale` 展示元数据。

## 兼容性

<!-- automd:compat -->
Node `^24.22.3 || >=26.13.1` · DSH `>=0.4.0-rc.1 <0.5.0-0`（已适配 `0.4.1-alpha.1` PTC 默认模式） · License: Apache-2.0
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 累计下载量：**525**（2026-12-19 至 2026-12-21，[官方 API 核验](https://api.npmjs.org/downloads/point/2026-12-19:2026-12-21/dsh-insurance-claim)；npm 官方口径，含 CI/镜像/爬虫）
<!-- /automd:npm-downloads -->

纯 ESM 实现，零运行时第三方依赖，无构建步骤。

## 扩展与进阶

- **直接复用纯函数库**：从 `dsh-insurance-claim/lib/claim.mjs` 导入核心核对函数，嵌入内部脱敏数据质检脚本。
- **与病历/护理质控联用**：在医保结算前配合 `dsh-medrec-qc`、`dsh-icd-rule-check` 完成文档与金额双维预检。

## FAQ

**`policy.reimbursementRate` 应该传 `80` 还是 `0.8`？**
必须传 `0–1` 之间的小数（例如 `0.8` 表示 80%）；传入 `80` 会直接返回校验错误，防止 80 倍误算。

**为什么 DRG 测算值与 `fundPayment` 不一致只报 warning 而不报 error？**
不同统筹区存在目录外项目、封顶线与分摊口径差异，因此 `weight × rate × coefficient` 与 `fundPayment` 的差额仅作为 `DRG_FUND_PAYMENT_DIFF` 警告提示人工复核，不直接判错。

**插件会保存患者信息或上传数据吗？**
不会。插件不导入文件系统或网络模块，零落盘、零外联、零遥测；但仍请按脱敏规范传参，避免敏感字段进入 DSH 会话记录。

## 生态与互操作

`dsh-insurance-claim` 是 PerryLink DSH 医疗与医保核查套件中的结算清单算术核对组件，可与 `dsh-medrec-qc`、`dsh-icd-rule-check`、`dsh-nurse-record-check` 协同使用。完整插件清单见 [docs/family.md](docs/family.md)。

## 开发与许可证

```bash
npm test
# 或
node --test tests/*.test.mjs
```

基于 [Apache-2.0](LICENSE) 许可证发布。本插件为社区作品，与 DeepSeek 官方无关。

<!-- automd:footer -->
<!-- /automd:footer -->

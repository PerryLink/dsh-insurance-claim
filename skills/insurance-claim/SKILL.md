---
name: insurance-claim
description: Medical insurance settlement and DRG/DIP arithmetic consistency checker for DeepSeek Harness: verifies item amounts, tot
whenToUse: 用户提供与 insurance-claim 对应的台账或结构化材料并要求按随包规则核对时（支持 JSON/YAML/CSV/TSV；若为 .xlsx/.docx 请先另存为 CSV UTF-8）。不适用于通用排版、印章真伪或法律合规定性。
---

# insurance-claim

调用本插件工具核对结构化材料，仅列出可逐条指认的字面差异与未执行项，**不作出合规、责任或正确性结论**。

## 使用时注意

- 输入支持 `file`、`files` 或 `material` 三选一；将 `issues` 与 `skipped` 一并解读：`skipped` 表示前置条件未配置而未执行，**不是通过**。

## Excel / WPS 1 步另存为 CSV UTF-8 操作卡

若原始台账为 `.xlsx` / `.xls` 且当前环境未安装表格转换插件，请按以下 1 步导出后再提交：

- **Microsoft Excel**：点击左上角「文件」→「另存为」→ 保存类型选择 **`CSV UTF-8 (逗号分隔) (*.csv)`** → 保存。
- **WPS 表格**：点击左上角「文件」→「另存为」→ 文件类型选择 **`UTF-8 CSV (逗号分隔) (*.csv)`** → 保存。

# AI 能碳预算助手阶段 6.1 研发交接材料索引

2026-12-04 · 产品评审版

## 一、材料怎么用

| 阅读顺序 | 材料 | 用途及状态 |
| --- | --- | --- |
| 1 | [主 PRD 3.3.3 预算管理](08-prd-通用工业企业能碳SaaS平台需求规格说明书-0920.md#req-asset-budget) · [3.3.3.5 预算助手](08-prd-通用工业企业能碳SaaS平台需求规格说明书-0920.md#req-ai-budget) | 当前编辑源。用问题清单标注的冲突核对冻结范围，待产品确认后合并修订 |
| 2 | [阶段 6.1 预审问题清单](AI能碳预算助手-阶段6.1研发交接预审问题清单.md) | 按章节阅读问题、建议、验收落点及待确认责任 |
| 3 | [研发交接预审稿](AI能碳预算助手-研发交接预审稿.md) · [主 PRD 流程图](prd-assets/budget-assistant-business-process.svg) · [主 PRD 数据流向图](prd-assets/budget-assistant-data-flow.svg) | 功能和八项候选验收条件。两套图的旧节点、责任及存储缺口见问题清单 |
| 4 | [5.2 集中评审](../outputs/budget-stage52-review/阶段5.2集中评审.md) · [页面收口设计](superpowers/specs/2026-12-04-budget-assistant-drawer-design.md) | 基础能力冻结依据、局部问题整改、定向页面验证及报告检查 |
| 5 | [53 号历史交接索引](53-能碳预算助手-首版能力与研发交接索引.md) | 回溯早期版本。旧“碳侧全程程序回答”、单独情景入口和早期历史算例以 5.2 后的评审记录复核 |

索引借鉴能效优化助手的“当前规则、历史材料、待决责任、验收样本”用法，以及用能成本助手的“功能、服务、页面与导出”阅读路径。 [能效优化助手交接索引](AI能效优化助手-研发交接材料索引.md) · [用能成本助手交接索引](47-用能成本助手-首版能力与研发交接索引.md)

## 二、研发和测试参考入口

| 链路 | 原型参考 | 验收证据 |
| --- | --- | --- |
| 管理页、数据范围及预算基准 | [预算管理页](../src/pages/newPrototype/AssetOperationsV2.tsx) · [两侧分析输入](../src/pages/newPrototype/budgetAiSnapshot.ts) · [预算计算](../src/modules/energy-efficiency/budgetAnalysis.ts) · [来源预测](../src/modules/energy-efficiency/carbonSourceForecast.ts) | [阶段 5.1 冻结输入](../outputs/budget-stage51-live/samples.json) · [程序结果](../outputs/budget-stage51-live/deterministic.json) |
| 综合研判、情景和 AI 边界 | [助手抽屉](../src/pages/newPrototype/BalanceAiAssistant.tsx) · [综合研判](../src/pages/newPrototype/UnifiedBudgetJudgment.tsx) · [试算交互](../src/pages/newPrototype/BudgetAssistantResult.tsx) · [分析服务](../server/balance-ai/service.ts) · [专业校验](../server/balance-ai/budgetReport.ts) | [综合研判证据充足](../outputs/budget-stage52-review/joint-page/matched.png) · [缺证](../outputs/budget-stage52-review/joint-page/missing.png) · [S03 回归](../tests/budgetScopeReview.test.ts) · [S06 冻结样本结果](../outputs/budget-stage52-review/offline/S06-1.json) |
| 分析记录及报告 | [浏览器记录](../src/pages/newPrototype/assistantConversationHistory.ts) · [历史回读](../src/pages/newPrototype/AssistantHistory.tsx) · [报告读取与导出](../src/pages/newPrototype/BalanceReportPage.tsx) · [后端 PDF](../server/balance-ai/reportPdf.ts) | [139 项相关回归记录](../outputs/budget-stage52-review/regression-followup.json) · [S05、S06 基础报告及分页检查](../outputs/budget-stage52-review/reports-offline/checks.json) · [S06 Word 打印稿](../outputs/budget-stage52-review/reports-offline/S06-word-local-printer.pdf) |

## 三、阶段 5.2 真实模型专项复验

保留公司模型 `deepseek-v4.1-flash-1017`、阶段 5.1 冻结样本和当前复验脚本。安全接入由公司安全负责人确认。最新可核对记录为主网关试调 1 次、阶段 5.2 定向业务请求 0 次、完整业务请求 0 次。

| 批次 | 启动条件 | 范围与判定 |
| --- | --- | --- |
| 定向复验 | 已获批准的安全接入可用 | S02 至 S06 各两轮，S05 部分覆盖、超额下限各一轮。检查 S02 重点月份、S03 双侧口径及来源建议、S04 双侧证据、S05 覆盖边界和 S06 联合情景。以最终采纳内容零硬错误、证据充分场景的独立增量及重复运行稳定性判定 |
| 完整复验 | 定向通过，评审结果与本次代码和冻结样本指纹一致 | 12 轮主场景及 2 轮边界情景。按 5.1 的原始输出、最终采用及专业质量分别统计，联合请求单列。对照真实模型报告的网页、Word、PDF 正文与实际打印分页 |

执行沿用已有 `targeted`、`full` 入口。完整批次读取 `targeted-review.json` 的通过状态与指纹。现有脚本存放逐轮原始和最终结果，专业评分由测试与 PM 核对后记录。基础离线复验直接引用现有结果。 [复验脚本](../outputs/budget-stage52-review/run.mjs) · [5.1 原始验证记录](../outputs/budget-stage51-live/阶段5.1真实模型验证记录.md) · [逐轮基线审计](../outputs/budget-stage52-review/baseline-audit.json)

## 四、产品评审需形成的决定

1. 确认主 PRD 的旧入口、计算表述及碳侧 AI 职责如何按冻结原型事实修订。
2. 确认管理页与助手正式环境的基准承接、重算时点及企业进度展示口径。
3. 确认联合附件试算的范围，并由研发提出历史保存及生产访问控制方案。
4. 保留企业碳预算目标范围及模型安全接入两项独立待办。分别签认企业业务口径及真实模型验收结果。

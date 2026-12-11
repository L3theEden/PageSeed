# PageSeed 下一阶段开发设计方案（Wave 4–5 归档）

> [!NOTE]
> 本文档记录的 Wave 4–5 已于 2026-12-11 完成本地开发交付与全量 **106/106** 本地验收，现归档留存。当前阶段开发设计见 [下一阶段开发设计方案（Wave 6）](../next-phase-plan.md)。

日期：2026-12-11  
代码基线：`4f083d1`（Wave 1–3 已完成 69/69 本地验收，历史记录归档于 [Wave 1–3 计划与验收](next-phase-wave1-3.md)）  
运行基线：Node 24+，纯 CLI + TypeScript + Playwright，单 worker、零重试  
适用对象：负责核心引擎演进的开发者与 Coding Agent（如 Codex）

> [!IMPORTANT]
> 本方案严格遵守 [产品定义与系统化分级](../product-definition.md)、[AGENTS.md](../../AGENTS.md) 与 [pageseed-dev 技能](../../.agents/skills/pageseed-dev/SKILL.md) 的全部红线：
> - **L0 内核绝对通用**：`src/core/` 与 `src/cli/` 不包含任何具体业务系统信息、URL 或专有逻辑；
> - **100% 离线可验证**：所有新增能力均通过本地通用 `demo/` 靶场（L1-Ref）与 `tests/*.spec.ts` 完成端到端自动化验收，不依赖任何外部网络或真实公司环境；
> - **向后兼容**：既有 69/69 项回归测试与现有模块/工作簿契约保持兼容。

---

## 一、背景、目标与非目标

### 1.1 问题背景
PageSeed 在 Wave 1–3 已经完成了“单页填表、单页造数、探针与模板升级”的工程地基。但面向真实企业里更复杂的**动态多章节申报 / 审批 / 建单类系统**（典型特征：创建主单产出业务 ID → 管理员开关控制后续哪些章节需要填写 → 多角色分别进入对应章节 → 章节内根据选择题动态展开新问题或包含多张子明细表），当前 L0 内核存在以下结构性缺口：

1. **编排层过薄**：`src/systems/registry.ts` 中的 `Scenario` 仅支持 `(seed) => Promise<number>`，无法透传 `params`（如将前一步产出的主单 ID 拼入下一步路由）、无法在同一角色下复用浏览器上下文、无法按步骤切换角色环境、也缺乏严格 R1 护栏下的 `fill --scenario` 多步填表能力。
2. **契约层缺条件校验与多明细表**：`WorkbookSchema` 目前仅支持静态全局 `requiredForSeed` 与单张 `items` 明细表（`src/core/workbook.ts:12-17, 386, 477`），无法在离线 `validate` / `--dry-run` 阶段拦截条件题冲突或必填缺失，也无法在单个模块工作簿中承载两张以上异构明细表。
3. **控件与探针覆盖盲区**：`src/core/controls/` 缺少单选组（`radioGroupValue`）、文件上传校验（`fileValue`）、富文本（`richTextValue`）与自定义日历面板薄原语；`src/core/probe.ts` 仅扫描顶层文档的静态一帧，未穿透同源 `iframe`，也缺少“人工触发选项前后对比新增/消失控件”的只读 `diff` 能力。

### 1.2 设计路线（方案 A · 薄核心向后兼容增量演进）
坚持**薄核心、编程式编排、向后兼容**原则：
- **编排层**：新增 `src/core/scenario.ts`，以可组合的 `ScenarioContext` 支撑 `seed --scenario` 与 `fill --scenario`，复用 `src/core/run.ts` 的单步校验、脱敏、高亮、证据采集与台账机制；
- **契约层**：在 `WorkbookSchema` 上增量增加可选的 `validateCase` 钩子与 `details`（多具名明细表），内部通过 `detailSchemas()` 与既有 `items` 统一归一化；
- **控件与探针层**：按职责增量补充 `src/core/controls/` 原语与 `src/core/probe.ts` 的同源 `iframe` + 结构快照 `diff`；
- **靶场与验收层**：在 `demo/` 补充纯通用的多章节动态申报参考样板（`filing`），完整覆盖上述能力并纳入全量回归。

### 1.3 明确非目标（YAGNI 边界）
本阶段**不做**以下内容，避免母版过度膨胀：
- 不引入声明式 JSON/YAML Workflow 或 DAG 引擎（流程编排保持 TypeScript 编程式 `Scenario`）；
- 不引入“总控编排 Excel（Plan Workbook）”（用例与参数通过 CLI `--case` / `--param` / `--set` 传入）；
- 不做独立 TUI/GUI 或运行时大模型调用；
- 不在本阶段处理跨平台（Windows）适配或 npm 拆包分发（留待后续批次）。

---

## 二、分批交付总览（Wave 4 ~ Wave 5）

| 批次 | 核心主题 | 包含任务 | 独立验收门禁 |
| --- | --- | --- | --- |
| **Wave 4** | 多步/多角色编排与强契约扩展 | **4.1** `Scenario` 编排器与 R1/R2 护栏<br>**4.2** `validateCase` 条件校验<br>**4.3** 多具名明细表（`details`）统一管线 | 定向单测 + `npm run check` + 全量 `npm test`（单 worker、零重试） |
| **Wave 5** | 企业控件、探针增强与动态多章靶场 | **5.1** 高频企业控件原语<br>**5.2** `ps probe` 同源 `iframe` 与只读 `diff`<br>**5.3** `demo/` 通用动态多章靶场与全量回归 | 靶场集成测试 + `npm run check` + 全量 `npm test`（单 worker、零重试） |

---

## 三、Wave 4 详细设计：编排器与强契约扩展

### 4.1 多步 / 多角色 `Scenario` 编排器

#### 涉及文件
- 新增：`src/core/scenario.ts`
- 修改：`src/core/run.ts`、`src/core/session-lifecycle.ts`、`src/cli/commands/seed.ts`、`src/cli/commands/fill.ts`、`src/cli/args.ts`、`src/systems/registry.ts`

#### 接口契约
在 `src/core/scenario.ts` 中定义核心类型（由 `src/systems/registry.ts` 引用）：

```ts
import type { FillSelection } from './fill-selection.ts';
import type { RunResult } from './run.ts';

export interface ScenarioStepOptions {
  module: string;
  caseId: string;
  mode?: 'fill' | 'seed';
  env?: string;
  dataFile?: string;
  overrides?: readonly string[];
  params?: Readonly<Record<string, string>>;
  selection?: FillSelection;
}

export interface ScenarioContext {
  readonly mode: 'fill' | 'seed';
  readonly system: string;
  readonly defaultEnv: string;
  readonly caseId?: string;
  readonly params: Readonly<Record<string, string>>;
  readonly overrides: readonly string[];
  readonly dryRun: boolean;
  seed(step: Omit<ScenarioStepOptions, 'mode'>): Promise<RunResult>;
  fill(step: Omit<ScenarioStepOptions, 'mode'>): Promise<RunResult>;
  step(step: ScenarioStepOptions): Promise<RunResult>;
}

export type Scenario = (ctx: ScenarioContext) => Promise<number>;
```

### 4.2 `WorkbookSchema` 条件校验钩子（`validateCase`）
在 `src/core/workbook.ts` 中提供 `CaseValidationMode`、`CaseValidationIssue`、`WorkbookSchema.validateCase` 与 `defineWorkbookSchema`，统一在 `loadWorkbook` + `applyOverrides` 之后执行，并将报错位置精准映射至主表/明细行号与 `dataError()` 敏感脱敏链路。

### 4.3 多具名明细表（`details`）与 `items` 统一管线
新增 `DetailSchema` 与 `WorkbookSchema.details`，通过 `detailSchemas(schema)` 统一归一化 `items` 与 `details`，全链路同步覆盖 `workbook`、`template`、`capture`、`xlsx-append`、`fill-selection`、`fill-loop`、`highlight`、`redact`、`recovery`，并向后兼容 4 参 `fieldLocator(page, field, lineNo, detail)` 与 `FieldProgress.detail`。

---

## 四、Wave 5 详细设计：企业控件、探针增强与通用动态靶场

- **5.1 高频企业控件原语**（`src/core/controls/input.ts` 并由 `form.ts` 统一导出）：`radioGroupValue`、`fileValue`、`richTextValue`、`calendarDateValue`、`ensureDetailRowByKey`；
- **5.2 `ps probe` 增强**（`src/core/probe.ts`、`src/core/probe-snapshot.ts`、`src/cli/commands/probe.ts`）：默认递归扫描同源可见 `iframe` 并输出 `framePath`、跨域跳过标记、`--no-frames`、`--save <path>`（`0600`）与 `--diff <baseline.json>`；
- **5.3 本地通用参考靶场与回归**：新增 `demo/filings.ts`、`src/systems/demo/modules/filing-*`、`src/systems/demo/filing-flow.ts`、脱敏样例工作簿 `data/filing-*.xlsx` 与 `tests/controls-wave5.spec.ts`、`tests/probe-wave5.spec.ts`、`tests/filing-flow.spec.ts`、`tests/scenario.spec.ts`、`tests/workbook-conditional-details.spec.ts`、`tests/workbook-details-fill.spec.ts`。

---

## 五、本地验收记录

### Wave 4（2026-12-11）

在 macOS arm64 和 Node 24.23.0 下，按 4.1 → 4.2 → 4.3 的顺序开发并验证。

| 门禁 | 实际结果 | 本地证据 |
| --- | --- | --- |
| `npx playwright test tests/scenario.spec.ts` | 8/8 | `output/playwright/wave4-1-scenario-report.json` |
| `npx playwright test tests/workbook-conditional-details.spec.ts tests/workbook.spec.ts tests/run-redaction.spec.ts` | 12/12 | `output/playwright/wave4-2-report.json` |
| `npx playwright test tests/workbook-conditional-details.spec.ts tests/workbook-details-fill.spec.ts tests/workbook.spec.ts tests/template.spec.ts tests/capture.spec.ts tests/run-redaction.spec.ts tests/scenario.spec.ts tests/browser-attach.spec.ts tests/workflows-cli.spec.ts` | 49/49 | `output/playwright/wave4-3-report.json` |
| `npm run check` | 退出码 `0` | `output/acceptance/wave4-check.log` |
| `npm test` | 92/92，耗时 1.1 分钟 | `output/playwright/wave4-full-report.json`、`output/acceptance/wave4-full.log` |

### Wave 5 与全量验收（2026-12-11）

在 macOS arm64、Node 26.0.0 下完成 Wave 5（5.1 → 5.2 → 5.3）全量代码核验与回归测试：

| 门禁 | 实际结果 | 说明 |
| --- | --- | --- |
| `npm run check` | 退出码 `0` | TypeScript 零错误 |
| `npm test` | **106/106**，耗时 1.7 分钟（单 worker、零重试） | 在 Wave 1–3 基线 69 项上新增 37 项 Wave 4–5 测试，全部通过 |

未验证环境：真实企业内网 SSO/MFA 试点环境与 Windows 平台仍待后续专项验证。

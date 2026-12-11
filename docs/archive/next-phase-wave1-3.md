# PageSeed 下一阶段架构重构与提效开发计划（Wave 1–3 归档）

> [!NOTE]
> 本文档记录的 Wave 1–3 已于 `6675678` 完成本地开发交付，并于 `5bc55f1` 完成 69/69 项本地验收，现归档留存。当前阶段开发设计见 [下一阶段开发计划（Wave 4–5）](../next-phase-plan.md)。

本文档面向负责下一阶段代码实现的开发者与 Coding Agent（如 Codex）。目标是解决当前代码库在**系统解耦、陌生系统极速接入、企业控件适配与日常表格体验**上的核心痛点，将 [内部系统接入指南](../internal-adapter.md) 中的“Agent 极速接入工程抓手”落地为可执行的工程交付。

> [!IMPORTANT]
> 所有改动必须严格遵守 [产品定义与系统化分级](../product-definition.md) 与 [AGENTS.md](../../AGENTS.md) 中的 L0–L3 边界、安全护栏、脱敏要求、单 worker 与零重试红线。
>
> **交付状态**：Wave 1–3 主体研发已由 Codex 交付（`6675678`），本地 69/69 项回归通过（`5bc55f1`），详见[第四节本地交付与验收](#四本地交付与验收)；任务 2.3 的通用网络观测暂缓，待具备授权接口范围与脱敏契约后再评估。

---

## 一、现状诊断：用户痛点与系统重构点

基于对 `src/` 源码核查，当前基线（`1.1.0-rc.1`）在真实多系统推广前存在以下结构性痛点：

### 1. 架构耦合与单体膨胀（重构重点）
- **CLI 入口臃肿且隐式回退 `demo`**（[src/cli.ts](../../src/cli.ts)）：
  - `346` 行单文件承载所有命令参数定义、帮助文案、路径解析与执行逻辑，扩展新命令（如 `probe`、`template upgrade`）可维护性差；
  - `system = values.system ?? 'demo'` 与 `name = values.env ?? 'local'` 存在隐式静默回退，当接入多个真实系统后，漏传参数可能误触 `demo` 而非报错提示。
- **`run()` 单体函数过重**（[src/core/run.ts](../../src/core/run.ts)）：
  - `461` 行文件中的 `run()` 混杂浏览器拉起/CDP 附着、域护栏监听、同窗交互循环、填前后对比高亮、失败恢复命令生成及日志落盘 6 项职责；
  - `observe()` 在明细表 `items` 对比分支未透传 `protectedFields`。
- **脚手架样板滞后 & 手动注册**（[src/core/scaffold.ts](../../src/core/scaffold.ts)、[src/systems/registry.ts](../../src/systems/registry.ts)）：
  - `scaffold module` 生成的 `page.ts` 仍为早期极简模板，缺少 `urlPatterns`、`TypedWorkbookCase<typeof schema>`、`FieldProgress` 埋点、`fieldLocator` 与 `readValidationErrors`，导致 Agent 每次都需手动对照 `demo/modules/order` 补写；
  - 新增系统/模块仍需手工编辑 `src/systems/registry.ts`。

### 2. 陌生系统通过 Agent 接入慢（核心提效主线）
- **缺乏只读页面探测能力**：Agent 首次面对陌生业务系统时，没有轻量工具直接从已登录浏览器页采集表单控件清单（`role`/`label`/`name`/`data-testid`/`select` 选项/校验容器），只能人工翻 DevTools 或反复试跑。
- **现代企业前端控件原语不足**（[src/core/controls/form.ts](../../src/core/controls/form.ts)）：
  - 现有 95 行 helper 偏原生 HTML 与 `data-value` 约定（如 `chooseAsync` 强依赖 `data-value` 属性，`textValue` 强依赖 `.inputValue()`）。
  - 真实内部系统（Ant Design、Element Plus、Arco Design、iframe 嵌套老系统等）高频痛点——如**挂载在 `document.body` Portal 的异步远程搜索下拉、级联选择、日期范围框、开关/复选组、抽屉弹窗与动态表格行**——缺乏薄原语支撑。

### 3. 日常使用与工作簿维护痛点（用户侧痛点）
- **模板升级只能手工重填**：`template check` 发现模板版本或列变更后仅提示差异，缺少一键按字段键无损迁移旧 `.xlsx` 数据的命令。
- **明细行 `items` 灵活性受限**：`--only-empty` 与 `--only`/`--skip` 目前主要面向主表字段，对明细行覆盖保护支持不完整。
- **台账检索不够聚焦**：`ps runs` 全量列出历史运行，随着使用频次上升，缺少按 `--system`、`--module`、`--status` 过滤。

---

## 二、下一阶段开发批次规划（Wave 1 ~ Wave 3）

建议按以下 3 个低耦合批次推进开发，每批均需独立通过 `npm run check` 与全量 `npm test`（单 worker、零重试）。

### Wave 1 · 内核解耦与脚手架对齐（架构地基）

| 任务 | 改动目标与落点 | 验收标准 |
| --- | --- | --- |
| **1.1 拆分 `src/cli.ts`** | 将命令分发与参数处理拆至 `src/cli/commands/*.ts`（`browser`、`template`、`fill`、`seed`、`capture`、`ledger`、`scaffold`、`info`），`src/cli.ts` 仅保留入口、全局选项校验与异常格式化。 | 全部现有 CLI 命令、参数报错及 `--json` 输出行为与 `1.1.0-rc.1` 100% 一致。 |
| **1.2 消除隐式 `demo` 回退** | 在 `src/core/environment.ts` 支持 `_defaults.defaultSystem` / `_defaults.defaultEnv`（可选）。当未传 `--url`/`--system` 且注册了非 `demo` 系统又未配默认系统时，明确提示可选系统清单而不是静默进入 `demo`。 | 未配置默认系统且存在真实系统时，`ps cases`/`fill` 等不静默回落 `demo`；显式 `--system demo` 与现有 demo 测试继续全部通过。 |
| **1.3 拆解 `src/core/run.ts`** | 将 `run()` 拆为内聚 helper 模块：`session-lifecycle.ts`（附着/托管/人工登录）、`origin-guard.ts`（页面与弹窗域拦截）、`fill-loop.ts`（同窗连续填写）、`recovery.ts`（失败进度与 `--only` 续填建议）。同步修复 `observe()` 明细表 `protectedFields` 透传。 | 外部 `run()` 签名与 `RunReport` 结构兼容，既有回归全绿。 |
| **1.4 升级 `scaffold` 模板与系统注册** | 更新 `src/core/scaffold.ts` 中 `page.ts` 样板（预置 `urlPatterns`、`TypedWorkbookCase<typeof schema>`、`FieldProgress`、`fieldLocator`、`readValidationErrors`）；将静态 `src/systems/registry.ts` 改进为约定目录自动发现或由 `scaffold` 幂等维护生成注册表（保留显式类型安全）。 | `ps scaffold module` 生成的骨架无需对照 demo 复制即可直接支撑 `urlPatterns`、`capture`、`--only-empty` 与高亮定位。 |

---

### Wave 2 · Agent 极速接入工程抓手（核心提效主线）

| 任务 | 改动目标与落点 | 验收标准 |
| --- | --- | --- |
| **2.1 只读页面探针 `ps probe`** | 新增 `src/core/probe.ts` 与 CLI 命令 `pageseed probe (--url <网址> \| --url-clip) [--cdp <端点>] [--incognito] [--scope <css>] [--json]`。<br>复用 `attach.ts` 与 `assertAllowedOrigin()` 域护栏，连接已打开页面后**纯只读**提取：URL pathname 建议、页面主标题/`heading`、可见表单与控件列表（`tag`、`role`、`label`、`name`、`data-testid`、`placeholder`、`type`、`required`、`disabled`、原生 `<select>` options 文本与值、可见校验告警区特征）。**严格脱敏**：不读取或输出已填入的敏感字段实值（或默认仅采控件元数据不采业务值）。 | 在 demo（`profile` / `delivery` / `order`）及真实页面测试中，一次调用输出结构化控件元数据 JSON，Agent 可据此直接推导 `schema.ts` 与 `page.ts` 初稿。 |
| **2.2 企业高频 UI 控件原语库扩展** | 扩充 `src/core/controls/`（可按语义拆分 `select.ts`、`date.ts`、`overlay.ts`、`table.ts` 并由 `form.ts` 统一导出）：<br>1. `choosePortalOption`：支持点击触发器后在 `page` 根层级（Portal/Popper）定位可见下拉列表，输入检索并按显示文本/属性校验选中；<br>2. `chooseCascade`：多级级联点击与异步面板等待；<br>3. `switchValue` / `checkboxGroupValue`：开关与多选组封装；<br>4. `inFrame` / `drawerControl`：iframe 与抽屉容器作用域封装。所有原语继续保留 `unique()` 反歧义报错。 | 新增控件单测与浏览器集成测试，覆盖 Portal 异步搜索下拉、级联面板、抽屉与 iframe 场景。 |
| **2.3 只读接口与联动线索辅助（可选增强）** | 评估为 `ps probe` 或独立只读模式提供 `--watch-changes`（人工操作时只读观测哪些控件发生级联清空、以及触发了哪些同域 XHR/Fetch 路径与响应 ID 字段名，**严禁落盘请求体/Cookie/Token/业务明文**），辅助 Agent 快速补全 `fillEffects` 与 Level 3 `seed` 读回线索。 | 仅输出脱敏后的字段联动关系图与只读 API 路径模式，不包含任何业务实值与认证头。 |

---

### Wave 3 · 用户高频痛点收口

| 任务 | 改动目标与落点 | 验收标准 |
| --- | --- | --- |
| **3.1 模板平滑升级 `ps template upgrade`** | 在 `src/core/template.ts` 新增升级逻辑，支持 `pageseed template upgrade --module <模块> --from <旧.xlsx> --out <新.xlsx>`：按字段键迁移 `data` 与 `items` 数据至当前 `schema` 新模板（保留 `case_id`、`case_name`、`enabled` 与前导零文本格式），列出新增列与废弃列告警，原工作簿只读不改写。 | 跨版本工作簿升级后可直接通过 `template check` 与 `validate`，零数据丢失。 |
| **3.2 `items` 明细保护与匹配增强** | 扩展 `fill-selection.ts` 与 `run.ts`：支持 `--only-empty` 对明细行已填单元格的保护；评估通过可选唯一业务键（如 `sku`）辅助定位明细行。 | 明细行在 `--only-empty` 下保留页面既有非空单元格，并准确体现在 `page.comparison`。 |
| **3.3 `ps runs` 筛选与环境初始化** | `runs` 命令增加 `--system`、`--module`、`--status`、`--limit` 筛选参数；评估新增 `ps env init` 交互/参数化生成 `config/environments.local.json` 模板片段与本机 Chrome 端口检查提示。 | 可一键筛选历史 `unknown` / `failed` 记录排查问题。 |

---

## 三、Codex 实施约束（必读）

1. **分级边界不破**：`src/core/` 绝对禁止写入任何具体业务系统（包括 `demo`）的 URL、字段或判断分支；测试样板继续隔离在 `demo/`、`src/systems/demo/` 与 `tests/`。
2. **安全护栏零妥协**：任何新增的附着命令（如 `ps probe`）必须先走 `assertAllowedOrigin()`（`blockedOrigins` 优先于 `allowedOrigins`）再发 CDP 探查，禁止绕过域名白名单。
3. **脱敏与只读优先**：`ps probe` 默认不输出控件内已填实值；所有运行台账、日志、错误信息经过 `createRedactor` 脱敏。
4. **测试纪律**：保持 `playwright.config.ts` 单 worker 与零重试配置；每完成一个子任务先跑受影响 spec，交付前跑通 `npm run check` 与全量 `npm test`。

## 四、本地交付与验收

本阶段实现提交为 `6675678`。现行使用方式见 [日常使用指南](../daily-use.md)，模块适配见 [内部系统接入指南](../internal-adapter.md)。

| 任务 | 实测结果 |
| --- | --- |
| 1.1 CLI 拆分 | 入口负责解析、命令分发与错误格式化。通过原有 CLI、全局命令、JSON、预览、同窗填写、跨模块造数和台账回归。 |
| 1.2 显式环境选择 | 独立项目注册两个系统后，省略系统会提示可用系统。显式选中 Demo 和配置默认试点系统两条路径均通过。已有包含 `local` 和 `auth` 的显式配置继续按基线环境名选择。 |
| 1.3 执行拆分 | 会话、来源护栏、填写循环和续填提示分别由内核模块负责。托管会话复用、附着跨域阻断、失败续填及脱敏回归通过。 |
| 1.4 脚手架 | 生成的页面骨架通过静态注册，完成工作簿校验、网址推断、原位填写、高亮和页面反向采值。验证写入失败回滚、可重试及并发新增时保留两条注册项。 |
| 2.1 只读探针 | 验证员工档案、配送、订单页面，以及只有环境配置、尚未注册模块的测试系统。实际 `probe --json` 在原标签页返回控件结构。测试确认未读取业务输入值，未发起业务请求，未获授权的来源在 CDP 连接之前拦截。 |
| 2.2 企业控件 | 浏览器测试覆盖 Portal 异步搜索、重复选项拦截、级联面板、开关和复选组，以及同源 iframe 内具名抽屉。 |
| 3.1 模板升级 | 同一份由 Microsoft Excel for Mac 保存的 `.xlsx` 在隔离的 v2 模块契约下通过 `template upgrade`、`template check` 和 `validate`。前导零、日期、`0`、`false` 与用例说明保留，源文件 SHA-256 一致。自动化另验证明细、草稿、附件路径、废弃列归档和已有文件保护。[本机 Excel 验证](../../output/acceptance/next-phase-native-xlsx/result.json) |
| 3.2 明细保护 | `--only-empty` 按 `line_no` 保留已填明细单元格，保留手填物料和数量 `0`，并在 `page.comparison` 记录保护结果。歧义行号会拒绝执行。物料编号可能变化或重复，业务键匹配留待有稳定唯一键的适配验证。 |
| 3.3 台账与环境 | `runs` 的系统、模块、状态筛选可叠加，匹配后按新到旧限制条数。`env init` 输出可合并的本机配置片段，提示用 `doctor` 检查 Chrome 调试端口。 |

已评估 2.3 的可选联动观察。通用网络观察留待有经批准的接口范围和稳定的路径脱敏契约后推进。当前接入流程通过页面探针和人工操作核实字段联动。

各批使用 Node 24.23.0、单 worker、零重试执行 `npm run check` 与 `npm test`。Wave 1 与 Wave 2 从文档基线 `64983f8` 隔离出相应的累积代码，分别通过 **56/56** 和 **62/62**。Wave 3 的干净 Git 副本从提交 `6675678` 安装依赖并复跑，通过 **69/69**，`npm audit --omit=dev` 报告 0 项漏洞。Node 26.0.0 工作区也通过 69 项测试。[Wave 1 本机日志](../../output/acceptance/next-phase-wave1.txt) · [Wave 2 本机日志](../../output/acceptance/next-phase-wave2.txt) · [Node 24 干净副本日志](../../output/acceptance/next-phase-clean-node24.txt)

真实内部系统的登录、控件与提交读回仍需在授权试点环境验证。试点所需材料及交接流程见 [内部系统接入指南](../internal-adapter.md#5-真实试点与交接)。

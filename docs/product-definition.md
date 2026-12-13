# PageSeed 产品定义与系统化分级

## 1. 产品定义

**PageSeed（页籽）** 是一个面向企业内部 Web 系统的**纯 CLI 确定性填表、造数（Seed）与轻量 E2E 回归工具**。

它解决的核心问题是：内部业务系统往往表单字段多、联动复杂、带有 SSO/MFA 登录与内网证书限制，纯人工造数和回归耗时易错，而黑盒大模型直接点击页面又存在速度慢、不可控、难以审计与重复提交风险。

PageSeed 采用**人机分工、确定性执行**的设计：
- **业务与 QA 人员**：在 **Microsoft Excel（`.xlsx`）** 中维护业务数据（单一数据源）；
- **开发者与 Coding Agent**：将目标页面封装为强类型、显式注册的 `PageModule`，一次适配、长期复用；
- **运行时核心**：通过 **TypeScript + Playwright** 确定性地校验数据、填写表单或执行造数，**日常执行不依赖实时调用大模型**。

### 形态边界（为什么保持纯 CLI）
PageSeed 在控制面**保持纯 CLI**，不自建终端 TUI 菜单、本地桌面壳或 Web 管理后台，而是把各类交互寄生在最成熟的工具中：
- **数据编辑界面 → Microsoft Excel**：借助 `template init/check`、`help` 页、枚举下拉校验和 `capture` 反向采值完成表格维护；
- **浏览器与会话界面 → 本机 Chrome / Edge**：支持 CDP 附着用户已登录的普通或无痕窗口（`fill --url` 原位补填并保留窗口交由人工核对），也支持 `ps login` 托管保存会话；
- **页面视觉反馈 → 目标页内临时浮层**：填表时在原网页中直接对改动的控件显示临时高亮轮廓与 4 秒自动淡出的计数摘要（不破坏页面状态）。

---

## 2. 核心能力支柱

| 支柱 | 解决的问题 | 关键机制 |
| --- | --- | --- |
| **强契约 Excel 数据层** | 表格随手粘贴出错、前导零丢失、条件题漏填与多子表难维护 | `WorkbookSchema` 强类型推导、`defineWorkbookSchema` + `validateCase` 条件校验、全表中文多错误汇总、`enum` 别名与下拉、`items` 与多具名 `details` 明细、`{{run.id}}`/`{{today±Nd}}` 占位符、`__CLEAR__` 清空、零宽字符/NBSP 检测、`capture` 反向采值与 `template upgrade` 按键迁移并保留原件 |
| **附着优先与安全防呆** | SSO/MFA 登录难自动化、误操作生产环境、冲掉手填数据 | 附着已登录/无痕浏览器、按 `--url`（支持 History、`#/` Hash 路由及 `urlQuery`）自动反推系统/环境/模块、`allowedOrigins` + `blockedOrigins`（黑名单优先）、`--only-empty` 主表、复合行标识与多级联动保护、`--only`/`--skip` 局部续填、`fill --scenario` 严格 R1 禁提交护栏 |
| **薄核心 + 显式注册模块** | 业务逻辑与底层引擎耦合、页面改动波及全局 | `src/core/`（经 `src/core/index.ts` 稳定公共入口暴露）沉淀系统无关的通用原语（含 Portal 下拉、级联、单选/复选组、文件上传、富文本、日历面板、同源 iframe 控件、路由解析及 `probe --diff` 探针）；页面模块与场景经 `ps scaffold` 生成并显式注册 |
| **多步造数三态对账与脱敏** | 网络超时导致重复下单、多角色流程串号、敏感业务数据泄露 | `SeedOutcome` 区分 `created` / `rejected` / `unknown`，可选 `verified` 单独记录验收。单 worker 零重试，结果未知或验收失败时停止交接。`Scenario` 支持 `params` 透传、同角色会话复用与跨角色 `env` 隔离。`ps runs --scenario` / `--scenario-run` 按步骤串联回查。字段级 `sensitive` 驱动单步与跨步骤全链路脱敏及诊断包导出 |

---

## 3. 系统化分级模型

为避免“核心引擎、演示靶场、真实业务系统、过程研发文档”混杂，PageSeed 按以下四个维度建立统一分级。

### 3.1 代码与项目资产分级（L0 ~ L3）

| 层级 | 目录与文件 | 职责与边界 |
| --- | --- | --- |
| **L0 · 引擎内核层** | `src/cli.ts`、`src/cli/`、`src/core/` | 系统无关的 CLI、工作簿解析、模板、CDP 附着、会话、路由、域名护栏、脱敏、台账、脚手架与通用控件原语。**禁止包含任何特定业务系统的逻辑或 URL。** |
| **L1 · 系统适配层** | `src/systems/<system>/`、`src/systems/registry.ts`、`src/systems/scaffolded-registry.ts`、`config/` | 按接入对象与成熟度分为三类：<br>• **L1-Ref（内置参考靶场）**：`demo/` 与 `src/systems/demo/`，仅作为沙箱演示与核心引擎自测靶场，**不代表真实业务系统**；<br>• **L1-Pilot（试点接入系统）**：通过 `ps scaffold` 新建并在 `scaffolded-registry.ts` 静态注册、正在真实测试环境验证的系统；<br>• **L1-Prod（成熟业务适配）**：已稳定运行、具备完整造数读回与回归覆盖的内部系统（跨模块场景在 `registry.ts` 注册）。 |
| **L2 · 数据与运行态** | `data/`、`*.local.*`、`.auth/`、`output/` | 工作簿样例与本地业务数据、本机环境覆写、认证状态与运行台账。数据与代码分离，认证、本机配置与运行产物严禁提交公共仓库。 |
| **L3 · 验证与文档层** | `tests/`、`docs/` | `tests/` 覆盖引擎内核测试与各系统回归；`docs/` 顶层仅保留核心产品与操作/接入文档，过程设计稿与历史版本验收归档至 `docs/archive/`。 |

### 3.2 系统接入成熟度分级（Adapter Readiness：Level 1 ~ Level 3）

陌生内部系统接入不必一次性写完所有接口，应按以下三级渐进交付：

| 成熟度 | 必须实现的能力 | 交付效果与适用场景 |
| --- | --- | --- |
| **Level 1 · 附着填表级** | `schema.ts`、`urlPatterns`、`assertReady`、`fill`、`readValues` | 用户在已登录浏览器打开表单后，即可用 `pageseed fill --url ...` 原位补填、支持 `--only-empty` 防覆盖与填前后对照，完成后人工检查提交。 |
| **Level 2 · 契约采值与安全级** | `template init/check/upgrade` 闭环、`defineWorkbookSchema`/`validateCase` 条件校验、`sensitive` 敏感字段声明、`fieldLocator`（含 `detail`）、`readValidationErrors`、`fillEffects`、配套 `capture` 采值与 `FieldProgress` 续填埋点 | 支持业务人员自助维护标准 `.xlsx`（含多具名明细表）、离线拦截条件字段冲突、从页面反向采集用例、页面红字提示扫描、失败局部续填与全链路脱敏。 |
| **Level 3 · 造数与回归级** | `open`（托管导航与 `params`）、`seed`（提交并按业务 ID 读回，覆盖 `created`/`rejected`/`unknown`）、跨模块/多角色 `Scenario`（含 `seed --scenario` 与 R1 `fill --scenario`）、`tests/<system>-<module>.spec.ts` | 支持批量自动造数、动态多步骤/多角色流程编排、短流程 E2E 回归与未知状态熔断核对。 |

### 3.3 运行动作与安全分级（R0 ~ R2）

| 级别 | 对应命令 | 副作用与护栏要求 |
| --- | --- | --- |
| **R0 · 离线 / 只读检查** | `list`、`cases`、`doctor`、`env init`、`probe`、`capture`、`template init/check/upgrade`、`validate`、`fill/seed --dry-run`、`runs`、`inspect` | 不向目标系统写数据。探针读取结构，采值只读当前对象并在本机新建或明确追加工作簿，预检不占用、不发送。 |
| **R1 · 页面操作不提交** | `fill`、`browser open` | 附着填写检查 `allowedOrigins` / `blockedOrigins`，支持 `--only-empty` 保护已有输入。`browser open` 只负责启动浏览器，打开地址前需自行确认授权。结束后保持窗口打开交由人工处理。失焦保存和即时上传可能造成实际写入，须提前说明与授权。 |
| **R2 · 业务提交与造数** | `seed`（单条、批量、`--scenario`）、`test` | 仅在显式授权的测试环境执行。严格单 worker、零重试。提交前记录查询线索，遇 `unknown`（退出码 `2`）或 `created` 且 `verified: false`（退出码 `1`）停止批量和场景，先核查原记录。 |

### 3.4 创建事实和验收结论

本机检查点记录固定输入的指纹、允许动作、意图、回执与完成状态，服务于审计和恢复。工作簿仍是唯一业务输入。只有适配层知道什么请求允许发送、哪个键稳定、哪种读回可信以及怎样计算预期。私有记录不能代替跨机器幂等。

`created` 需要真实业务编号。旧模块可省略 `verified` 并兼容返回 0，调用方不得把未声明当成通过。独立验收区分 PASS、FAIL 和 INCOMPLETE，缺证据也不能交接。明确未创建才可返回 `rejected`。提交可能已发生且查证不清时保留 `unknown`，禁止重发。字段进度 `stage: 'verified'` 只证明当前控件已核对。

具体能力与证据见[内置模块矩阵](archive/v1.3.0/module-matrix.md)。实际接入按页面分别验收，尤其要核实所用角色与副作用。

### 3.5 文档治理分级

- **一级主文档（`docs/` 顶层）**：面向当前使用者、接入开发者与 Agent 的权威入口：
  - [产品定义与系统化分级](product-definition.md)（本页）
  - [日常使用指南](daily-use.md)（面向业务与 QA）
  - [内部系统接入与 Agent 极速适配指南](internal-adapter.md)（面向开发与 Agent）
  - [下一阶段开发设计方案（Wave 6）](next-phase-plan.md)（已完成 Wave 6 本地开发交付与 118/118 项验收；历史验收归档见 [Wave 1–3](archive/next-phase-wave1-3.md) · [Wave 4–5](archive/next-phase-wave4-5.md)）
- **项目级 Agent Skills（`.agents/skills/`）**：参考模块化 Skill 规范拆分为 `pageseed-onboarding`（陌生系统接入）、`pageseed-workbook`（Excel 契约与采值）与 `pageseed-dev`（内核开发与重构护栏）。
- **归档文档（`docs/archive/`）**：保留历史版本的路线图、缺口分析、版本开发规格与阶段性验收记录，供追溯参考，不作为当前产品方向指导。

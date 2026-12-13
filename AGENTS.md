# PageSeed 工作约定

**PageSeed（页籽）** 是面向企业内部 Web 系统的**纯 CLI 确定性填表、造数与轻量 E2E 回归工具**：以 **Excel（`.xlsx`）** 作为单一业务数据源，通过 **TypeScript + Playwright** 复用显式注册的页面模块，在日常执行阶段**不依赖实时大模型**、不做独立 TUI/GUI。详细定位见 [docs/product-definition.md](docs/product-definition.md)。

## 系统化分级与改动边界

- **L0 引擎内核（`src/cli.ts`、`src/cli/`、`src/core/`）**：系统无关的 CLI、工作簿契约、模板、CDP 附着、会话、路由与域护栏、脱敏、台账、脚手架与通用控件原语。禁止写入特定业务系统的 URL 或业务逻辑。
- **L1 系统适配（`src/systems/<system>/modules/`、`src/systems/registry.ts`、`config/`）**：
  - `demo/` 与 `src/systems/demo/` 属于 **L1-Ref 内置参考靶场与引擎自测样板**，不是业务系统本体。禁止将真实内部系统逻辑写入 `demo`，新系统必须用 `ps scaffold` 独立创建并显式注册。
  - 新系统按成熟度分级渐进接入：**Level 1（附着填表）→ Level 2（模板采值与脱敏）→ Level 3（造数读回与回归）**，详见 [docs/internal-adapter.md](docs/internal-adapter.md)。
- **L2 数据与运行态（`data/`、`*.local.*`、`.auth/`、`output/`）**：数据值在 `data/` 的 Excel 中维护；实例配置使用 `*.local.json`；认证状态放 `.auth/`；运行产物放 `output/`，分享前检查业务数据和认证信息。
- **L3 文档与验证（`docs/`、`tests/`、`.agents/skills/`）**：`docs/` 顶层维护产品定义、日常使用、接入指南与下一阶段开发计划；历史版本规格与验收归档在 `docs/archive/`，不要把过程开发草稿混入顶层主文档。项目内建 Agent Skills 位于 `.agents/skills/`（`pageseed-onboarding`、`pageseed-workbook`、`pageseed-dev`），执行对应任务时先读取对应 `SKILL.md`。

## 会话与开发红线

- 从 [README.md](README.md) 获取运行命令。修改某个系统或模块前，显式读取 `src/systems/<system>/AGENTS.md`、模块 README、`schema.ts`、`page.ts` 及相关 `tests/`。从根目录开始的会话需要主动打开这些文件。
- 新页面先确认控件、字段联动、自动保存和验收依据，再新增模块、工作簿、说明和注册项。数据值在 Excel 中维护，字段形态改 schema 和模板，定位变化改页面模块，流程预期改场景，部署参数改环境配置。
- 新环境先用 `ps doctor` 排查，再按系统约定选择 `ps login` 或本地浏览器附着（`ps browser open` + CDP）。用 `ps scaffold` 新建适配、显式注册，再用 `ps template init/check` 生成及核对工作簿。
- 已授权的陌生页面先用 `ps probe --url … --json` 查看控件元数据。脚手架在 `src/systems/scaffolded-registry.ts` 维护模块和场景的静态注册，`src/systems/registry.ts` 负责合并注册项。
- Fill 完成后保留窗口供人工操作，受 `allowedOrigins`/`blockedOrigins` 保护。Seed 必须读回真实创建结果并区分 `created` / `rejected` / `unknown`，提交结果未知时先查询。Test 上下文独立，断言业务记录或错误。
- 适配应通过 schema 声明敏感字段（`sensitive: true`）。进度及返回结果通过运行接口记录，页面模块自身避免输出原始业务数据。诊断包分享前人工检查。
- 同路径子表用 `urlQuery`，按记录或角色区分时实现只读的 `readIdentity`。来源拒绝优先，附着、重定向和写前复核。只有 `capture` 可从已打开页面读取业务值用于采集，禁止取锁、进入编辑或触发保存。探针只读控件结构。
- 维护 `items` 与具名 `details` 时复用 `detailSchemas()`。定位字段只核对，按业务行号和完整标识确认明细。声明 `fillEffects`，验证补空不清除下游。写前记录 started，读回一致才记录 verified。不要将控件进度当作创建验收。
- `prepareSeed` 离线预检只读。实际执行在 `beforeOpen` 核对原记录，首次副作用前固定意图。验收未通过的 created 保留业务编号并返回 1，unknown 返回 2，均阻止后续步骤。不要清理或提交私有检查点、认证、实际附件和原始快照。回退代码时保留未决记录。
- 维护公共契约时核对 [能力矩阵](docs/archive/v1.3.0/module-matrix.md) 与 [验收对照](docs/archive/v1.3.0/acceptance.md)。示例校验只解析纯数据，CLI 仅运行固定的本地预览参数，禁止把文档当脚本执行。多系统测试使用独立配置，显式选系统。
- 先运行受影响的检查，再运行 `npm run check` 和 `npm test`。报告运行命令、实际结果、证据路径和未验证环境。保留单 worker 与零重试。

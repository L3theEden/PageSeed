# PageSeed 下一阶段开发设计方案（Wave 6：场景台账、Hash 路由、L0 公共出口与脚手架升级）

> 本页保留 Wave 6 的原始基线和规划。后续能力、迁移方式及验证范围见 [v1.3.0 验收记录](archive/v1.3.0/acceptance.md)。

日期：2026-12-11  
代码基线：Wave 4–5 本地交付完成（`npm run check` 退出码 `0`，`npm test` **106/106** 通过；历史归档见 [Wave 1–3](archive/next-phase-wave1-3.md) 与 [Wave 4–5](archive/next-phase-wave4-5.md)）  
运行基线：Node 24+，纯 CLI + TypeScript + Playwright，单 worker、零重试  
适用对象：负责核心引擎演进的开发者与 Coding Agent（如 Codex）

> [!IMPORTANT]
> 本方案严格遵守 [产品定义与系统化分级](product-definition.md)、[AGENTS.md](../AGENTS.md) 与 [pageseed-dev 技能](../.agents/skills/pageseed-dev/SKILL.md) 的全部红线：
> - **L0 内核绝对通用**：`src/core/` 与 `src/cli/` 严禁出现任何特定业务系统名、URL 或专有逻辑；
> - **100% 离线可验证**：所有新增功能均在本地单元测试、本地演示页与独立临时项目脚手架测试中闭环验收；
> - **向后兼容**：既有 106/106 项测试、既有 History 路由模式、细粒度导入路径、历史无 `scenario` 字段的 `run.json` 全部兼容。

---

## 一、目标与范围

Wave 4–5 补齐了多步/多角色 `Scenario`、条件校验、多明细表、企业控件与 `probe --diff` 后，还有 **4 处高频工程短板**直接影响企业真实 SPA 系统接入与日常排查：

1. **台账无法按场景聚合排查**：Wave 4 已在每步 `run.json` 中落盘 `scenario: { name, runId, stepIndex }`，但 `ps runs` 尚不支持按 `--scenario` 或 `--scenario-run` 过滤，表格也未展示场景与步骤序号，多步流程遇 `unknown` 或失败时难以一键拉出整条链路。
2. **业务模块导入路径零散**：新业务模块往往要写 5~6 行 `../../../../core/...` 细粒度相对导入，母版缺少稳定的 L0 公共出口。
3. **脚手架滞后于 Wave 4–5**：`ps scaffold module` 生成的 `schema.ts` / `page.ts` 仍为旧版（未用 `defineWorkbookSchema`、2 参 `fieldLocator`、多行深层导入），且缺少 `ps scaffold scenario <系统> <场景>` 静态生成与注册能力。
4. **缺少 Hash 路由（`#/`）SPA 支持**：许多企业内部前端（Vue Router hash 模式、React HashRouter、老版 AngularJS）用 `#/` 区分同一域名下的子页面（如 `https://host/#/filings/123/section/a` 或 `https://host/portal/#/order/new?tab=1`）。当前 `src/core/route.ts` 只匹配 `url.pathname` 且禁止 `urlPatterns` 含 `#`，`probe` 无法推导 `#/` 建议路由且快照校验拒绝 `#`，`last` / 续填建议也会因 `#` 直接回退丢弃。

### 明确非目标（YAGNI 边界）
- 本批不涉及 Windows 平台适配或独立 npm 发包；
- 不改变 `run.json` 既有文件结构与权限（仍为 `0600`）；
- 不强行重写既有 `src/systems/demo/` 模块的导入路径（保持最小改动面与既有测试零抖动）。

---

## 二、任务总览（Wave 6）

| 任务 | 核心改动 | 涉及文件 |
| --- | --- | --- |
| **6.1 `ps runs` 场景串联检索与展示** | `listRuns` 支持 `scenario` / `scenarioRunId` 过滤、`--scenario-run` 按 `stepIndex` 升序排列、表格新增「场景」列与 `--json` 场景字段 | `src/core/ledger.ts`、`src/cli/commands/ledger.ts`、`src/cli/args.ts` |
| **6.2 L0 内核公共导出入口** | 新增 `src/core/index.ts` 聚合导出面向业务适配层的全部稳定类型、契约、路由与控件原语 | 新增 `src/core/index.ts` |
| **6.3 `ps scaffold` 对齐 Wave 4–5** | 升级 `scaffold module` 样板（`src/core/index.ts` + `defineWorkbookSchema` + 4 参 `fieldLocator`）；新增 `ps scaffold scenario <系统> <场景>` 及 `scaffolded-registry.ts` 幂等静态注册 | `src/core/scaffold.ts`、`src/cli/commands/scaffold.ts`、`src/cli/commands/info.ts`、`src/cli/args.ts`、`src/systems/scaffolded-registry.ts`、`src/systems/registry.ts` |
| **6.4 Hash 路由（`#/`）全链路支持** | `urlPatterns` / `matchesPageUrl` / `resolveByUrl` 原生支持 `#/` 子路由与 `parseRoutePath` 助手；`probe` / `probe-snapshot` 支持 `#/` 建议路由与脱敏；`attach` / `last-run` / `recovery` 安全兼容无查询串的 `#/` 路由 | `src/core/route.ts`、`src/core/probe.ts`、`src/core/probe-snapshot.ts`、`src/core/attach.ts`、`src/core/last-run.ts`、`src/core/recovery.ts` |

---

## 三、详细设计（可直接按此编码）

### 6.1 `ps runs` 场景串联检索与展示

#### 1. 内核层（`src/core/ledger.ts`）
- 扩展 `RunRecord` 接口：
  ```ts
  scenario?: {
    name: string;
    runId: string;
    stepIndex: number;
  };
  ```
- 扩展 `RunFilters`：
  ```ts
  export type RunFilters = {
    system?: string;
    module?: string;
    status?: string;
    scenario?: string;
    scenarioRunId?: string;
    limit?: number;
  };
  ```
- 参数校验：
  - 若提供 `filters.scenarioRunId`，复用既有 `runIdPattern` 校验格式，无效时明确抛错（`--scenario-run 格式无效`）；
  - 若提供 `filters.scenario` 为空串或纯空白，明确抛错（`--scenario 不能为空`）。
- 过滤与排序规则：
  - `listRuns` 返回项新增可选字段：`scenario?: string`、`scenarioRunId?: string`、`stepIndex?: number`（仅当 `run.json` 含合法 `scenario` 元数据时填充；历史无 `scenario` 字段的 `run.json` 保持完全兼容，不传场景筛选时照常列出，传了 `scenario` 或 `scenarioRunId` 时跳过）；
  - 当过滤条件包含 `scenarioRunId` 时，先收集该 `scenarioRunId` 下匹配的全部步骤，**按 `stepIndex` 升序排列**（若同序则按 `runId` 升序），**再应用 `limit` 截断**，确保排查时一眼看到第 1 步 → 第 N 步的真实执行链路；
  - 未传 `scenarioRunId` 时，保持现有按 `runId`（时间戳）降序排列并在匹配后应用 `limit` 的行为不变；
  - 遇到不可读记录时，只要传入了 `system` / `module` / `scenario` / `scenarioRunId` 或非 `'记录不可读'` 的 `status`，即跳过该不可读项。

#### 2. CLI 层（`src/cli/args.ts`、`src/cli/commands/ledger.ts`）
- `src/cli/args.ts`：
  - `settings` 新增 `'scenario-run': { type: 'string' }`；
  - 更新 `usage` 中 `runs` 帮助行：
    `runs [--system <系统>] [--module <模块>] [--status <状态>] [--scenario <场景>] [--scenario-run <场景运行ID>] [--limit <数量>]`
- `src/cli/commands/ledger.ts`：
  - `runs` 允许选项新增 `'scenario'`、`'scenario-run'`；
  - 校验 `--scenario` / `--scenario-run` 非空（去除首尾空白校验，且 `scenarioRunId` 由 `listRuns` 校验格式）；
  - 终端表格新增「场景」列（置于「模块」之前或之后均可，推荐：`['运行 ID', '状态', '场景', '模块', '用例', '用例说明', '业务 ID', '查询']`），当记录含 `scenario` 时渲染为 `${row.scenario}#${row.stepIndex}`（无 `stepIndex` 时仅显示 `row.scenario`），非场景运行显示为空；
  - `--json` 输出完整返回项数组（含 `scenario`、`scenarioRunId`、`stepIndex`，与既有字段 100% 向后兼容）。

---

### 6.2 L0 内核公共导出入口（`src/core/index.ts`）

#### 目标
为 `src/systems/<system>/` 下的页面模块、场景脚本与模块测试提供单一、清晰、系统无关的 L0 公共导入入口，同时保持现有细粒度路径（`src/core/workbook.ts`、`src/core/controls/form.ts` 等）100% 兼容。

#### 导出清单（纯 re-export，不含任何运行时副作用）
1. **契约与工作簿（来自 `./workbook.ts`）**：
   - 值：`defineWorkbookSchema`、`loadWorkbook`、`selectCase`、`applyOverrides`、`assertSeedInput`、`assertCaseValid`、`fieldSpec`、`WorkbookInputError`、`WorkbookValidationError`
   - 类型：`CaseValidationIssue`、`CaseValidationMode`、`DetailSchema`、`FieldDefinition`、`FieldKind`、`FieldOption`、`FieldValue`、`TypedWorkbookCase`、`WorkbookCase`、`WorkbookItem`、`WorkbookLocation`、`WorkbookOptions`、`WorkbookSchema`
2. **页面模块与运行结果（来自 `./module.ts`、`./run.ts`）**：
   - 类型：`Environment`、`FieldProgress`、`PageModule`、`PageValues`、`Progress`、`SeedOutcome`、`RunResult`
3. **导航与路由助手（来自 `./environment.ts`、`./route.ts`）**：
   - 值：`navigate`、`parseRoutePath`、`matchesPageUrl`
4. **场景编排（来自 `./scenario.ts`）**：
   - 类型：`Scenario`、`ScenarioContext`、`ScenarioStepOptions`、`ScenarioReport`
   - 值：`runScenario`
5. **通用控件原语（来自 `./controls/form.ts`）**：
   - `export * from './controls/form.ts'`（完整包含 `unique`、`textValue`、`normalizeSpaces`、`normalizeMoney`、`visibleAlerts`、`waitForSettled`、`switchTab`、`switchValue`、`checkboxGroupValue`、`radioGroupValue`、`chooseAsync`、`choosePortalOption`、`chooseCascade`、`clearedValue`、`fileValue`、`richTextValue`、`calendarDateValue`、`dialogControl`、`drawerControl`、`inFrame`、`ensureDetailRow`、`ensureDetailRowByKey`、`removeDetailRow`）。

#### 边界红线
- **禁止**从 `src/core/index.ts` 导出底层内部实现（如 `origin-guard.ts`、`session-lifecycle.ts`、`xlsx-append.ts`、`attach.ts`、`redact.ts` 内部函数），防止业务适配层绕过引擎护栏。

---

### 6.3 `ps scaffold` 对齐 Wave 4–5（模块样板升级 + `scaffold scenario`）

#### 涉及文件
- 修改：`src/core/scaffold.ts`、`src/cli/commands/scaffold.ts`、`src/cli/commands/info.ts`、`src/cli/args.ts`、`src/systems/scaffolded-registry.ts`、`src/systems/registry.ts`

#### 1. 升级 `scaffold module` 生成样板
- **`schema.ts`**：改用 `defineWorkbookSchema` 并从 `../../../../core/index.ts` 导入：
  ```ts
  import { defineWorkbookSchema } from '../../../../core/index.ts';

  export const schema = defineWorkbookSchema({
    moduleId: '<moduleName>',
    version: 1,
    fields: {
      business_code: { kind: 'text', label: '业务编号' },
    },
    // 按需添加 details: { <明细表名>: { label: '...', fields: { ... } } } 与第二个参数 validateCase 条件校验回调。
  });
  ```
- **`page.ts`**：
  - 统一从 `../../../../core/index.ts` 导入 `navigate`、`textValue`、`unique`、`visibleAlerts` 以及类型 `PageModule`、`TypedWorkbookCase`；
  - `fieldLocator` 升级为 4 参形态：
    `fieldLocator: (page, field, _lineNo, _detail) => field === 'business_code' ? businessCode(page) : undefined,`
  - 保留既有占位符字面量（`'/confirmed-form-route/${moduleName}'`、`'Confirmed form title'`、`'confirmed-business-code'`），保证既有 `tests/scaffold.spec.ts` 字符串替换断言与回归行为 100% 兼容。
- **`tests/<system>-<module>.spec.ts`**：从 `../src/core/index.ts` 导入 `loadWorkbook`、`selectCase`。

#### 2. 新增 `ps scaffold scenario <系统> <场景>`
- **CLI 语法（`src/cli/args.ts`、`src/cli/commands/scaffold.ts`）**：
  - `usage` 更新为：`scaffold system <系统> | scaffold module <系统> <模块> | scaffold scenario <系统> <场景>`
  - `scaffold` 命令支持 `arg === 'system' | 'module' | 'scenario'`：`system` 需 3 个位置参数，`module` 与 `scenario` 均需 4 个位置参数，均校验 `checkName` slug 规则；`scenario` 先通过 `requireSystem(root, systemPath, system)` 确认系统目录已存在。
- **生成文件清单**：
  1. `src/systems/<system>/scenarios/<scenario>.ts`：
     - 导出 `export const scenario: Scenario = async ctx => { ... };`
     - 从 `../../../core/index.ts` 导入类型 `Scenario`；
     - 样板内容保持最小、无硬编码虚假业务 ID，并明确给出接入提示：
       - 示例展示 `ctx.step({ module: '<first-module>', caseId: ctx.caseId ?? 'EXAMPLE_001', overrides: ctx.overrides, params: ctx.params })`（带注释提示替换为本系统已注册模块名）；
       - 演示 `if (first.exitCode || ctx.dryRun || ctx.mode === 'fill') return first.exitCode;`（天然兼容 `dryRun` 与 R1 `fill --scenario`）；
       - 注释示例展示前一步 `outcome?.status === 'created'` 后通过 `params` 透传业务 ID 及按需传 `env` 切换角色。
  2. `tests/<system>-scenario-<scenario>.spec.ts`：
     - 独立 Playwright 测试骨架，使用 `PAGESEED_${SYSTEM}_TEST_URL` 环境变量门控（未配置时 `test.skip`），导入 `scenario` 作为类型检查锚点。
  3. 自动更新 `src/systems/scaffolded-registry.ts` 并返回包含该注册文件路径的 `ScaffoldResult`。
- **静态注册演进（`src/systems/scaffolded-registry.ts` + `src/systems/registry.ts`）**：
  - `src/systems/scaffolded-registry.ts` 由脚手架统一维护两个显式静态数组（同一把文件锁 `.lock` + 原子临时文件 rename，彻底避免并发写入冲突）：
    ```ts
    // 由 ps scaffold module / scenario 维护，模块与场景通过上方的静态导入显式注册。
    import type { PageModule } from '../core/module.ts';
    import type { Scenario } from '../core/scenario.ts';

    export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [
    ];

    export const scaffoldedScenarios: readonly (readonly [string, string, Scenario])[] = [
    ];
    ```
  - 解析器 `updatedRegistry` 兼容读取现有空模板（仅含 `scaffoldedModules` 的旧格式可平滑升级写入双数组，但若检测到用户手工添加的非脚手架代码仍严格报错拒绝覆盖！）；
  - `modules` 与 `scenarios` 均按 `system/name` 字典序稳定排序，重名时报错拒绝覆盖；
  - 并发执行 `scaffold module` 与 `scaffold scenario` 时，共享同一锁路径与互斥重试语义（与既有 `tests/scaffold.spec.ts` 并发测试机制对齐）。
- **`src/systems/registry.ts` 合并注册**：
  - 将 `registeredScenarios` 初始化为 `demo` 既有场景（`profile-delivery`、`filing-flow`），随后遍历 `scaffoldedScenarios` 合并进 `registeredScenarios`，若同一 `<system>/<name>` 重复注册直接抛错 `场景 ${system}/${name} 重复注册`。
- **`src/cli/commands/info.ts`（`ps list` 边界处理）**：
  - 若某系统已通过 `scaffold scenario` 注册了场景但尚未注册模块（只出现在 `scenarios` 中、尚未出现在 `systems` 中），`ps list` 汇总系统集合应取 `[...new Set([...systems.keys(), ...scenarios.keys()])]`；当系统暂无模块时，`--json` 正常返回 `modules: []` 与 `scenarios: [...]`，终端表格输出一行占位行（模块列为空）以便用户看到已注册的场景。

---

### 6.4 Hash 路由（`#/`）全链路支持

#### 背景与核心语义
企业内部 SPA 常见形如 `https://host/#/filings/123/section/a`、`https://host/portal/#/filings/123/section/a?tab=1` 的 Hash 路由（Vue Router hash 模式 / React HashRouter / AngularJS）。需要全链路无缝支持，同时**绝不削弱对 OAuth `#access_token=...` 或查询参数泄露的既有防线**。

#### 1. 路由解析与 `urlPatterns` 匹配（`src/core/route.ts`）
- **新增公开助手 `parseRoutePath(value: string | URL)`**（同步由 `src/core/index.ts` 导出）：
  ```ts
  export interface ParsedRoutePath {
    pathname: string;      // 如 '/' 或 '/portal/'
    hashPath?: string;     // 仅当 url.hash 以 '#/' 开头时存在，已去掉前导 '#' 与 hash 内 '?' 及后续查询串，如 '/filings/123/section/a'
    hashQuery?: string;    // hash 内 '?' 及后续部分（如有）
    routePath: string;     // 若有 hashPath 为 `${pathname}#${hashPath}`，否则为 pathname
  }
  ```
- **升级 `urlPatterns` 匹配规则（`matchesUrlPattern(url, pattern)`，供 `resolveByUrl` 与 `matchesPageUrl` 共用）**：
  - **普通 History 模式 pattern（不含 `#`）**：如 `'/order/new'`、`'/filing/*/section/a'`、`'/apply/**'`，行为与既有 100% 一致——只匹配 `url.pathname`（继续兼容页内锚点如 `/order/new#section-2`；且**不会**静默匹配 `'/#/order/new'`，避免 History 根路径 `'/'` 与 Hash 子路由误撞）。
  - **Hash 路由 pattern（含恰好一个 `#/`）**：如 `'/#/filings/*/section/a'`、`'/portal/#/filings/**'`、`'/portal#/order/new'`：
    - 校验规则：pattern 必须以 `'/'` 开头，不允许 `?` 或 `\`，最多包含 1 个 `#`，且 `#` 后必须紧跟 `'/'`（拒绝裸锚点 pattern 如 `'/order/new#top'`）；
    - 将 pattern 在 `#` 处拆分为 `pathPattern` 与 `hashPattern`（均复用现有 `matchesPath` 段级校验，各自支持精确段、`*` 与末尾 `/**`）；
    - 匹配条件：目标 URL 的 `url.pathname` 匹配 `pathPattern`，**且**目标 URL 必须存在 `hashPath`（即 `url.hash.startsWith('#/')`）并匹配 `hashPattern`（已自动忽略 hash 内部 `?tab=1` 查询串）。
  - 这样 `ps fill --url`、`ps capture --url`、附着 `fill --scenario`（`src/core/run.ts:210` 的 `matchesPageUrl`）全部原生支持 `#/` 路由自动选路！

#### 2. 只读探针与快照校验（`src/core/probe.ts`、`src/core/probe-snapshot.ts`）
- **`routeMetadata(url)`（`src/core/probe.ts`）**：
  - 抽离通用段脱敏函数 `sanitizePathSegments(path)`（仅保留符合 `/^(?:[a-z][a-z_-]{0,31}|v[0-9]{1,3})$/i` 或空段的静态段，其余 ID/动态段在 `pathname` 中替换为 `…`、在 `urlPattern` 中替换为 `*`）；
  - 当目标 URL 含 `hashPath`（`url.hash.startsWith('#/')`）时：
    - `pathname` 输出 `${sanitizedPathname}#${sanitizedHashPath}`（如 `'/#/filings/…/section/a'` 或 `'/portal/#/filings/…/section/a'`）；
    - `urlPattern` 输出 `${patternPathname}#${patternHashPath}`（如 `'/#/filings/*/section/a'`，可直接复制写进模块的 `urlPatterns`！）；
  - **`requestDetails` 脱敏细化（`src/core/probe.ts:63`）**：
    - 对 `#/` Hash 路由：将 hash 内部查询串及其所有参数值、以及 hash 路径中的非静态动态段（如 `12345`、`FLG-0001`）加入 `requestDetails` 脱敏，不把普通静态路由词误抹除；
    - 对非 `#/` 片段（如 `#token=xyz`）：维持原逻辑将整个 `url.hash` 加入 `requestDetails` 脱敏。
- **快照 Schema 校验（`src/core/probe-snapshot.ts:60-61`）**：
  - 将 `pathname` 与 `urlPattern` 正则扩展为允许可选的 `#/` 后缀：
    - `pathname`: `/^\/[a-z\d_…/-]*(?:#\/[a-z\d_…/-]*)?$/i`
    - `urlPattern`: `/^\/[a-z\d_*/-]*(?:#\/[a-z\d_*/-]*)?$/i`
  - 保证 `#/` 页面的 `probe --save` 与 `probe --diff` 完整通过校验。

#### 3. 附着提示、快捷复跑与续填命令（`src/core/attach.ts`、`src/core/last-run.ts`、`src/core/recovery.ts`）
- **`src/core/attach.ts`**：
  - `matchesPrefix`：补充对 `#/` 末尾斜杠前缀的支持（当 `desired.hash.startsWith('#/') && desired.hash.endsWith('/') && !desired.hash.includes('?')` 且 `!desired.search` 时允许前缀匹配，与 `pathname.endsWith('/')` 对称）；
  - `displayTargets`：当标签页是 `#/` Hash 路由时，在多标签歧义提示中展示经脱敏的路由轮廓（如 `#/filings/…/section/a` + 若含 hash 查询串则追加 `?…`），而非一律折叠成不透明的 `#…`（普通非 `#/` 片段仍保持 `#…`），既防泄密又能让用户分辨同一 SPA 下的不同子页签。
- **`src/core/last-run.ts` & `src/core/recovery.ts`**：
  - 定义安全的无查询 Hash 路由判定 `isCleanHashRoute(url: URL)`：`!url.search && url.hash.startsWith('#/') && !/[?=]/.test(url.hash)`（严格排除 OAuth `#access_token=...`、任何 `=` 键值片段、以及 `?` 查询串）；
  - `last-run.ts` 的 `normalize`：当 `url` 不含 `?`、且无 `#` 或满足 `isCleanHashRoute(page)` 时允许保留 `page.href` 供 `ps last` 复跑；若含 `?`、`=` 或非 `#/` 片段，继续严格拒存并清除旧记录；
  - `recovery.ts`：当失败页是干净的 `#/` 路由（满足 `isCleanHashRoute(url)`）时，续填建议直接输出 `--url <url>`；含查询串或非 `#/` 片段时继续回落到 `--url-clip`。

---

## 四、自动化验收测试矩阵

| 测试文件 | 必测覆盖点 |
| --- | --- |
| `tests/phase-cli.spec.ts`（扩展）或新增 `tests/ledger-scenario.spec.ts` | 1. 跑通真实 `filing-flow`（或 `profile-delivery`）场景生成多步 `run.json` 后：`ps runs --scenario <name> --json` 精确返回该场景所有步骤；<br>2. `ps runs --scenario-run <scenarioRunId> --json` 严格按 `stepIndex` 升序返回整条链路（而非倒序），叠加 `--status` / `--limit` 行为正确；<br>3. 终端表格输出含「场景」列并显示 `<name>#<stepIndex>`；<br>4. 兼容旧无 `scenario` 字段的 `run.json`（不筛场景时正常列出，筛场景时跳过）；<br>5. 非法 `--scenario-run` 格式与空 `--scenario` 报错拦截。 |
| `tests/scaffold.spec.ts`（扩展） | 1. 既有 3 项脚手架测试全绿（验证 `scaffold module` 升级到 `src/core/index.ts`、`defineWorkbookSchema` 与 4 参 `fieldLocator` 后仍通过从模板到附着填写/采值全链路）；<br>2. 独立临时项目中运行 `scaffold system pilot` → `scaffold module pilot intake` → `scaffold scenario pilot intake-flow`：验证生成文件、静态注册进 `scaffolded-registry.ts`、`ps list --json` 显示新场景、替换为已注册模块后 `ps seed --scenario intake-flow --dry-run --json` 成功执行；<br>3. 仅创建系统与场景（无模块）时 `ps list --json` 正常返回场景；<br>4. 重名场景、系统不存在、手工篡改 `scaffolded-registry.ts` 安全拒绝覆盖；<br>5. 并发执行 `scaffold module` 与 `scaffold scenario` 后两条静态注册项均完整保留，晚期失败可安全回滚。 |
| `tests/hash-route.spec.ts`（新增） | 1. `parseRoutePath` / `matchesPageUrl` / `resolveByUrl`：验证 `'/#/filings/*/section/a'`、`'/portal/#/filings/**'`、hash 内含 `?tab=1` 查询串、History 路由与 Hash 路由互不误撞、裸锚点 pattern（如 `'/a#top'`）与多 `#` 报错拦截；<br>2. `probe` + `probe --save` + `probe --diff`：对 `#/` 子路由页面正确推导 `pathname: '/#/…'` 与 `urlPattern: '/#/*/…'`，脱敏动态 ID 与 hash 查询值，快照校验与 diff 正常通过；<br>3. `last-run` & `recovery`：干净 `#/` 路由（如 `http://127.0.0.1:4180/#/order/new`）可正常写入 `last` 并输出 `--url` 续填；含 `#/order/new?token=secret` 或 `#access_token=abc` 严格拒存 `last` 且续填回退 `--url-clip`；<br>4. `attach` 歧义提示展示脱敏后的 `#/` 路由路径而非裸 `#…`，且 `#/` 末尾斜杠前缀匹配正常。 |

---

## 五、Codex 实施约束与验收门禁

1. **按顺序实施**：`6.4`（Hash 路由基础，使 `parseRoutePath` 同步进入 `index.ts`）→ `6.2`（`src/core/index.ts`）→ `6.1`（`ps runs` 场景检索）→ `6.3`（`ps scaffold` 对齐与 `scaffold scenario`），完成后同步核对帮助文案和 `docs/daily-use.md` / `docs/internal-adapter.md`。
2. **严守分级红线**：`src/core/` 与 `src/cli/` 不得出现 `demo`、`filing` 或具体业务词；保持 `playwright.config.ts` 单 worker 与零重试；`#/` 路由绝不得放行 OAuth `#access_token=...` 或查询参数泄露到 `last-run`、日志或探针快照。
3. **验证命令与汇报要求**：
   - 先运行受影响定向测试：
     ```bash
     npx playwright test tests/hash-route.spec.ts tests/v11-safety-routing.spec.ts tests/phase-cli.spec.ts tests/scaffold.spec.ts tests/probe-wave5.spec.ts
     ```
   - 全部完成后运行全量门禁并记录实际通过数：
     ```bash
     npm run check
     npm test
     ```
   - 在本节末尾补充 **六、本地验收记录**（记录日期、Node 版本、命令结果与通过数）。

## 六、本地验收记录

2026-12-11 在 macOS arm64、Node v24.23.0 和 Playwright Chromium 上完成。实施顺序为 6.4 → 6.2 → 6.1 → 6.3，两组测试均为单 worker、零重试、零跳过、零不稳定用例。

| 门禁 | 实际结果 | 本地证据 |
| --- | --- | --- |
| 第五节所列 `npx playwright test` 定向命令 | **27/27 通过**，41.6 秒。Hash 路由 6 项、域护栏 5 项、场景台账与 CLI 6 项、脚手架 6 项、同源 iframe 探针 4 项 | `output/playwright/wave6-targeted-report.json`、`output/acceptance/wave6-targeted.log` |
| `npm run check` | `tsc --noEmit` 退出码 `0` | `output/acceptance/wave6-check.log` |
| `npm test` | **118/118 通过**，约 2 分钟 | `output/playwright/wave6-full-report.json`、`output/acceptance/wave6-full.log` |

- **6.4 Hash 路由**。在本地 Chromium 验证 `fill --url` 与 `capture --url` 自动选路、结构快照保存与差异比较、标签歧义提示、精确复跑和续填。含查询值或 OAuth 片段时，续填使用 `--url-clip`，`last` 拒存。用混合编码和填写中切换 Hash 的用例核对日志、台账及探针输出。禁止来源在连接 CDP 前拦截，跨域重定向后无法写入。
- **6.2 公共入口**。核对 `src/core/index.ts` 的 36 个运行时导出与原模块实现一致，域护栏、会话、附着、底层脱敏与 XLSX 追加保留在内部路径。生成模块和场景的类型检查通过。导出检查见 `output/acceptance/wave6-public-api.log`。
- **6.1 场景台账**。本地 `profile-delivery` 两个步骤均创建并读回业务记录，配送记录关联第一步返回的档案 ID。实际 `run.json` 权限为 `0600`。场景名筛选、场景运行 ID、同序排序、状态与数量叠加、异常元数据及旧台账均已覆盖。
- **6.3 脚手架**。独立项目验证 `system → module → scenario`、仅场景系统的列表输出、旧注册表升级、重名和手工编辑拒绝覆盖、模块和场景并发注册及晚期失败回滚。生成样板的首步为 Fill，替换已注册模块名后可分别用 `seed --scenario … --dry-run` 和 `fill --scenario … --dry-run` 验证工作簿。旧版仅模块注册表的类型检查见 `output/acceptance/wave6-legacy-registry.log`。

本轮验收覆盖本地演示和临时项目。真实内网 SPA、SSO/MFA 与 Windows 留待相应环境验证。

---
name: pageseed-onboarding
description: Guide an Agent to onboard a new or unfamiliar internal web system into PageSeed step by step (environment setup, read-only page inspection, scaffolding, Level 1-3 PageModule implementation, template verification, and Playwright tests). Use whenever adding a new system, adding a new page module, or adapting PageSeed to an unfamiliar web form.
---

# PageSeed 陌生系统极速接入（Onboarding）

将未知的企业内部 Web 系统按 **Level 1（附着填表）→ Level 2（契约采值与脱敏）→ Level 3（造数读回与回归）** 标准渐进接入 PageSeed。

## 核心铁律

1. **禁止污染 `demo`**：`demo/` 与 `src/systems/demo/` 是内置参考靶场（L1-Ref），严禁往 `demo` 添加任何真实业务系统逻辑或环境配置。新系统必须用 `ps scaffold` 独立创建。
2. **禁止在 `src/core/` 写业务逻辑**：L0 核心引擎必须保持系统无关。
3. **先事实、后代码**：必须先在已授权测试环境中确认页面真实路由、就绪元素、控件交互、级联副作用与自动保存行为，再写 `schema.ts` 与 `page.ts`。
4. **安全与脱敏优先**：任何敏感输入（身份证、手机号、账号口令、薪资、银行卡等）必须在 `schema.ts` 声明 `sensitive: true`；环境配置必须在 `config/environments.local.json` 配好 `allowedOrigins` 与 `blockedOrigins`。

## 接入工作流

### 第 1 步：对齐规范与目标分级
开始前先读取：
- 根目录 `AGENTS.md`
- `docs/product-definition.md`
- `docs/internal-adapter.md`
- 完整参考样板：`src/systems/demo/modules/order/schema.ts` 与 `src/systems/demo/modules/order/page.ts`
- 详细字段与接口检查清单：[references/page-module-checklist.md](references/page-module-checklist.md)

向用户或环境确认本次接入目标层级：
- **Level 1（优先默认）**：支持 `--url` 附着已有/无痕浏览器原位补填与 `--only-empty` 防覆盖；
- **Level 2**：补齐 `template init/check`、`ps capture` 反向采值、脱敏、高亮定位与红字告警扫描；
- **Level 3**：已核实提交副作用与只读回读路径后，再实现托管 `open`、`seed`（三态 `created` / `rejected` / `unknown`）及回归测试。

### 第 2 步：准备测试环境与登录态（L2）
1. 基于 `config/environments.example.json`（或运行 `npm run ps -- env init --system <system> --env <env> --base-url <url> --port 9222` 生成配置片段）在受 Git 忽略的 `config/environments.local.json` 中配置 `<system>.<env>`：
   - 必填：`baseUrl`、`timeZone`
   - 安全护栏：`allowedOrigins`、`blockedOrigins`（全局与环境拒绝项叠加，拒绝优先）
   - 附着/登录：`cdpUrl`、`loginUrl`、`loginCheckUrl`、`loginDetection`、`manualLogin` 或 `storageState`
2. 运行环境自检：
   ```bash
   npm run ps -- doctor --system <system> --env <env>
   ```
3. 获取可用浏览器页面：
   - **附着方式**：`npm run ps -- browser open --port 9222` 让用户登录并停留在目标表单页；
   - **托管方式**：`npm run ps -- login --system <system> --env <env>` 完成一次登录并保存 `.auth/` 会话。

### 第 3 步：只读采证（摸清陌生页面事实）
先运行 `ps probe --url <url> --json` 获取已打开表单的控件元数据。按需用 `--scope <css>` 限定顶层文档范围，再通过页面与前端源码核实以下事实：
1. **路由模式**：精确路径或带 `*` / `/**` 通配的 `urlPatterns`；
2. **就绪标识**：不依赖 `open()` 即可独立判定当前页已加载完毕的稳定元素（供 `assertReady` 使用）；
3. **控件映射与类型**：主表字段与明细表（`items`）的 `role` / `label` / `data-testid` / `name`、数据类型（文本保留前导零、纯日期 `YYYY-MM-DD`、带偏移时间、枚举 code 与中文别名、数字、布尔）；
4. **复杂控件与联动**：非原生下拉（Portal 挂载位置与选中校验）、失焦格式化（如金额千分位用 `normalizeMoney`）、父字段变更清空子字段的 `fillEffects`、自动保存行为；
5. **可见校验提示区**：表单内红字错误/告警定位器（用于 `readValidationErrors`）；
6. **提交与只读回读（仅 Level 3）**：提交前可写入或生成的关联查询键（`correlation_ref`）、提交按钮、真实业务 ID 读回接口/页面元素，以及触发重复/未知状态时的核对线索。

### 第 4 步：脚手架生成与显式注册
1. 生成系统与模块骨架（若系统已存在则跳过 `scaffold system`）：
   ```bash
   npm run ps -- scaffold system <system>
   npm run ps -- scaffold module <system> <module>
   ```
2. 核对脚手架写入 `src/systems/scaffolded-registry.ts` 的静态模块导入和注册项；跨模块业务场景在 `src/systems/registry.ts` 单独注册。生成的 `page.ts` 已预置 `urlPatterns`、`TypedWorkbookCase`、`FieldProgress`、`fieldLocator` 与 `readValidationErrors`。
3. 编写 `src/systems/<system>/modules/<module>/schema.ts`、`page.ts` 和 `README.md`（写清自动保存规则、角色权限和页面事实）。

### 第 5 步：模板生成、验证与实测闭环
1. 生成并校验标准 `.xlsx` 模板：
   ```bash
   npm run ps -- template init --system <system> --module <module> --out data/<system>/<module>.local.xlsx
   npm run ps -- template check --system <system> --module <module> --data data/<system>/<module>.local.xlsx
   npm run ps -- validate --system <system> --module <module> --env <env> --data data/<system>/<module>.local.xlsx --case EXAMPLE_001
   ```
2. 预览与附着实测（不触发提交）：
   ```bash
   npm run ps -- fill --url <目标表单URL> --case EXAMPLE_001 --data data/<system>/<module>.local.xlsx --dry-run
   npm run ps -- fill --url <目标表单URL> --case EXAMPLE_001 --data data/<system>/<module>.local.xlsx --only-empty
   ```
3. 核对 `page.comparison` 前后对照、页面高亮与告警摘要；若实现 Level 2，补充验证 `ps capture`。
4. 更新 `tests/<system>-<module>.spec.ts`，然后执行：
   ```bash
   npm run check
   npm test
   ```
   （保持单 worker 与零重试；禁止向外部/生产环境发起未授权写请求。）

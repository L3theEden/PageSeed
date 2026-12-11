# 内部系统接入与 Agent 极速适配指南

本指南面向负责将真实内部 Web 系统接入 PageSeed 的开发者与 Coding Agent。接入遵循 [产品定义与系统化分级](product-definition.md) 中的 **Level 1 → Level 2 → Level 3** 渐进式成熟度模型。

> [!IMPORTANT]
> **靶场与真实系统隔离原则**：仓库内置的 `demo/` 与 `src/systems/demo/` 属于 **L1-Ref 参考靶场**。接入任何内部系统时，必须通过 `ps scaffold` 创建独立的 `src/systems/<system>/`，禁止向 `demo` 添加真实业务字段或环境。

---

## 1. 接入前置准备

先准备已授权测试环境的入口、macOS 执行机、测试角色与登录方式、目标页面 URL 及脱敏样例数据。核实编号与日期类型、枚举与联动规则、实际业务 ID 与只读回读条件，以及自动保存、通知、审批等提交副作用。

### 配置测试环境（L2 本地配置）

将 `config/environments.example.json` 复制为受 Git 忽略的 `config/environments.local.json`。默认将本机环境叠加到基线。`--config <文件>` 单独指定环境列表，全局 `_defaults.blockedOrigins` 仍会累加。显式配置未写 `defaultEnv` 时可沿用基线的环境名偏好。`baseUrl` 和 `timeZone` 为必需项。

| 配置 | 用途 |
| --- | --- |
| `baseUrl`、`timeZone`、`role` | 目标实例、业务时区、已授权角色引用（角色名称不控制服务端权限）。 |
| `allowedOrigins`、`blockedOrigins` | 附着授权来源按协议、主机和端口填写。`baseUrl` 来源自动加入允许列表；全局 `_defaults.blockedOrigins` 与环境拒绝项累加，**拒绝优先**。 |
| `loginUrl`、`loginCheckUrl`、`loginDetection` | 登录入口、验证会话的受保护页面，以及登录 URL 前缀或页面标识，用于 `ps login` 和失效提示。 |
| `manualLogin`、`storageState` | 是否每次运行人工登录。默认状态保存于 `.auth/<系统>/<环境>.json`（`0600` 权限），校验后下次自动复用。 |
| `timeoutMs`、`navigationTimeoutMs`、`slowMo` | 托管页面操作、打开页面和观察节奏。 |
| `channel`、`proxy`、`ignoreHTTPSErrors` | 托管会话可选本机 Chrome/Edge、环境代理、已授权测试证书例外。附着会话沿用浏览器自身网络设置。 |
| `cdpUrl` | 本机回环调试端点，附着时可省略显式的 `--cdp`。 |
| `_defaults.defaultSystem`、`_defaults.defaultEnv` | 设置常用的已注册系统和环境。多系统时需要明确目标，按网址附着仍以授权来源匹配为准。 |

`env init` 可生成待合并的配置片段，随后用 `doctor` 检查端口与环境。已有本机配置由使用者合并。

```bash
npm run ps -- env init --system pilot --env uat --base-url https://uat.example.invalid --port 9222
npm run ps -- doctor --system pilot --env uat
```

---

## 2. 按成熟度分级渐进接入（Level 1 → Level 3）

### 脚手架初始化

```bash
npm run ps -- scaffold system <系统名>
npm run ps -- scaffold module <系统名> <模块名>
```

脚手架会生成系统级 `AGENTS.md` / `README.md`、模块级 `schema.ts` / `page.ts` / `README.md`、初始工作簿 `data/<系统名>/<模块名>.xlsx` 与测试骨架 `tests/<系统名>-<模块名>.spec.ts`。模块在 `src/systems/scaffolded-registry.ts` 中通过静态导入显式注册。新模块统一从 [L0 公共入口](../src/core/index.ts) 导入契约和控件原语。先运行环境诊断：

```bash
npm run ps -- doctor --system <系统名> --env <环境>
```

### Level 1：极速附着填表级（优先交付可用能力）

目标是让业务/QA 在已登录浏览器打开表单后，立即可用 `pageseed fill --url <网址> --case <用例>` 原位填写并保留窗口核对：

1. **定义字段契约（`schema.ts`）**：声明主表 `fields`、默认明细 `items` 或具名明细 `details`，并配置字段类型和枚举 `options`。用 `defineWorkbookSchema` 的条件校验回调处理字段冲突和条件必填。`validate` 与 `fill` 允许未填完的草稿，`seed` 会合并报告静态和条件必填问题。明细问题可指定 `sheet` 和 `lineNo` 供 CLI 定位 Excel 行。
2. **补全就绪与填读逻辑（`page.ts`）**：
   - 填写 `urlPatterns` 用于按 `--url` 自动选路，支持 History 路径和 Hash 路径（例如 `/portal/#/form/*/edit`）。`*` 匹配一个非空路径段，末尾 `/**` 匹配后续路径段，`#/` 两侧分别匹配。查询参数不参与匹配；
   - `assertReady(page)` 只核验当前已打开页面是否就绪（不依赖 `open`）；
   - `fill(page, data, progress)` 复用 `src/core/index.ts` 导出的原语（如 `unique`、`textValue`、`chooseAsync`），跳过未提供字段，保留未指定明细行；
   - `readValues(page)` 读回页面实值，支持填前/填后对照与 `--only-empty` 覆盖保护。
3. **验证工作簿**：执行 `template init/check` 与 `validate`，并在附着浏览器中试填验证。

### Level 2：契约采值与安全级

在 Level 1 基础上完善工程细节与团队自服务能力：
1. **敏感字段脱敏**：在 `schema.ts` 为敏感输入标注 `sensitive: true`，确保日志、`run.json`、高亮浮层和 `capture` 自动脱敏或跳过。
2. **精确高亮与局部续填**：实现 `fieldLocator(page, field, lineNo, detail)`、声明 `fillEffects`（保护被父字段联动清空的子字段），并在 `fill` 中上报 `Progress` 的 `started` / `verified` 事件（具名明细附带 `detail`）。
3. **页面规范与反采**：实现 `readValidationErrors(page)` 扫描表单可见校验红字；格式化输入使用 `textValue(..., normalizeMoney)` 等归一化回调；使用 `ps capture` 验证手填表单反采为规范工作簿。

### Level 3：确定性造数与回归级

只有确认提交副作用、重复提交风险及真实只读回读路径后，才进入 Level 3：
1. **托管导航与造数（`open` + `seed`）**：`open` 负责托管打开页面；`seed` 仅实现明确授权的提交路径，提交前记录可反查原单的键（如 `correlation_ref`），提交后通过业务 ID 真实读回并准确返回 `created` / `rejected` / `unknown`。
2. **多模块编排与回归**。运行 `npm run ps -- scaffold scenario <系统名> <场景名>` 生成 `src/systems/<系统名>/scenarios/<场景名>.ts` 和 `tests/<系统名>-scenario-<场景名>.spec.ts`，并自动写入静态注册。用 `ps list --system <系统名>` 核对。将模板中的模块名和用例替换为该系统已注册的模块与实际工作簿用例。只在前一步返回 `created` 时将业务 ID 通过 `params` 传给下一步。按需使用不同 `env` 隔离角色。先运行 `ps seed --system <系统名> --scenario <场景名> --dry-run --json` 校验已知步骤。脚手架首步为 Fill，以 Seed 模式执行的步骤需由模块实现 `seed`。在授权环境设置生成测试所用的 `PAGESEED_<SYSTEM>_TEST_URL`，补齐独立上下文、业务读回和正负向断言后验证正式流程。

---

## 3. Agent 接入标准作业流（SOP）

当由 Coding Agent 负责把一个陌生系统接入 PageSeed 时，按以下固定顺序推进：

1. **读规范**：阅读根目录 [AGENTS.md](../AGENTS.md)、[产品定义与系统化分级](product-definition.md) 及本文档；参考 [demo 订单模块](../src/systems/demo/modules/order/page.ts)（单明细与基础 `seed`）以及 [demo 申报模块](../src/systems/demo/modules/filing-section-a/page.ts) / [多章节场景](../src/systems/demo/filing-flow.ts)（条件校验、`details` 多明细、`inFrame`、多角色 `Scenario`）核对最新接口形态。
2. **探环境**：检查 `config/environments.local.json` 与 `ps doctor` 状态；使用 `ps login` 或 `ps browser open` 让用户完成一次真实登录并停留在目标表单页。
3. **采事实**：用 `ps probe --url … --json` 核实路由建议、就绪元素、控件及校验区域。另行核实联动关系（`fillEffects`）、自动保存和有权限验证的读回方式。
4. **建骨架**：运行 `ps scaffold system/module`，检查生成的静态注册与示例定位器。
5. **先 Level 1 后 Level 2/3**：先写通 `schema.ts` + `urlPatterns` + `assertReady` + `fill` + `readValues`，运行 `ps template init/check` 与 `ps validate`；在真实页面跑通 `fill --dry-run` 与附着 `fill` 后，再按需补齐 `seed` 与测试。
6. **回归收尾**：运行受影响测试、`npm run check` 与 `npm test`（单 worker、零重试）。

---

## 4. 页面探针与复杂控件

```bash
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --scope form --json
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --save output/form-before.json
# 在浏览器手动触发联动后使用同一网址和范围
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --diff output/form-before.json --json
```

`probe` 按环境护栏附着到精确匹配的已打开标签页，模块注册前即可使用。它会扫描顶层文档和可见的同源 iframe，跨域 iframe 只标记跳过。`--no-frames` 仅扫描顶层。`--scope` 在顶层匹配容器，并扫描该容器内的同源 iframe。JSON 提供路由建议、标题、表单、控件、原生下拉选项和校验区域结构。Hash 路由的建议会保留 `#/` 结构并用通配符替换动态段，查询值和 OAuth 片段会脱敏。当前输入值、选中项和校验文案留在页面中。用 `--save` 保存结构基线，再用 `--diff` 检查新增、消失、必填或禁用状态和下拉选项的变化。

从 [L0 公共入口](../src/core/index.ts) 导入通用控件原语：
- **基础与选择**：`unique`、`textValue`、`normalizeMoney`、`chooseAsync`、`choosePortalOption`、`chooseCascade`、`switchValue`、`checkboxGroupValue`、`radioGroupValue`；
- **富输入与附件**：`fileValue`（支持隐藏 `input[type="file"]` 上传/清空与自定义校验）、`richTextValue`（`contenteditable` / 文本框归一化回读）、`calendarDateValue`（自定义日历面板薄原语）；
- **容器与明细行**：`inFrame`（同源 iframe）、`drawerControl`、`dialogControl`、`switchTab`、`waitForSettled`、`visibleAlerts`、`ensureDetailRow`、`ensureDetailRowByKey`、`removeDetailRow`。

模块仍需提供业务选项、就绪条件和联动规则。

用 `ps capture` 把一个实际手填过的获准样例保存为标准用例。Level 3 的写入副作用及读回接口仍由接入方在授权测试环境核实。[接入技能](../.agents/skills/pageseed-onboarding/SKILL.md)

---

## 5. 真实试点与交接

历史本地验证记录见 [本地里程碑验收](archive/local-milestones.md)。真实试点启动后，由一位非开发者同事按 [日常使用指南](daily-use.md) 在干净的 macOS 环境独立复现安装、登录、Excel 修改、填写/造数与回归验证，并记录首次接入耗时、变更修复范围与未验证边界。运行产物分享前须人工复核脱敏情况。

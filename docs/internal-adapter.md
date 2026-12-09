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

脚手架会生成系统级 `AGENTS.md` / `README.md`、模块级 `schema.ts` / `page.ts` / `README.md`、初始工作簿 `data/<系统名>/<模块名>.xlsx` 与测试骨架 `tests/<系统名>-<模块名>.spec.ts`。模块在 `src/systems/scaffolded-registry.ts` 中通过静态导入显式注册。先运行环境诊断：

```bash
npm run ps -- doctor --system <系统名> --env <环境>
```

### Level 1：极速附着填表级（优先交付可用能力）

目标是让业务/QA 在已登录浏览器打开表单后，立即可用 `pageseed fill --url <网址> --case <用例>` 原位填写并保留窗口核对：

1. **定义字段契约（`schema.ts`）**：声明主表 `fields`、明细 `items`、类型（`text` / `number` / `boolean` / `date` / `instant` / `enum` / `multi` / `file`）与枚举 `options`。
2. **补全就绪与填读逻辑（`page.ts`）**：
   - 填写 `urlPatterns`（精确路径、单段 `*` 或末尾 `/**`）用于按 `--url` 自动选路；
   - `assertReady(page)` 只核验当前已打开页面是否就绪（不依赖 `open`）；
   - `fill(page, data, progress)` 复用 `src/core/controls/form.ts` 原语（如 `unique`、`textValue`、`chooseAsync`），跳过未提供字段，保留未指定明细行；
   - `readValues(page)` 读回页面实值，支持填前/填后对照与 `--only-empty` 覆盖保护。
3. **验证工作簿**：执行 `template init/check` 与 `validate`，并在附着浏览器中试填验证。

### Level 2：契约采值与安全级

在 Level 1 基础上完善工程细节与团队自服务能力：
1. **敏感字段脱敏**：在 `schema.ts` 为敏感输入标注 `sensitive: true`，确保日志、`run.json`、高亮浮层和 `capture` 自动脱敏或跳过。
2. **精确高亮与局部续填**：实现 `fieldLocator(page, field, lineNo)`、声明 `fillEffects`（保护被父字段联动清空的子字段），并在 `fill` 中上报 `Progress` 的 `started` / `verified` 事件。
3. **页面规范与反采**：实现 `readValidationErrors(page)` 扫描表单可见校验红字；格式化输入使用 `textValue(..., normalizeMoney)` 等归一化回调；使用 `ps capture` 验证手填表单反采为规范工作簿。

### Level 3：确定性造数与回归级

只有确认提交副作用、重复提交风险及真实只读回读路径后，才进入 Level 3：
1. **托管导航与造数（`open` + `seed`）**：`open` 负责托管打开页面；`seed` 仅实现明确授权的提交路径，提交前记录可反查原单的键（如 `correlation_ref`），提交后通过业务 ID 真实读回并准确返回 `created` / `rejected` / `unknown`。
2. **多模块编排与回归**：跨页面传递业务 ID 时在 `src/systems/registry.ts` 注册 `Scenario`；补充 `tests/<系统名>-<模块名>.spec.ts` 验证独立上下文与正负向断言。

---

## 3. Agent 接入标准作业流（SOP）

当由 Coding Agent 负责把一个陌生系统接入 PageSeed 时，按以下固定顺序推进：

1. **读规范**：阅读根目录 [AGENTS.md](../AGENTS.md)、[产品定义与系统化分级](product-definition.md) 及本文档；参考 [demo 订单模块](../src/systems/demo/modules/order/page.ts) 核对最新接口形态。
2. **探环境**：检查 `config/environments.local.json` 与 `ps doctor` 状态；使用 `ps login` 或 `ps browser open` 让用户完成一次真实登录并停留在目标表单页。
3. **采事实**：用 `ps probe --url … --json` 核实路由建议、就绪元素、控件及校验区域。另行核实联动关系（`fillEffects`）、自动保存和有权限验证的读回方式。
4. **建骨架**：运行 `ps scaffold system/module`，检查生成的静态注册与示例定位器。
5. **先 Level 1 后 Level 2/3**：先写通 `schema.ts` + `urlPatterns` + `assertReady` + `fill` + `readValues`，运行 `ps template init/check` 与 `ps validate`；在真实页面跑通 `fill --dry-run` 与附着 `fill` 后，再按需补齐 `seed` 与测试。
6. **回归收尾**：运行受影响测试、`npm run check` 与 `npm test`（单 worker、零重试）。

---

## 4. 页面探针与复杂控件

```bash
npm run ps -- probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --scope form --json
```

`probe` 按环境护栏附着到精确匹配的已打开标签页，模块注册前即可使用。`--scope` 将探测限定在顶层文档的指定容器。JSON 提供路由建议、页面标题、表单、控件、原生下拉选项和校验区域结构。当前输入值、选中项和校验文案留在页面中。建议把路由和定位器与真实页面核对后写入模块。

从 [表单控件助手](../src/core/controls/form.ts) 导入 `choosePortalOption`、`chooseCascade`、`switchValue`、`checkboxGroupValue`、`inFrame` 和 `drawerControl`。这些函数支持异步 Portal、级联面板、开关、复选组、同源 iframe 与具名抽屉。模块仍需提供业务选项、就绪条件和联动规则。

用 `ps capture` 把一个实际手填过的获准样例保存为标准用例。Level 3 的写入副作用及读回接口仍由接入方在授权测试环境核实。[接入技能](../.agents/skills/pageseed-onboarding/SKILL.md)

---

## 5. 真实试点与交接

历史本地验证记录见 [本地里程碑验收](archive/local-milestones.md)。真实试点启动后，由一位非开发者同事按 [日常使用指南](daily-use.md) 在干净的 macOS 环境独立复现安装、登录、Excel 修改、填写/造数与回归验证，并记录首次接入耗时、变更修复范围与未验证边界。运行产物分享前须人工复核脱敏情况。

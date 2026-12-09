# PageSeed 产品缺口分析、开发大纲与迭代计划（v0.1 → v1.0）

版本：1.0  
制定日期：2026-12-09  
基线版本：PageSeed v0.1（本地 Demo 验收已完成，见 [acceptance.md](acceptance.md)）  
目标定位：在 **macOS + Node 24+** 环境下，将 PageSeed 从“可运行 PoC”迭代为“日常顺手、可接入真实内部系统、维护成本可控”的 **v1.0 核心可用版本**。

---

## 0. 已确认的约束与边界

在制定本计划前，已确认以下核心约束：

1. **运行环境基线**：锁定 **macOS + Node 24+**（继续沿用 Node 原生执行 TypeScript，不引入额外编译构建链；Windows 与 Node 20/22 LTS 兼容列为 v1.0 后的按需扩展）。
2. **交互形态克制**：当前阶段**维持纯 CLI 命令行交互**，不引入终端 TUI 菜单，也不建设本地桌面壳或 Web 管理后台，将全部精力优先投入**核心能力、数据契约、会话可靠性与可维护性**的打磨。
3. **已有浏览器复用为核心诉求**：支持复用用户自己已经登录的浏览器或隐私（无痕）浏览器，用户先在浏览器中打开/创建好目标表单页，只需向 PageSeed 提供网址（及模块/用例等信息），即可直接往该页面填入配置好的数据，且执行完成后不关闭用户的浏览器与标签页。
4. **架构红线不变**：继续坚持 `AGENTS.md` 与调研文档确立的原则——Excel 为单一业务数据源、薄核心 + 显式注册模块、单 worker 与零重试、提交结果未知先查询、日常填写不依赖实时调用大模型。

---

## 一、产品全维度缺口分析（基于 v0.1 代码现状）

v0.1 已验证“Excel 契约 → 页面模块 → Fill 人工接手 / Seed 读回对账 / E2E 回归”最小闭环的可行性，但对照真实团队日常使用与内部系统接入场景，在以下六个维度存在明显缺口。

### 1. 日常使用摩擦与可发现性
- **命令冗长且缺少默认合并**（`src/cli.ts:6-31`、`src/core/environment.ts`）：每次调用都需手工拼接完整参数；未传 `--config` 时不会自动加载或合并 `config/environments.local.json`；模块未绑定默认工作簿路径，重复输入成本高。
- **缺少基础查询与自检命令**：没有 `list`（查看已注册系统/环境/模块）、`cases`（预览工作簿内的 `case_id` 与字段摘要）与 `doctor`（一键排查 Node 版本、浏览器、配置与认证文件状态）。
- **错误反馈偏开发者视角**（`src/core/workbook.ts:50-114`）：
  - 核心报错为英文技术描述，CLI 外层为中文，语言不统一；
  - 校验遇首个错误即抛出中止（fail-fast），表格多处出错时需要反复修改重跑，缺少**全表问题汇总报告**；
  - 缺少执行前预览（`--dry-run`）与填写后对照摘要（填写了哪些字段、跳过了哪些、联动改动了哪些）。
- **无法临时覆写字段**：遇到仅需替换单个字段（如临时指定 `profile_id`）的场景，必须打开 Excel 修改保存后再运行，缺少 `--set key=value` 覆盖能力。

### 2. 登录、会话与浏览器生命周期
- **缺少开箱即用的登录命令**：当前 `docs/internal-adapter.md:9` 要求用户手工执行 Playwright codegen 的 `--save-storage` 保存 `.auth/*.json`，上手门槛过高。缺少内置 `ps login` 流程。
- **会话过期无感知**：当 `storageState` 失效被重定向至 SSO/登录页时，执行只会卡在 `module.open()` 等待页面标题直至超时，报错晦涩，缺少登录态探测与明确指引。
- **单次冷启动，无法连续填写**（`src/core/run.ts:83-136`）：每次 `fill` 都新建浏览器实例，结束后直接关闭。在需要 SSO/MFA 登录的真实系统中，连续填写多条单据会反复触发登录，效率低下。
- **不支持附着已有浏览器（含隐私窗口）直接填当前表单**：`src/core/run.ts:83-98` 强制新起无痕上下文 + `page.goto()`，退出时还会无条件 `browser.close()`。用户无法在自己已登录的普通浏览器或隐私浏览器里先新建好表单，再通过提供网址让 PageSeed 直接接管该标签页进行填写。
- **缺少可附着浏览器的合规拉起引导（macOS Chrome 136+ 限制）**：现代 Chrome 已禁止在默认用户数据目录上直接开启 `--remote-debugging-port`，普通从 Dock 双击打开的浏览器也无法事后动态附着（Safari 亦不支持 CDP）。若工具不提供一键拉起可复用本机 Chrome（支持普通与隐私窗口）的命令，普通用户很难自行配置调试端口与隔离目录。
- **运行参数硬编码**（`src/core/run.ts:85-86`、`src/core/environment.ts`）：超时时间（8s / 15s）写死；缺少慢网环境超时、企业 HTTP 代理（`proxy`）、内网自签名证书（`ignoreHTTPSErrors`）、系统已安装浏览器通道（`channel: 'chrome' | 'msedge'`）、`slowMo` 观察模式以及多角色配置支持。

### 3. Excel 数据契约与模板生命周期
- **缺少模板自动生成与版本核对工具**：目前新增或升级工作簿全靠手工复制并设置文本格式 `@`。缺少根据 `schema.ts` 自动生成规范 `.xlsx`（含 `meta`、预设格式、枚举下拉验证、冻结首行及中文 `help` 页）的能力，也缺少模板版本升级时的差异提示。
- **业务字段模型覆盖不足**（`src/core/workbook.ts:5`、`242`）：
  - **`items` 一对多明细表未实现**（现行代码遇到 `items` 直接报错），无法覆盖报销明细、采购行项目、多包裹配送等高频企业表单；
  - **缺少 `enum` 类型与别名映射**：枚举校验分散在各模块（如 `delivery/page.ts`），无法在 `validate` 阶段提前拦截，也不支持中文别名映射或自动生成 Excel 下拉选项；
  - **缺少受控动态占位符**：未实现 `{{run.id}}` 与相对日期（如 `{{today}}`、`{{today+3d}}`），同一用例反复造数极易触发唯一性约束冲突；
  - **缺少多选与附件路径字段类型**（`multi` / `file`）。
- **现实 Excel 拷贝副作用易“误伤”**（`src/core/workbook.ts:56-59`）：业务人员从邮件或网页复制文本、输入邮箱或网址时，Excel 常自动生成 `RichText` 或 `Hyperlink`。当前直接拒绝，缺少合理处理策略与清晰修复指引。
- **缺少行级开关**：表中某行草稿未填完时会阻断整本工作簿校验，缺少可选 `enabled` 列控制启用状态。

### 4. 页面模块能力与造数编排
- **模块接口过薄**（`src/core/module.ts`）：
  - 缺少 `readValues(page)`（无法做填前/填后实值对照）；
  - `open(page, env)` 无法接收路由或实体参数（如编辑页 `/order/:id/edit`）；
  - 缺少显式页面就绪/登录态判定接口。
- **造数与对账体验不完整**：
  - `delivery` 模块未实现 `seed` 接口；
  - 不支持批量 `seed` 多条用例，也缺少面向 CLI 的轻量化多模块链式造数入口（如先建 `profile` 再将返回 ID 传给 `delivery`）；
  - 退出码 `2`（提交结果待确认）后，缺少 `ps runs` / `ps inspect` 命令快速检索历史业务 ID 与待确认查询线索。
- **复杂前端控件辅助能力空白**：企业系统常见的异步远程搜索下拉、级联清空、日期范围选择、弹窗/抽屉、iframe、动态明细表格缺乏可复用的薄 helper 与统一的多匹配歧义报错封装。

### 5. 开发者与 Agent 接入效率
- **新增模块样板重复**：接入新页面需手工创建 `schema.ts`、`page.ts`、`README.md`、`data/*.xlsx`、`tests/*.spec.ts` 并编辑 `src/systems/registry.ts`，缺少统一脚手架命令。
- **Schema 与 TypeScript 类型脱节**：`profile/page.ts` 与 `delivery/page.ts` 中需手写大量运行时类型收窄代码，可通过泛型推导直接从 `WorkbookSchema` 获得强类型输入。
- **运行记录管理粗糙**（`src/core/run.ts:43-56`）：只读的 `validate` 也会在 `output/runs/` 下创建目录，长期累积大量垃圾目录；`run.json` 缺少代码版本溯源；缺少历史产物清理命令。

### 6. 安全合规与工程质量底线
- **敏感字段明文落盘**：身份证号、手机号、银行卡号等字段会直接明文写入控制台日志、`output/runs/*/run.json` 与诊断产物，缺少字段级脱敏机制与安全打包导出能力。
- **依赖告警待处置**：`docs/acceptance.md:23` 记录 `exceljs@4.4.0` 存在 5 项中危传递依赖告警（`archiver -> glob`），需评估隔离或无告警替代方案。
- **核心控制流测试缺口**：现有测试集中在 `workbook` 与两个 demo 模块，`cli.ts`、`environment.ts`、`run.ts`（登录流程、中断退出、退出码 `0/1/2`）缺少自动化测试覆盖。

---

### 缺口优先级矩阵

| 优先级 | 阶段定位 | 核心解决的问题 |
| --- | --- | --- |
| **P0** | 打通真实日常可用性 | **已有浏览器/隐私窗口附着直填（按 URL 匹配已有表单、不关原窗口）**、自动合并 `*.local.json`、环境参数扩展、`ps login` 与过期探测、同窗连续填写、`ps doctor`/`list`/`cases`、`--set`/`--dry-run` |
| **P1** | 覆盖真实企业表单与模板闭环 | 全表中文错误汇总、`ps template init/check`、`enum` 别名与下拉、`items` 一对多明细表、受控占位符、批量与链式造数、`ps runs`/`inspect` |
| **P2** | 提效维护与安全加固 | 强类型 Schema 推导、`PageModule` 读值对照、薄控件 helper、`sensitive` 敏感脱敏与诊断打包、`ps scaffold` 脚手架、依赖审计与核心单测 |

---

## 二、产品开发大纲（v0.1 → v1.0）

### 1. v1.0 达成画像
- **业务/测试同事**：有两种零摩擦日常用法：
  - **附着直填模式（高频推荐）**：在自己已登录的本机 Chrome/Edge（普通窗口或隐私窗口）中打开或创建好表单，直接给 PageSeed 提供目标网址、模块与用例，工具精准匹配该标签页填入 Excel 数据，结束后仅断开连接，保留原窗口与表单供人工继续核对和提交。
  - **托管会话模式**：运行 `ps doctor` 确认本机就绪 → `ps login` 完成一次 SSO/MFA 保存会话 → 一条命令拉起专用窗口填写，出错时一次看到完整中文定位清单，填完可在同一窗口连续切换下一条。
- **造数与回归人员**：支持含明细行、枚举别名和防重占位符的复杂业务单据，支持批量与链式造数，通过 `ps runs` / `ps inspect` 随时核查创建的业务 ID 与待确认单据。
- **开发者与 Agent**：通过 `ps scaffold` 生成标准化模块骨架，基于强类型 schema 与可复用控件原语快速适配新页面，分享排障证据前自动完成敏感字段脱敏。

### 2. 四大演进支柱与非目标边界

| 支柱 | v1.0 重点建设 | 明确暂缓 / 非目标（严格克制） |
| --- | --- | --- |
| **配置与会话** | **CDP 附着已有/隐私浏览器按 URL 直填**、`ps browser open` 辅助启动、自动合并本地配置、企业网络/代理/本机浏览器通道、`ps login`、过期探测、同窗连续填写、`doctor`/`list`/`cases` | 不建终端 TUI 菜单、不做桌面/Web 启动器、不支持 Safari 附着、不做账号池或远程浏览器调度集群 |
| **数据契约 v2** | 强类型 Schema、全表中文错误汇总、`enum`、`items` 明细表、受控占位符、`template init/check` | 不支持公式求值、宏执行、Excel 流程脚本或 Excel/JSON 双向同步 |
| **模块与造数** | `readValues` 与填前后对照、带参 `open`、薄控件原语、批量 `seed`、链式 `Scenario`、运行台账与清理 | 不开启默认多 worker 并发写数、不开启自动重试提交、不做通用全库数据清理器 |
| **安全与工程** | 字段级 `sensitive` 脱敏、诊断包导出、模块脚手架、核心控制流测试补齐、真实系统试点 | 不做黑盒 AI 自动点击任意页面、不做自愈跳过断言、v1.0 暂不承诺 Windows / Node <24 |

---

## 三、分阶段开发计划（M1 ~ M5）

全周期划分为 **5 个递进里程碑**。每个里程碑均可独立验证并交付稳定版本，要求阶段收口时 `npm run check` 与 `npm test` 全部通过（保持单 worker、零重试），且文档与样例同步更新。

---

### Milestone 1：已有浏览器复用（附着直填）、核心配置与登录闭环
**目标**：打通“在自己已登录的普通/隐私浏览器里先打开或建好表单 → 提供网址直接填表”的核心顺手路径，同时补齐托管会话登录与高频命令行体验。

- **交付任务**
  1. **已有浏览器 / 隐私浏览器附着直填（Attach Mode，核心能力）**（新增 `src/core/attach.ts`、更新 `src/core/run.ts`、`src/core/module.ts`）
     - **一键拉起可复用本机浏览器**：新增 `ps browser open [--incognito] [--channel chrome|msedge] [--port 9222]`，使用独立持久化目录（规避 Chrome 136+ 默认目录禁止开启远程调试端口的限制）拉起本机 Chrome/Edge，支持同时在其内打开普通窗口与隐私（无痕）窗口。
     - **CDP 附着与跨上下文匹配**：`ps fill` 新增 `--cdp <url>`（支持环境配置默认 CDP 端点，如 `http://127.0.0.1:9222`）与 `--url <目标网址或前缀>`（以及可选 `--title <标题片段>`、`--incognito` 筛选）。通过 `chromium.connectOverCDP` 扫描该浏览器实例下全部 `BrowserContext`（同时覆盖普通窗口与无痕/隐私窗口）的全部标签页：
       - **命中唯一标签页**：将该标签页切到前台，执行 `module.assertReady(page)` 确认表单就绪，**跳过 `module.open()` 的 `page.goto()`，直接在用户已打开/已创建的表单上执行 `fill`**；
       - **命中 0 个标签页**：明确报错列出当前已打开的相关页；仅在用户显式指定 `--open-if-missing` 且提供了完整目标 URL 时，在已登录上下文中新建标签页打开该网址再填写；
       - **命中多个标签页**：严格拒绝猜测第一个候选，输出全部匹配页清单（普通/隐私标识、标题、URL）提示用户补充精确 URL 或条件。
     - **非破坏生命周期与隐私保护**：
       - 附着模式下无论成功、失败还是 Ctrl+C 中断，**只断开 CDP 连接，绝不关闭用户的浏览器窗口或标签页**；
       - 附着模式下**默认关闭上下文级全局 `tracing`**（防止把同一浏览器中其他个人标签页的 Cookie/DOM 录进 `trace.zip`），仅对目标标签页保留可控失败截图，必要时通过显式 `--trace` 开启并给出隐私提示。
  2. **模块导航与就绪校验解耦**（`src/core/module.ts`、现有 `profile`/`delivery` 模块）
     - 将 `open(page, env)` 中的“页面就绪断言”抽离为独立的 `assertReady(page)` 接口，使任意页面模块天然同时支持“新建导航填写”和“附着已有表单直填”。
  3. **环境配置增强与自动合并**（`src/core/environment.ts`、`config/`）
     - 未显式传 `--config` 时自动检测并合并 `config/environments.local.json`。
     - 扩展环境配置项：`timeoutMs`、`navigationTimeoutMs`、`channel`（如 `chrome`/`msedge`）、`cdpUrl`、`proxy`、`ignoreHTTPSErrors`、`slowMo`、`role` 与 `loginDetection`（会话失效 URL/标识规则）。
     - 支持模块声明默认数据文件路径，CLI 可省略 `--data`。
  4. **CLI 发现、诊断与预览命令**（`src/cli.ts`、新增 `src/core/doctor.ts`）
     - 新增 `ps list`（列出系统、环境、模块及默认模板路径）与 `ps cases --module <m> [--data <xlsx>]`（列出可用 `case_id` 与关键摘要）。
     - 新增 `ps doctor`（检查 Node >=24、Playwright/系统浏览器、CDP 调试端口连通性、配置文件合法性、目标环境连通性与 `.auth/` 状态）。
     - 新增 `--set field=value` 临时参数覆写（解析并写入运行快照）与 `--dry-run` 填写计划预览。
  5. **托管会话登录与同窗连续填写**（新增 `src/core/session.ts`、更新 `src/core/run.ts`）
     - 新增 `ps login --system <sys> --env <env>`：面向非附着场景，启动 headed 浏览器进入登录入口，人工完成 SSO/MFA 后自动保存 `storageState`（`0600` 权限）并即时校验。
     - 增加登录态失效探测：打开业务页命中登录重定向时，立即明确提示会话过期及刷新命令，避免无意义等待控件超时。
     - **同窗连续填写**：托管模式 `fill` 完成后支持在同一已登录窗口中直接切换下一条 `case_id`（通过简洁命令行输入下一条 `case_id` 或 Enter 退出），避免每填一条重启浏览器。
- **验收标准**
  - 在 macOS 上用 `ps browser open` 拉起 Chrome（分别验证**普通窗口**与**隐私窗口**），人工打开表单页后，执行 `ps fill --cdp ... --url ... --module ... --case ...` 成功原位填表，且结束后原窗口和标签页保持打开、原手填字段未被破坏；
  - 多标签页命中同一 URL 时明确报歧义并列出候选，绝不误填；
  - Demo 增加可选模拟登录模式，验证 `ps login` 保存会话、过期拦截提示及同窗连续填写；
  - `ps doctor`、`ps list`、`ps cases`、`--set`、`--dry-run` 均有可复现输出；
  - 新增 `tests/cli-session.spec.ts` 覆盖 CDP 附着（含隐私上下文）、多标签页歧义拦截、不关闭原页、配置合并与退出码。

---

### Milestone 2：Excel 数据契约 v2 与模板全生命周期
**目标**：提升业务人员维护 Excel 的容错与舒适度，打通复杂企业表单的数据建模能力。

- **交付任务**
  1. **强类型 Schema 与全表中文错误汇总**（`src/core/workbook.ts`）
     - 引入 TypeScript 泛型推导（`TypedWorkbookCase<S>`），移除页面模块中的手写类型收窄样板代码。
     - 升级字段定义对象形态（向下兼容现有简写）：支持 `kind`、`label`、`description`、`requiredForSeed`、`clearable`、`sensitive`、`enum` 选项与中文 `aliases`。
     - 将校验从“遇错即停”改为**全表错误收集**：一次性列出所有 Sheet、行、字段、单元格坐标的中文错误与修复建议。
  2. **复杂数据能力与现实容错**（`src/core/workbook.ts`）
     - 实现 `enum` 字段校验与别名归一化（`validate` 阶段提前拦截非法枚举）。
     - 实现 `items` 一对多明细表解析：按 `case_id` 关联主表，校验 `line_no` 唯一性与排序，拒绝孤立明细行。
     - 实现受控占位符：`{{run.id}}`、`{{today}}`、`{{today+Nd}}` / `{{today-Nd}}`（按环境时区计算纯日期），将实际解析值完整记录到运行快照。
     - 增加 `file`（路径存在性校验）与 `multi`（多选分隔约定）字段类型；支持可选 `enabled` 列控制行是否参与校验/批量执行；明确优化 `RichText` / `Hyperlink` 的报错引导或受控纯文本策略（同时严守公式、错误值、数字型前导零零容忍）。
  3. **模板自动生成与升级检查**（新增 `src/core/template.ts`）
     - 新增 `ps template init --module <m> --out <path>`：按 `schema.ts` 自动生成带规范 `meta`、预设 `@` 文本列格式、日期格式、枚举下拉数据验证、冻结首行及自动生成中文 `help` Sheet 的 `.xlsx`。
     - 新增 `ps template check --module <m> --data <path>`：对比现有工作簿与最新 schema 的版本及列差异，输出非破坏性升级指引。
- **验收标准**
  - 使用 `ps template init` 重新生成现有模块及新增明细模块的工作簿并全部通过 `validate` / `fill`；
  - `tests/workbook.spec.ts` 覆盖全表多错误汇总、`enum` 别名、`items` 关联与异常、受控占位符、`enabled` 行及兼容性测试。

---

### Milestone 3：模块接口增强、造数台账与控件辅助库
**目标**：完善复杂业务交互沉淀与可追踪的造数体验，支撑多模块组合场景。

- **交付任务**
  1. **页面模块契约升级**（`src/core/module.ts`、`src/core/run.ts`）
     - 在 M1 已拆分 `assertReady(page)` 的基础上，增加可选 `readValues(page)` 与带参 `open(page, env, params?)`（适配编辑页/关联详情页），进一步打通“已创建表单原位核对与填写”。
     - Fill 完成后在终端与 `run.json` 输出清晰的字段对照摘要（字段 | 输入动作 | 填后实值 | 联动变化）。
  2. **批量造数、短链路 Scenario 与运行台账**（`src/core/run.ts`、新增 `src/core/ledger.ts`、`src/systems/registry.ts`）
     - 补齐 `delivery` 模块的 `seed` 实现；支持 `--case A,B,C` 或 `--all` 顺序批量 `seed`（单 worker、零重试、单条结果独立记录）。
     - 支持轻量化 TypeScript `Scenario` 显式注册，CLI 提供 `ps seed --scenario <name>` 运行跨模块造数链路（如“创建档案 → 传 ID 创建配送”）。
     - 新增 `ps runs`（列表查看历史运行状态、创建 ID、待确认项）、`ps inspect <runId>`（查看详情与关联查询线索）、`ps clean`（清理过期运行目录）；`validate` 默认不再创建 `output/runs/` 目录（仅在 `--record` 时落盘）。
  3. **企业高频控件薄辅助库与增强 Demo**（新增 `src/core/controls/`、`demo/`）
     - 基于真实重复需求提取轻量 helper：严格唯一性定位（多匹配输出歧义清单）、异步选项等待、级联清空追踪（从 `delivery/page.ts` 抽取复用）、弹窗/抽屉作用域定位、明细表增删行操作。
     - 在 `demo/` 新增一个带 `items` 明细行的最小表单页面（如 `order` 申请单）及对应模块，完整验证明细表、枚举别名、占位符与控件 helper。
- **验收标准**
  - `profile`、`delivery`、`order` 三个模块均通过 Fill / Seed / E2E 回归；
  - `ps seed --scenario` 与批量 `seed` 端到端通过；`ps runs` / `ps inspect` 能清晰追踪成功与待确认记录。

---

### Milestone 4：安全脱敏、接入脚手架与工程加固
**目标**：确保运行产物可安全外发排障，降低人工与 Agent 接入新系统/新模块的边际成本。

- **交付任务**
  1. **敏感数据脱敏与诊断打包**（新增 `src/core/redact.ts`、`src/core/run.ts`）
     - 对 schema 中声明 `sensitive: true` 的字段，在终端日志与 `run.json` 快照中自动掩码，仅在浏览器填写控件时使用原值。
     - 新增 `ps export-bundle <runId>`：生成脱敏后的诊断包（含脱敏 `run.json`、截图及人工核查 trace 提示清单），并记录当前代码版本/模板版本。
  2. **脚手架与 Agent 协作规范同步**（新增 `src/core/scaffold.ts`、`AGENTS.md`、`docs/internal-adapter.md`）
     - 新增 `ps scaffold system <name>` 与 `ps scaffold module <system> <module>`，一键生成目录、规范 `AGENTS.md` / `README.md`、`schema.ts`、`page.ts`、测试骨架与初始 `.xlsx` 模板。
     - 同步更新根 `AGENTS.md` 与 `docs/internal-adapter.md`，将 `doctor` / `login` / `template` / `scaffold` 纳入标准接入流程。
  3. **依赖安全与核心测试补齐**
     - 复核并处置 `exceljs@4.4.0` 的 5 项中危传递依赖告警（评估隔离策略或受控替换方案，确保 `npm audit --omit=dev` 清晰可控）。
     - 补全 `environment.ts`、`cli.ts`、`run.ts`、`template.ts`、`redact.ts` 的自动化测试。
- **验收标准**
  - 使用 `ps scaffold` 新建临时模块可在 5 分钟内走通 `template init → validate → fill`；
  - 敏感字段在所有文本日志与 `run.json` 中无明文残留；
  - 全量 `npm run check`、`npm test` 通过，安全审计状态形成明确记录。

---

### Milestone 5：真实内部系统试点上线与团队交接（macOS + Node 24+）
**目标**：完成从本地 Demo 到真实内部业务系统的真实验收与团队推广准备。

- **交付任务**
  1. **真实内部系统双页面试点**
     - 依据 [docs/internal-adapter.md](internal-adapter.md) 接入 1 个简单业务页面 + 1 个真实复杂页面（验证真实 SSO/MFA、内网代理/证书、自动保存提示、业务 ID 读回与负向业务错误断言）。
     - 按调研文档第 14 节收集实测基线数据（首次接入耗时、单条填写有效人工耗时对比、变更修复涉及文件数与耗时），修复试点暴露出的真实控件与网络边角问题。
  2. **面向角色拆分文档与验收交接**
     - 拆分《日常使用指南》（面向业务/QA：安装 → `doctor` → `login` → 改 Excel → `fill`/`seed`）与《开发与接入指南》（面向开发与 Agent）。
     - 更新 `docs/acceptance.md`，诚实区分 Demo 验收、真实内部系统验收结果与剩余未验证边界。
- **验收标准**
  - 至少一名非作者同事在干净的 macOS + Node 24+ 环境按《日常使用指南》独立复现安装、登录、填写与造数；
  - 真实内部系统的正向与负向 E2E 用例、变更局部维护实验全部留存证据。

---

## 四、暂缓与后续演进（Post-v1.0）

以下能力在 v1.0 稳定运行并收集到明确团队诉求后再按需评估，避免过早引入复杂度：

1. **交互层升级**：终端交互式选择菜单（TUI），或在完全不愿接触命令行的用户群出现后评估极薄的本地启动器（仅做参数选择与调用同一 CLI 核心，不建管理后台）。
2. **跨平台扩展**：Windows（PowerShell、路径与中文编码、桌面 Excel 文件锁临时副本读取）与 Node LTS 版本兼容实测。
3. **免调试端口的扩展附着（Chrome Extension Bridge）**：若用户希望直接附着“未开启调试端口、从 Dock 常规打开的默认日常 Chrome”而不使用 `ps browser open`，后续可评估基于浏览器扩展的附着方案（需评估企业安装扩展策略，且隐私窗口需用户手动勾选“在无痕模式下启用”）。
4. **受控并发与 CI 集成**：仅在账号隔离、数据幂等与清理策略明确后，针对特定只读或完全隔离的 E2E 套件评估多 worker 与 CI 接入。

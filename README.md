# PageSeed（页籽）

*To carry an intention faithfully is to carry its limits with it.*

![一粒种子在纸面方格中萌芽，周围保留着淡淡的铅笔痕迹。](docs/assets/pageseed-readme.webp)

> 面向企业内部 Web 系统的**纯 CLI 确定性填表、反向采值、造数与轻量 E2E 回归工具**。  
> 以 **Microsoft Excel（`.xlsx`）** 为单一业务数据源，以 **TypeScript + Playwright** 封装确定性页面模块，日常执行**不依赖实时大模型**。

运行基线为 macOS 与 Node 24+。v1.3.0 在 macOS arm64、Node 26 和本地 Chromium 靶场回归。查看[模块能力矩阵](docs/archive/v1.3.0/module-matrix.md)和[验收记录与升级说明](docs/archive/v1.3.0/acceptance.md)。

## v1.3.0 使用要点

- 同路径子表可由模块通过 `urlQuery` 区分。附着后会复核目标，含私有参数的网址请在确认原表单后用 `--url-clip`。
- `capture` 只读已打开的表单，返回敏感遗漏数量及位置。若页面需要编辑锁，应停止采值。
- `--only-empty` 根据实际读回和模块声明保护已有输入，包括复合行标识、多级联动与明细附件。只剩明细时按表和业务行号核对。
- 需要恢复与独立验收的模块可接入 `prepareSeed` 和本机检查点。已创建但 `verified: false` 仍保留业务编号，退出 1 并停止交接。默认样板仅填写，内置模块保留原有创建读回契约。

## 产品定位与系统化分级

PageSeed 保持**纯 CLI** 控制面，不自建 TUI 或 Web 管理后台：表格编辑交给 Microsoft Excel，浏览器复用本机 Chrome/Edge（CDP 附着或托管登录），填写反馈通过页内临时高亮与淡出浮层呈现。完整设计见 [产品定义与系统化分级](docs/product-definition.md)。

| 层级 | 目录 | 定位与职责 |
| --- | --- | --- |
| **L0 · 引擎内核** | `src/cli.ts`、`src/cli/`、`src/core/` | 系统无关的 CLI、Excel 契约与模板、CDP 附着、域名护栏、脱敏台账、脚手架与控件原语 |
| **L1 · 系统适配** | `src/systems/<system>/`、`config/` | 各业务系统的强类型页面模块与环境配置；其中 `demo/` 与 `src/systems/demo/` 为 **L1-Ref 内置参考靶场**，仅用于演示与引擎回归 |
| **L2 · 数据与运行态** | `data/`、`.auth/`、`output/` | 业务 Excel 工作簿、本机 `*.local.*` 覆写、认证状态与运行台账（敏感数据仅存本机） |
| **L3 · 文档与测试** | `docs/`、`tests/` | 核心产品/使用/接入文档与 Playwright 回归套件（历史过程文档归档于 `docs/archive/`） |

接入新系统遵循 **Level 1（附着填表）→ Level 2（模板采值与脱敏）→ Level 3（造数读回与回归）** 渐进成熟度模型，详见 [内部系统接入与 Agent 极速适配指南](docs/internal-adapter.md)。

---

## 安装与日常核心工作流

```bash
npm ci
npx playwright install chromium
npm link   # 可选：全局安装 pageseed 命令（后文也可用 npm run ps --）
```

### 1. 复用已登录浏览器（附着原位填写，高频推荐）

先启动支持调试的隔离 Chrome（或普通/无痕窗口）并登录内部系统，打开目标表单后贴入网址即可原位补填。PageSeed 会依据 `urlPatterns` 和可选的 `urlQuery` 自动识别系统、环境与模块，执行 `allowedOrigins` / `blockedOrigins` 域防呆检查，完成后保留原窗口交由人工核对提交。

```bash
pageseed browser open --port 9222                 # 加 --incognito 启动无痕窗口
pageseed fill --url <目标表单网址> --case <case_id> --only-empty
pageseed fill --url-clip --case <case_id>         # 直接从 macOS 剪贴板读取表单网址
pageseed last --case <另一case_id>                # 复用上次非敏感路由快捷重填
```

- 通过 Dock 正常打开的默认 Chrome 用户目录受 Chrome 调试限制，请使用 `browser open` 或专用调试实例。[Chrome 调试说明](https://developer.chrome.com/blog/remote-debugging-port)
- 附着填写支持 `--only` / `--skip` 局部重填。失败后汇总已验证、出错与未填字段。仅有剩余可写主字段时才建议 `--only` 续填。

### 2. Excel 工作簿维护与页面反向采值

业务数据统一在 Microsoft Excel 中按 PageSeed `.xlsx` 模板维护（支持前导零文本、枚举别名与下拉校验、`items` 动态明细、`{{run.id}}`/`{{today±Nd}}` 占位符、`enabled=FALSE` 草稿行、`case_name` 中文说明与不可见空白检测）：

```bash
pageseed template init --module <模块> --out output/template.xlsx
pageseed template check --module <模块> --data output/template.xlsx
pageseed template upgrade --module <模块> --from data/old.local.xlsx --out output/upgraded.xlsx
pageseed validate --module <模块> --case <case_id>
pageseed capture --url <已手填表单网址> --case <新case_id> --out output/captured.xlsx
```

### 3. 确定性造数与台账排查

通过 `list --json` 确认模块的 `seed` 能力。单条实际执行返回 `0` 表示已读回创建记录且没有验收失败，`1` 包含输入错误、运行失败、明确拒绝或创建后验收未通过，`2` 表示结果待确认。遇未决或验收失败立即停止批量，先核查原记录和检查点。

```bash
pageseed seed --module <模块> --case <case_id> --copy-id
pageseed seed --module <模块> --all
pageseed seed --scenario <场景>
pageseed runs --status unknown --limit 10
pageseed runs --scenario <场景> --scenario-run <场景运行ID>
pageseed inspect <run_id>
pageseed export-bundle <run_id>
```

---

## 本地靶场快速体验（L1-Ref Demo）

仓库自带脱敏靶场 `demo/`，涵盖员工档案 `profile`、级联配送 `delivery`、带明细的订单 `order` 和多章节申报 `filing`。在本地运行以下命令即可自检并填写样例。

```bash
# 终端 1：启动本地演示服务（默认监听 127.0.0.1:4173，进程退出清空数据）
npm run demo

# 终端 2：自检、查看样例与托管/附着填写
npm run ps -- doctor --system demo --env local
npm run ps -- list --system demo --json
npm run ps -- cases --system demo --env local --module profile --json
npm run ps -- fill --system demo --env local --module profile --case PROFILE_001 --only allowance,active --dry-run --json
npm run ps -- fill --system demo --env local --module profile --case PROFILE_001
npm run ps -- seed --system demo --env local --scenario filing-flow --param sections=a --json
```

托管 Fill 完成后保留窗口，可在终端输入下一条 `case_id` 同窗复用登录态继续填写，按 Enter 或关闭页面结束。

`filing-flow` 创建申报、按服务端读回的启用章节继续执行，支持末步交接和模拟角色隔离。[本地申报演示](src/systems/demo/README.md#本地多章节申报)

---

## 接入新页面与回归

调试浏览器打开目标表单后，可用 `probe` 查看控件结构，再用脚手架生成模块：

```bash
pageseed probe --url http://127.0.0.1:4173/order/new --cdp http://127.0.0.1:9222 --json
pageseed scaffold system <系统>
pageseed scaffold module <系统> <模块>
pageseed scaffold scenario <系统> <场景>
```

注册多个系统后，离线命令需要明确指定 `--system` 或配置 `_defaults.defaultSystem`。附着命令继续从授权网址识别环境。

- **项目交互式展示页**：[在线访问（GitHub Pages）](https://l3theeden.github.io/PageSeed/) · [本地源码 showcase/index.html](showcase/index.html)（核心机制、分级架构、新系统接入、目录地图、安全护栏与 CLI 速查）
- **产品与分级**：[产品定义与系统化分级](docs/product-definition.md)
- **业务与 QA 使用**：[日常使用指南](docs/daily-use.md)（托管 `ps login`、附着直填、Excel 契约与台账排查）
- **开发与 Agent 接入**：[内部系统接入与 Agent 极速适配指南](docs/internal-adapter.md)（环境配置、`ps scaffold`、Level 1→3 适配与提效工程抓手）
- **开发计划与设计**：[下一阶段开发设计方案（Wave 6）](docs/next-phase-plan.md)
- **开发规范与项目 Skills**：[AGENTS.md](AGENTS.md) · `.agents/skills/`（`pageseed-onboarding` / `pageseed-workbook` / `pageseed-dev`）
- **历史研发与验收归档**：[docs/archive/](docs/archive/) · [v1.3.0 需求到测试对照](docs/archive/v1.3.0/acceptance.md)

```bash
npm run check   # TypeScript 类型检查
npm test        # Playwright 全量回归（单 worker、零重试，默认端口 4180，可用 PAGESEED_TEST_PORT 修改）
```

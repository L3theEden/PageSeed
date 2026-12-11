# PageSeed 日常使用

本指南面向日常使用 PageSeed 进行表单填写、反向采值与造数的业务和 QA 同事。下文出现的 `demo` 为内置本地练习靶场，真实内部系统请直接传入已配置的 `--system`/`--env` 或授权表单 `--url`（见 [产品定义与系统化分级](product-definition.md)）。

## 安装与自检

在项目目录执行 `npm ci` 和 `npx playwright install chromium`。如需先在本机练习，可用 `npm run demo` 启动本地靶场（默认监听 `127.0.0.1:4173`）；操作真实内部系统时直接附着授权网址或使用已配置的 `--system` 和 `--env`。

需要从其他目录运行时，在项目根目录执行 `npm link`，之后可用 `pageseed` 替代 `npm run ps --`。显式传入的相对工作簿、配置或输出路径按命令调用目录解析，默认样例和配置来自项目目录。

注册多个系统后，`cases`、托管 `fill` 等命令需要 `--system` 或本机配置中的 `_defaults.defaultSystem`。当所选系统有多个环境时，用 `--env` 或设置 `_defaults.defaultEnv`。已授权的表单网址仍可用于自动选路。

```bash
npm run ps -- list
npm run ps -- doctor --system demo --env local
npm run ps -- cases --module profile
```

## 登录和填写

有两种使用方式。

1. **附着**。用 `ps browser open` 启动隔离 Chrome，打开目标表单，如有需要先在这个窗口登录。后续填写可复用当前标签页及已有登录。附着命令完成后浏览器保持打开。即使浏览器仍打开，账号本身也可能因服务端策略过期。
2. **托管**。用 `npm run ps -- login --system <系统> --env <环境>` 打开专用浏览器并完成 SSO/MFA。回终端按 Enter 后，CLI 会验证并保存会话。后续 Fill 和 Seed 读取该状态。遇到过期提示，重跑相同的 `login` 命令。将 `manualLogin` 设为 `true` 可改用每次运行时人工登录。

本地可以练习托管登录。在一个终端运行 `PAGESEED_DEMO_PORT=4174 PAGESEED_DEMO_AUTH=1 npm run demo`，另一个终端执行 `npm run ps -- login --env auth`，然后在浏览器点击 Sign in。

```bash
npm run ps -- fill --env auth --module profile --case PROFILE_001
npm run ps -- browser open --port 9222 --incognito
npm run ps -- fill --module delivery --case DELIVERY_001 --cdp http://127.0.0.1:9222 \
  --url http://127.0.0.1:4173/delivery/new --incognito
```

附着前先打开表单。URL 有多处匹配时用精确网址或 `--title` 缩小范围。零匹配时可显式选择 `--open-if-missing`，需要完整 URL 和唯一可用上下文。系统 Chrome/Edge 用独立调试资料目录，地址限本机回环。现有浏览器自己的代理、证书和权限设置继续生效。

`fill` 会根据网址推断唯一的系统、环境和模块。目标来源须在环境的 `baseUrl` 或 `allowedOrigins` 中，全局和环境 `blockedOrigins` 优先拦截。使用 `#/` 路由的单页应用也支持自动识别，请提供浏览器中的完整网址。要省掉 `--cdp`，可在受 Git 忽略的 `config/environments.local.json` 配置本机端点。

```json
{
  "demo": {
    "local": { "cdpUrl": "http://127.0.0.1:9222" }
  }
}
```

```bash
pageseed fill --url http://127.0.0.1:4173/profile/new --case PROFILE_002 --only-empty
pageseed fill --url-clip --case PROFILE_002 --only employee_code,start_date
pageseed last --case PROFILE_001 --dry-run
```

`--only-empty` 保护主表和明细行已有实值，数字 `0` 和布尔 `false` 算已填写。明细按工作表名和 `line_no` 匹配，并在填前填后对照中标记受保护的单元格。`--only` 只填写指定的主表字段，排除明细行。`--skip` 跳过指定的主表字段，其他数据按原规则处理。对会触发联动的字段，仍需按模块说明准备配套值。填写后会在页内短暂标记改动并显示计数，可以用 `--no-highlight` 关闭。原生 `alert` 会确认并记录，`confirm` 和 `prompt` 会取消并记录，供人工核对。

保护和筛选发生在浏览器写入前。Fill 失败后参考已验证、出错和未填写的字段。附着时原页仍保留，核对后可运行输出的 `--only` 续填命令。托管模式重新运行会打开另一张表单，先确认表单实际状态。`last` 复用精确网址，支持普通路径和无查询或键值片段的 `#/` 路由。网址含查询参数、OAuth 片段或普通锚点时，续填命令会提示使用 `--url-clip`。场景执行、带标题或导航参数的调用不会进入快捷复跑。临时覆写和筛选需要重新指定。

在托管窗口完成 Fill 后，可继续人工编辑或提交。输入下一条 `case_id` 会导航到新的表单，先处理当前页面的修改。结束时按 Enter 或关掉表单页。Ctrl+C 会结束当前 CLI，附着时仍保留原窗口与标签页。

## 维护工作簿

用 Microsoft Excel 打开并保存 PageSeed 的 `.xlsx` 模板。WPS、Apple Numbers、飞书表格等第三方导出的兼容性留待后续评估。

| 任务 | 做法 |
| --- | --- |
| 添加用例 | 复制 `data/` 里的工作簿为本机 `*.local.xlsx`，在 `data` 页填唯一 `case_id`。可用 `--data` 选择副本。 |
| 用例名称 | 用 `case_name` 写可选的中文说明，`cases` 和 `runs` 会显示名称。 |
| 只写部分字段 | 省略列或留空会跳过，`0` 和 `FALSE` 会填写。允许清空的字段用 `__CLEAR__`。前置一个反斜杠可写入字面标记，多个反斜杠去掉第一个。 |
| 稳定编号和枚举 | 文本格式保留前导零。枚举可选稳定代码或模板所列别名；跨字段的实际联动仍由页面模块检查。 |
| 时间值 | 纯日期用 `YYYY-MM-DD` 或 Excel 原生纯日期。时间点用带秒和明确偏移的文本，例如 `2026-12-10T09:30:00+08:00`。相对日期按配置的业务时区计算。 |
| 占位符 | 支持 `{{run.id}}`、`{{today}}`、`{{today+3d}}` 和减天；可用于构造稳定前缀加运行 ID。 |
| 明细行和草稿 | `items` 与其他具名明细表均用 `case_id` 关联主表。每张表内，同一用例使用唯一正整数 `line_no`。主表 `enabled=FALSE` 同时停用关联明细，数据区仍拒绝公式与 Excel 错误。 |
| 多选和附件 | 多选以分号分隔。附件路径以工作簿目录为基准，必须指向实际文件。是否上传由模块决定。 |
| 从邮件或网页复制 | 先粘贴纯文本，移除 Excel 自动识别的超链接。校验会一次列出中文错误和单元格位置。 |
| 不可见空白 | 粘贴的编号含 NBSP 或零宽字符时，按错误报告的单元格和 Unicode 码位清理后重试。 |

```bash
npm run ps -- template init --module order --out output/my-order.xlsx
npm run ps -- template check --module order --data output/my-order.xlsx
npm run ps -- template upgrade --module order --from data/old-order.local.xlsx --out output/upgraded-order.xlsx
npm run ps -- validate --module profile --case PROFILE_001
npm run ps -- fill --module profile --case PROFILE_002 --set allowance=0 --set active=false --dry-run
```

生成的模板需按 `help` 页填写，再执行 `validate`。`template upgrade` 按字段键迁移到新工作簿，保留用例编号、说明、草稿状态与文本前导零，新增列留空，废弃列的原值保存在新版 `help` 页。源文件与已有输出均保持原样。`--set` 只影响当前运行。`--dry-run` 与 `validate` 可离线预览，按需用 `--record` 记录。

现有表单可单向采集为数据。`--out` 新建模板，`--append` 在兼容工作簿中追加唯一用例。默认采集到 `output/captures/`。标记为敏感的字段会跳过，空白字段留空，原浏览器与原表单保持打开。

```bash
pageseed capture --url http://127.0.0.1:4173/profile/new --case PROFILE_CAP --case-name '手填档案' --out output/profile-capture.xlsx
pageseed validate --module profile --case PROFILE_CAP --data output/profile-capture.xlsx
```

## 造数与排查

```bash
npm run ps -- seed --module profile --case PROFILE_001 --copy-id
npm run ps -- seed --module order --case ORDER_001,ORDER_002
npm run ps -- seed --module order --all
npm run ps -- seed --scenario profile-delivery --dry-run --json
npm run ps -- seed --scenario profile-delivery
npm run ps -- runs
npm run ps -- runs --system demo --module order --status unknown --limit 10
npm run ps -- runs --scenario profile-delivery --json
npm run ps -- runs --scenario-run <场景运行ID> --limit 10
npm run ps -- inspect <run_id>
npm run ps -- export-bundle <run_id>
npm run ps -- clean --older-than-days 30
```

Seed 退出码 `0` 表示业务读回确认，`1` 表示输入、业务拒绝或运行失败，`2` 表示提交结果待确认。批量按顺序执行，遇到待确认时停止余下提交。先用 `inspect` 的查询线索核查原记录。Demo 的业务数据随进程退出清空。

同一环境的场景步骤复用已打开的上下文。`fill --scenario` 禁止调用提交步骤。附着场景在当前匹配的页面操作并保留原窗口。`--dry-run` 离线校验能确定的步骤，依赖实际提交结果的步骤由场景在正式运行时决定。执行时加 `--json` 可取得 `scenarioRunId`。用 `runs --scenario` 查看同名场景的记录，用 `runs --scenario-run` 按步骤顺序查看某一次运行。两者可叠加系统、模块、状态及数量筛选。表格的「场景」列显示 `场景名#步骤序号`。

`--copy-id` 仅在单条 Seed 完成读回后复制业务 ID。`list`、`cases`、`runs` 与 Fill 对照默认显示表格，脚本可加 `--json` 获取完整的机器可读结果。

诊断包默认只带已脱敏文本和检查说明。仅在已检查的非敏感运行使用 `--include-screenshot`。Trace 和认证文件不打包。附着默认关闭 trace，`--trace` 仅用于明确授权的非敏感排障。清理命令默认预览候选，确认后加 `--apply`，待确认或未完成记录会保留。

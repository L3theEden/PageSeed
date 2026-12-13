# PageSeed 日常使用

本指南面向日常使用 PageSeed 进行表单填写、反向采值与造数的业务和 QA 同事。下文出现的 `demo` 为内置本地练习靶场，真实内部系统请直接传入已配置的 `--system`/`--env` 或授权表单 `--url`（见 [产品定义与系统化分级](product-definition.md)）。

## 安装与自检

在项目目录执行 `npm ci` 和 `npx playwright install chromium`。如需先在本机练习，可用 `npm run demo` 启动本地靶场（默认监听 `127.0.0.1:4173`）；操作真实内部系统时直接附着授权网址或使用已配置的 `--system` 和 `--env`。

需要从其他目录运行时，在项目根目录执行 `npm link`，之后可用 `pageseed` 替代 `npm run ps --`。显式传入的相对工作簿、配置或输出路径按命令调用目录解析，默认样例和配置来自项目目录。

注册多个系统后，`cases`、托管 `fill` 等命令需要 `--system` 或本机配置中的 `_defaults.defaultSystem`。当所选系统有多个环境时，用 `--env` 或设置 `_defaults.defaultEnv`。已授权的表单网址仍可用于自动选路。

```bash
npm run ps -- list --system demo --json
npm run ps -- doctor --system demo --env local
npm run ps -- cases --system demo --env local --module profile --json
```

先看 `list --json` 中的 `dataFile`、`templateVersion`、`seed` 和 `capabilities`。未提供默认表时用 `--data` 指定。`readValues` 是采值和保护已有值的前提，仍需确认该页面允许只读访问。演示模块的实测范围见[能力矩阵](archive/v1.3.0/module-matrix.md)。

## 登录和填写

有两种使用方式。

1. **附着**。用 `ps browser open` 启动隔离 Chrome，打开目标表单，如有需要先在这个窗口登录。后续填写可复用当前标签页及已有登录。附着命令完成后浏览器保持打开。即使浏览器仍打开，账号本身也可能因服务端策略过期。
2. **托管**。用 `npm run ps -- login --system <系统> --env <环境>` 打开专用浏览器并完成 SSO/MFA。回终端按 Enter 后，CLI 会验证并保存会话。后续 Fill 和 Seed 读取该状态。遇到过期提示，重跑相同的 `login` 命令。将 `manualLogin` 设为 `true` 可改用每次运行时人工登录。

本地可以练习托管登录。在一个终端运行 `PAGESEED_DEMO_PORT=4174 PAGESEED_DEMO_AUTH=1 npm run demo`，另一个终端执行 `npm run ps -- login --system demo --env auth`，然后在浏览器点击 Sign in。

```bash
npm run ps -- fill --system demo --env auth --module profile --case PROFILE_001
npm run ps -- browser open --port 9222 --incognito
npm run ps -- fill --system demo --env local --module delivery --case DELIVERY_001 --cdp http://127.0.0.1:9222 \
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

同路径子表可能按参数区分。先核对当前账号、记录和子表，再提供完整网址，含私有信息时优先用剪贴板。缺少参数、同一层有冲突值或出现多个候选时应先查原因。显式 `--module` 也受来源和路由约束。执行中请勿切换记录或登录身份。

只有 `--only-empty` 保护主表和明细行已有实值，数字 `0` 和布尔 `false` 算已填写。明细按工作表名和 `line_no` 匹配，并在填前填后对照中标记受保护的单元格。`--only` 只填写指定的主表字段，排除明细行。`--skip` 跳过指定的主表字段，其他数据按原规则处理。`--only` 与 `--skip` 互斥，均不能指定定位字段。模块声明了复合标识时，行号和所有标识都要匹配。已有附件会保护关联的同行字段，末级配送点也可能使上游地区被跳过。联动保护依赖模块声明，填写前核实自动保存与即时上传提示。填写后会在页内短暂标记改动并显示计数，可以用 `--no-highlight` 关闭。原生 `alert` 会确认并记录，`confirm` 和 `prompt` 会取消并记录，供人工核对。

保护和筛选发生在浏览器写入前。Fill 失败后参考已验证、出错和未填写的字段。附着时原页仍保留，核对后可运行输出的 `--only` 续填命令。托管模式重新运行会打开另一张表单，先确认表单实际状态。`last` 复用精确网址，支持普通路径和无查询或键值片段的 `#/` 路由。网址含查询参数、OAuth 片段或普通锚点时，续填命令会提示使用 `--url-clip`。场景执行、带标题或导航参数的调用不会进入快捷复跑。单条 Seed 仅在创建读回且验收没有失败后才保存快捷入口，未决、验收失败和批量执行不提供该入口。临时覆写和筛选需要重新指定。

若只剩明细，按 `detailProgress` 的表名、`lineNo`、已核实与剩余字段核对，不使用 `--only`。表单发生意外联动时保留现场，先确认记录和受影响值，不直接回填旧值。续填建议中的本机路径占位符必须先替换。带查询、动态标识或授权片段的地址不能靠 `last` 恢复。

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
npm run ps -- template init --system demo --module order --out output/my-order.xlsx
npm run ps -- template check --system demo --module order --data output/my-order.xlsx
npm run ps -- template upgrade --system demo --module order --from data/old-order.local.xlsx --out output/upgraded-order.xlsx
npm run ps -- template check --system demo --module profile --data data/demo/profile.xlsx
npm run ps -- validate --system demo --env local --module profile --case PROFILE_001 --json
npm run ps -- fill --system demo --env local --module profile --case PROFILE_001 --only allowance,active --dry-run --json
npm run ps -- seed --system demo --env local --module profile --case PROFILE_001 --dry-run --json
```

生成的模板需按 `help` 页填写，再执行 `validate`。`template upgrade` 按字段键迁移到新工作簿，保留用例编号、说明、草稿状态与文本前导零，新增列留空，废弃列的原值保存在新版 `help` 页。源文件与已有输出均保持原样。退役明细也可能进入 `help`，分享前逐页检查。遇到未知工作表，先独立备份，只在副本移除。跨目录迁移会重算相对附件路径，原材料不随工作簿移动。`--set` 只影响当前运行。`--dry-run` 与 `validate` 可离线预览，按需用 `--record` 记录。

依次检查模板结构与版本、启用用例、每条 `validate --case` 和填写预览。校验一条用例不能覆盖其他用例的条件规则。只有 `seed: true` 时才运行独立 Seed 预检。示例中 `PROFILE_LITERAL` 可填写，但缺少提交必填项。预览不会打开浏览器或查询真实页面。

现有表单可单向采集为数据。`--out` 新建模板，`--append` 在兼容工作簿中追加唯一用例。默认采集到 `output/captures/`。标记为敏感的字段会跳过，空白字段留空，原浏览器与原表单保持打开。采值不允许进入编辑、取锁、换页或触发同步。若所需字段只能在编辑模式读取，请改用经核准的只读入口。

核对结果中的 `omittedSensitive` 和可选的 `omittedFields`。例如 `data.contact`、`items[2].note`、`members[5].attachment` 中的数字是业务行号。只含空值或被跳过内容的明细可能整行省略，按返回的 `items` 和 `details` 计数复核。原有行号不重排，补齐必填后再考虑创建。

```bash
pageseed capture --url http://127.0.0.1:4173/profile/new --case PROFILE_CAP --case-name '手填档案' --out output/profile-capture.xlsx
pageseed validate --system demo --env local --module profile --case PROFILE_CAP --data output/profile-capture.xlsx
```

## 造数与排查

```bash
npm run ps -- seed --system demo --env local --module profile --case PROFILE_001 --copy-id
npm run ps -- seed --system demo --env local --module order --case ORDER_001,ORDER_002
npm run ps -- seed --system demo --env local --module order --all
npm run ps -- seed --system demo --env local --scenario profile-delivery --dry-run --json
npm run ps -- seed --system demo --env local --scenario profile-delivery
npm run ps -- runs
npm run ps -- runs --system demo --module order --status unknown --limit 10
npm run ps -- runs --scenario profile-delivery --json
npm run ps -- runs --scenario-run <场景运行ID> --limit 10
npm run ps -- inspect <run_id>
npm run ps -- export-bundle <run_id>
npm run ps -- clean --older-than-days 30
```

### 看懂单条实际执行的结果

| 观察结果 | 退出码 | 接下来怎么做 |
| --- | --- | --- |
| `created`，`verified: true` | 0 | 已有真实编号且独立验收通过，按授权交接。 |
| `created`，无验收位 | 0 | 旧模块已确认创建，台账标作“未声明”。要求独立验收的步骤仍需另行确认。 |
| `created`，`verified: false` | 1 | 保留编号和差异，停止批量与后续场景。不会复制编号或自动清理。先核对已创建的原记录。 |
| `rejected` | 1 | 已确认未创建。核实拒绝原因，普通批量仍按原策略处理其他用例。 |
| `unknown` | 2 | 可能已经发送，停止批量和场景。只按原业务键查证，不重发。 |
| 校验失败、运行异常或中断 | 通常 1 或 130 | 检查是否留有发送意图。退出码本身不能证明系统没有写入。 |

`runs` 看摘要，`inspect` 查看步骤和结果。字段进度 `stage: verified` 只说明控件已核对。已接入恢复的模块，请保留原工作簿、材料和私有检查点。恢复先核对原账号、环境、动作范围与业务键，未决意图只查原记录。查无、多条、索引延迟、登录失效或回执矛盾都要停下。改名、另存、删除台账都不能作为重新提交的依据。Demo 的业务数据随进程退出清空。

同一环境的场景步骤复用已打开的上下文。`fill --scenario` 禁止调用提交步骤。附着场景在当前匹配的页面操作并保留原窗口。`--dry-run` 离线校验能确定的步骤，依赖实际提交结果的步骤由场景在正式运行时决定。执行时加 `--json` 可取得 `scenarioRunId`。用 `runs --scenario` 查看同名场景的记录，用 `runs --scenario-run` 按步骤顺序查看某一次运行。两者可叠加系统、模块、状态及数量筛选。表格的「场景」列显示 `场景名#步骤序号`。

`--copy-id` 仅在实际单条 Seed 已读回创建且验收没有失败时复制业务 ID。`list`、`cases`、`runs` 与 Fill 对照默认显示表格，脚本可加 `--json` 获取完整的机器可读结果。

诊断包默认只带已脱敏文本和检查说明。仅在已检查的非敏感运行使用 `--include-screenshot`。Trace 和认证文件不打包。附着默认关闭 trace，`--trace` 仅用于明确授权的非敏感排障。清理命令默认预览候选，确认后加 `--apply`，未决、验收失败和不可读的台账会保留。部分失败或中断台账可进入清理候选，先检查原始意图。私有检查点应保存在清理范围之外。

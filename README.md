# PageSeed（页籽）

从 Excel 选一行，在浏览器填写指定页面。填写后可以接手当前窗口。相同的页面模块也用于创建测试数据和执行端到端回归。

## 首次运行

在项目根目录执行。需要 Node.js 24 或更新版本、npm，以及能够下载 npm 包和 Playwright Chromium 的网络。已验证 macOS 27.2.1 arm64、Node 26.0.0、npm 11.12.1 和 Chromium 159.0.8154.6。其他操作系统和 Node 版本待实测。

```bash
npm ci
npx playwright install chromium
npm run demo
```

本地演示地址为 `http://127.0.0.1:4173`，打开即可使用。让演示进程保持运行，在另一个终端执行以下命令。

```bash
npm run ps -- validate --module profile --data data/profile.xlsx --case PROFILE_001
npm run ps -- fill --module profile --data data/profile.xlsx --case PROFILE_001
npm run ps -- fill --module profile --data data/profile.xlsx --case PROFILE_002
npm run ps -- fill --module delivery --data data/delivery.xlsx --case DELIVERY_001
npm run ps -- fill --module delivery --data data/delivery.xlsx --case DELIVERY_002
npm run ps -- seed --module profile --data data/profile.xlsx --case PROFILE_001
```

- `validate` 校验整份工作簿并选择一条记录，在无浏览器和演示服务的情况下也能运行。
- `fill` 在专用的可见 Chromium 窗口中写入提供的字段并核查控件值。演示页面需要人工点击 Save 才会保存。填写成功后可直接操作浏览器，结束时在终端按 Enter 或关闭页面。终端提示前请等待。演示服务使用 Ctrl+C 结束。
- `seed` 通过员工档案页面提交一次，随后按关联号和业务 ID 读回。退出码 `0` 表示确认创建，`1` 表示结构、运行错误或确定的拒绝，`2` 表示提交结果待确认。退出码 `2` 时保留演示进程，先查看运行记录中的关联查询链接，再决定如何处理原请求。
- 默认系统为 `demo`、环境为 `local`。可用 `--system`、`--env`、`--config` 指定已经注册的适配和配置。端口改动时需同步环境 URL。登录和实例配置见 [内部系统适配模板](docs/internal-adapter.md)。

示例工作簿可复制为 `*.local.xlsx` 后编辑。新增数据行时请使用唯一的 `case_id`。普通填写只需要编辑 `data`，其中 `PROFILE_INVALID`、`DELIVERY_COUNTRY_ONLY` 是用来演练失败的记录。

## Excel 数据契约

| 项目 | 约定 |
| --- | --- |
| 工作簿 | 每个模块一个 `.xlsx`。`meta` 含 `module_id` 和整数 `template_version`。`data` 第一行是稳定字段键，必须有 `case_id`。这两个模块没有明细表。 |
| 局部填写 | 省略列或留空单元格表示跳过。数字 `0` 和布尔 `FALSE` 按原值写入。国家变更引起的城市清空会被记录。若原城市失效且行没有提供新城市或明确清空指令，停止填写并报告该字段。 |
| 清空 | `__CLEAR__` 表示显式清空。完整单元格值 `\__CLEAR__` 写入字面的 `__CLEAR__`，`\\__CLEAR__` 写入字面的 `\__CLEAR__`。普通路径和其他文本原样保留。模块会说明哪些控件可清空。 |
| 编号 | 始终用文本单元格。样例的编号列预设文本格式。已变成数值的编号会报错，请从原业务资料重新输入。 |
| 日期与时间点 | 纯日期用 `YYYY-MM-DD` 文本或 Excel 纯日期。预约字段用带秒和 UTC 偏移的文本，例如 `2026-12-10T09:30:00+08:00`，解析到 UTC。系统浏览器时区来自环境配置。 |
| 结构错误 | 公式、错误值、合并单元格、未知表头、重复记录以及不兼容版本会在打开浏览器前报错。具体错误带文件与可用的单元格坐标。 |

## 测试与维护

```bash
npm run check
npm test
npm test -- tests/delivery.spec.ts
```

测试自行在 `127.0.0.1:4180` 启动独立 demo。`PAGESEED_TEST_PORT` 可切换测试端口。默认单 worker，零重试。Playwright 的 JSON 报告、失败截图和 trace 在 `output/playwright/`，CLI 运行记录在 `output/runs/`。记录可能含业务数据，只用于授权人员的本地诊断。

demo 只监听回环地址，档案与配送记录存在同一服务进程内，重启会清空。团队按 [AGENTS.md](AGENTS.md) 维护，先读 [demo 适配指引](src/systems/demo/AGENTS.md)，再读 [员工档案模块](src/systems/demo/modules/profile/README.md) 或 [配送模块](src/systems/demo/modules/delivery/README.md)。实际验证见 [验收与交接](docs/acceptance.md)。

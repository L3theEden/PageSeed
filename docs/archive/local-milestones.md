# PageSeed v1.0 候选版 本地里程碑验收

2026-12-09（北京时间）。以 [路线图](roadmap.md) 为本轮范围。本地 M1–M4 已实现和验收，真实系统试点由用户确认延期。环境是 macOS 27.2.1 arm64、Node 24.23.0 和 26.0.0、Chromium 159.0.8154.6，附着另实测本机 Chrome 158.0.8127.108。

## 本地结果

| 里程碑 | 运行和结果 | 本机证据 |
| --- | --- | --- |
| Git 基线 | 从未初始化的目录建立本地 `main`，`c24d334` 保存 v0.1 和原路线图。仅跟踪代码、说明、锁文件和脱敏样例，认证、浏览器资料、IDE 配置及运行产物受忽略规则保护。 | `git log --oneline`、`git check-ignore .auth/test.json .browser/chrome-9222 .idea/workspace.xml output/runs/test` |
| M1 附着 | 在本机 Chrome 分别启动普通与无痕窗口。真实 CLI 按 URL 填写，保留手填备注和原窗口。两个页面 URL 相同的情况下退出 1，两个页面都保留。专项缺失页面、截取目标失败图和 Ctrl+C 的流程通过，默认没有上下文 trace。 | [本机 Chrome 记录](../../output/acceptance/m1-native-cli.txt)、[Node 24 附着报告](../../output/playwright/attach-node24-final-report.json) |
| M1 登录和常用命令 | 模拟登录服务采用独立端口。真实 headed CLI `login` 生成权限 `0600` 的状态，后续 Fill 复用；相同浏览器目标依次填写两行。会话失效能提示刷新。CLI 的 `list`、`doctor`、`cases`、`--set` 和 `--dry-run` 均已执行，覆盖本机配置合并。 | [会话专项](../../output/playwright/session-journal-report.json) |
| M2 Excel 与模板 | 三个模块逐一生成新工作簿，补数据后执行 `template check`、`validate` 和真实附着 Fill。验证了前导零、日期、`0`、`FALSE`、别名、级联、明细和占位符。校验测试一次从主表和明细表回报多个中文定位错误。 | [三模块模板记录](../../output/acceptance/m2-template-cli.txt)、[解析和模板报告](../../output/playwright/m2-scaffold-final-report.json) |
| M3 页面与造数 | `seed --scenario profile-delivery` 把服务端返回的档案 ID 交给配送模块并读回。订单动态明细保持其他手填行，支持正负向断言。`seed --module order --all` 按顺序创建两个可读回订单并单独入账。控制测试验证待确认查询线索和退出码 2，实际回执失效测试验证一次提交与恢复。 | [页面与回执测试](../../output/playwright/m3-report.json)、[CLI 链路和批量报告](../../output/playwright/m3-cli-report.json) |
| M4 工程与安全 | 独立目录实测脚手架建系统和模块，完成模板、校验与原位 Fill。敏感字段在业务页可用，在 stdout、run.json、inspect 和 ZIP 中保持掩码。校验默认无落盘，清理保留未知与未完成记录。ExcelJS 链的锁定调整后，`npm audit --omit=dev` 报告 0 项漏洞。 | [脚手架验收](../../output/playwright/scaffold-check-report.json)、[脱敏与台账报告](../../output/playwright/session-journal-report.json) |

## 全量命令

```bash
npm ci
npx playwright install chromium
npm run check
npm test
npm audit --omit=dev
```

单 worker、零重试的完整套件 32 项通过。干净的 Git 副本用 Node 24.23.0 运行上述安装、浏览器准备、类型检查、完整测试和依赖审计，工作树保持干净。 [工作区全量报告](../../output/playwright/test-results-report.json) · [干净 Git 副本记录](../../output/acceptance/rc-clean-node24.txt) · [明细与脱敏专项](../../output/playwright/rc-detail-report.json)

证据链接指向本机 `output/`。干净检出可按这些命令重建报告，历史执行记录留在本机。代号和业务 ID 来自 Demo，服务重启会清空记录。

## 真实试点待验收

- M5 交接资料已分为 [日常使用指南](../daily-use.md) 和 [开发与接入指南](../internal-adapter.md)。真实测试环境的访问、登录、短流程业务结果、真实控件维护实验和同事独立复现待试点。
- 启动试点所需的最少输入包括已授权的测试 URL、两个页面、测试角色、脱敏工作簿样例、允许的真实提交和业务读回条件。账号口令留在登录界面处理。
- Edge 在这台机器未安装。旧版 Chrome 缺少调试上下文元数据的情况、企业策略限制、真实 SSO/MFA 和桌面 Excel 编辑未在本轮验证。Excel 文件生成、读取与修改回读使用 `.xlsx` 文件和 ExcelJS 实测。

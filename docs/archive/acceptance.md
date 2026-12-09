# PageSeed v0.1 验收与交接

此页保留 v0.1 的历史结果。当前版本见 [本地里程碑验收](local-milestones.md)。

2026-12-09，北京时间。调研附件用于选型，Goal 附件用于验收。下面是本地 demo 的实测结果。环境为 macOS 27.2.1 arm64、Node 26.0.0、npm 11.12.1、Playwright 1.65.2 及 Chromium 159.0.8154.6。完整套件单 worker、零重试，11 项全部通过。

## 验收表

| 验收项 | 实际命令与结果 | 证据 |
| --- | --- | --- |
| 独立填写与接手 | 执行 README 的四条 `npm run ps -- fill ...`，`PROFILE_001`、`PROFILE_002`、`DELIVERY_001`、`DELIVERY_002` 均进入接手状态，以 Enter 退出。另在 `PROFILE_001` 的同一窗口通过 macOS 辅助功能继续编辑并点击保存，读回 `P-1002`，姓名为 `Avery Handoff`。 | [档案 001](../../output/acceptance/fill-profile-001.txt)、[档案 002](../../output/acceptance/fill-profile-002.txt)、[配送 001](../../output/acceptance/fill-delivery-001.txt)、[配送 002](../../output/acceptance/fill-delivery-002.txt)、[接手后的保存读回](../../output/acceptance/handoff-profile-001-readback.json) |
| 输入语义 | `npm test -- tests/workbook.spec.ts tests/profile.spec.ts tests/delivery.spec.ts` 的 7 项均在完整套件通过。覆盖缺列或空值跳过、清空及反斜杠转义、`0`、`false`、前导零、纯日期及带偏移时间。`DELIVERY_COUNTRY_ONLY` 的 CLI Fill 记录了 `US/NYC → CA/空`，缺少新城市时退出 1。另把复制工作簿的 `B2` 改成数字，CLI 在打开浏览器前定位 `data / row 2 / employee_code / B2` 并退出 1。 | [输入错误](../../output/acceptance/invalid-numeric-id.txt)、[联动失败](../../output/acceptance/fill-country-only.txt)、[Playwright 报告](../../output/playwright/test-results-report.json) |
| 造数与结果未知 | `npm run ps -- seed --module profile --data data/profile.xlsx --case PROFILE_001` 经表单提交，按关联号和 ID 查询，读回 `P-1001`、员工编号 `000271`、`INACTIVE`。`npm test -- tests/request-flow.spec.ts` 验证了两种回执中断，各只发出一次提交。服务已写入时通过关联号恢复 ID，未查到时返回待确认。 | [Seed 运行记录](../../output/acceptance/seed-run.json)、[Playwright 报告](../../output/playwright/test-results-report.json) |
| 短 E2E 与负向 | `npm test -- tests/request-flow.spec.ts` 的 4 项均在完整套件通过。正向经 UI 创建档案 `P-1001`，把服务端返回的 ID 传给配送模块，再创建 `D-1001`，刷新详情核验关联、`CA/TOR`、`2026-12-10T01:30:00.000Z` 和 `SCHEDULED`。负向从 Excel 取结构合法的错误工号 `XX-1`，断言 HTTP 422、具体提示及停留在原表单。 | [业务读回结果](../../output/acceptance/e2e-business-result.json)、[Playwright 报告](../../output/playwright/test-results-report.json) |
| 扩展性 | 档案与解析的首轮 5 项通过后记录 SHA-256。接入配送时新增 `modules/delivery/{schema.ts,page.ts,README.md}`、`data/delivery.xlsx`、`tests/delivery.spec.ts`，并修改 `src/systems/registry.ts`。用 `shasum -a 256 -c output/acceptance/profile-core-before-delivery.sha256` 实测全部匹配，覆盖解析、环境、模块接口、执行、CLI 和档案模块。 | [档案首轮报告](../../output/acceptance/profile-workbook-report.json)、[校验和和注册变更](../../output/acceptance/delivery-extension-check.txt) |
| 可维护性 | `npx playwright test tests/delivery.spec.ts` 基线 2 通过。demo 城市控件的标识从 `city` 改为 `delivery-city` 后，原定位器超时并产生 1 次预期失败。只修复配送模块的定位器，再跑 2 通过。 | [变更及运行记录](../../output/acceptance/delivery-maintenance.txt) |
| 可诊断性 | 维护实验的预期失败带 `data/delivery.xlsx`、`data`、第 2 行、`DELIVERY_001` 和 `delivery.fill.location`，报告含截图及 trace 路径。缺失城市的 CLI 失败同样保留运行记录、截图和 trace。 | [预期失败报告](../../output/playwright/delivery-maintenance-red-report.json)、[CLI 联动失败](../../output/acceptance/fill-country-only.txt) |
| 可复现性 | 在全新目录实测 `npm ci`、`npx playwright install chromium`、`npm run check`、`npm test` 和两条 `validate`，最终均退出 0，完整套件 11/11。最初的 npm 连接重置经重新获取锁定包恢复。干净目录复用了主机已下载并实际启动的 Chromium。 | [干净目录记录](../../output/acceptance/clean-install.txt)、[运行说明](../../README.md) |
| 验收边界 | demo 可运行。内部网络、账号、业务样例及真实数据读回路径尚待提供和验证。 | [内部系统接入模板](../internal-adapter.md) |

## 维护交接

- 数据值由团队成员在 Excel 中修改。已在工作簿副本改动姓名并重新校验，PageSeed 读到新值，同时保留 `000271`、`0`、`false` 和原日期。此项使用 ExcelJS 读写 `.xlsx`，桌面 Excel 的自动化打开超时，应用内编辑另待验证。字段类型或版本变更更新 schema 和工作簿，定位器变更更新页面模块，跨页次序和业务预期变更更新场景。 [改值验证](../../output/acceptance/workbook-edit.txt)
- demo 的记录存在单个本地服务进程内，退出后清空。配送样例档案 `000001` 和 `000002` 是启动时载入的演示记录。不同 demo 实例各自分配编号，独立 Seed 和 E2E 出现相同编号属于两个隔离实例。
- 采用 ExcelJS 4.4.0，锁定 `unzipper` 和 `uuid` 的已验证兼容版本。`npm audit --omit=dev` 此次仍报告 5 项中危、0 项高危，均来自 `archiver` 依赖链中同一 `glob` 公告及传播条目。工具当前限定于已约定的 `.xlsx` 和非流式解析。 [审计结果](../../output/acceptance/npm-audit.json) · [上游公告](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)
- 回执丢失时，优先通过保存前记录的关联号查原业务记录。查询暂时为空只能判为待确认。demo 可在进程存活时查询，真实系统的最终一致性、查重规则和可重复执行范围需在接入时确认。

## 内部系统待验收

| 待验证 | 启动验证所需的最少输入 |
| --- | --- |
| 网络、登录和角色 | 已授权的测试环境 URL、可访问的执行机、VPN 或证书要求、登录方式和测试角色。 |
| 两个业务页面 | 页面入口、代表性复杂控件、一份脱敏样例、关键类型与枚举、联动和自动保存事实。 |
| 保存和读回 | 获准写入的路径、业务 ID 与可授权查询渠道、重复提交及通知审批等副作用。 |
| 流程与错误 | 一个短流程的成功记录或状态、一个允许触发的业务错误，以及数据清理或隔离要求。 |

其他操作系统、浏览器和 Node 版本均待验证。`items` 明细表在当前两个模块没有启用。配置与目录模板见 [内部系统接入模板](../internal-adapter.md)。

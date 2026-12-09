# PageSeed（页籽）

用 Excel 维护业务数据，通过 TypeScript 和 Playwright 填写表单、创建测试记录和执行短流程回归。项目保持纯 CLI。已验证 macOS arm64、Node 26 和本机 Chrome，运行要求为 macOS 和 Node 24 或更新版本。

## 启动本地演示

```bash
npm ci
npx playwright install chromium
npm run demo
```

让 demo 终端保持运行，在另一终端执行。

```bash
npm run ps -- doctor
npm run ps -- list
npm run ps -- cases --module profile
npm run ps -- fill --module profile --case PROFILE_001
```

托管 Fill 完成后保留窗口。输入下一条 `case_id` 会在同一窗口重新打开表单，浏览器登录态继续复用。确认已处理当前表单的手工修改后再输入下一条。按 Enter 或关闭页面结束。

## 复用已登录浏览器

在支持调试的专用 Chrome 中打开或创建目标表单，然后用 URL 精确指定标签页。一次找到一个目标才开始填写。

```bash
npm run ps -- browser open --port 9222 --url http://127.0.0.1:4173/profile/new
npm run ps -- fill --cdp http://127.0.0.1:9222 --url http://127.0.0.1:4173/profile/new --module profile --case PROFILE_002
```

用 `browser open --incognito` 启动无痕窗口。也可在专用 Chrome 中按 ⌘⇧N 新开无痕窗口，并在 Fill 时用 `--incognito` 筛选。附着 Fill 在原位写入已提供的字段，结束后只断开连接。通过 Dock 正常打开的默认 Chrome 用户目录受 Chrome 调试限制。 [Chrome 调试说明](https://developer.chrome.com/blog/remote-debugging-port)

## 数据、造数与交接

- 员工档案、配送和带动态明细的订单均有脱敏样例，保存在 `data/`。v1.1 支持在 Microsoft Excel 中维护符合 PageSeed 模板的 `.xlsx` 工作簿，也可预览、临时覆写以及生成或检查模板。第三方表格导出兼容性留待后续评估。
- `npm link` 安装全局 `pageseed`。配置本机 CDP 后，可凭表单 URL 和用例原位补填，也可用 `capture` 把手工填写的原页保存为新工作簿。
- Seed 经页面提交并按业务 ID 读回。支持单条、顺序批量和显式注册的短链路；提交结果未知时用原运行中的查询线索核对。
- [日常使用指南](docs/daily-use.md)包括登录复用、填写、Excel 契约和台账命令。[开发与接入指南](docs/internal-adapter.md)包括环境配置、脚手架、实际适配和真实试点要求。
- [本地里程碑验收](docs/local-milestones.md)记录路线图的命令和实际证据。[v0.1 归档验收](docs/acceptance.md)保留首版记录，历史运行产物仅在原工作区。
- [v1.1 验收](docs/v1.1-acceptance.md)记录网址护栏、覆盖保护、页面采值和 Microsoft Excel 模板验证。
- `npm run check` 做类型检查，`npm test` 执行完整套件。默认单 worker、零重试。测试使用独立的 4180 端口，可通过 `PAGESEED_TEST_PORT` 改端口。

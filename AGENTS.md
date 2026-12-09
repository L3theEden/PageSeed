# PageSeed 工作约定

PageSeed 用 Excel 提供业务数据，复用页面模块完成填写、造数和少量 E2E。

- 从 [README.md](README.md) 获取运行命令。修改某个系统或模块前，显式读取 `src/systems/<system>/AGENTS.md`、模块 README、`schema.ts`、`page.ts` 及相关 `tests/`。从根目录开始的会话需要主动打开这些文件。
- `src/core/` 负责工作簿、环境和执行。模块放在 `src/systems/<system>/modules/`，通过 `src/systems/registry.ts` 显式注册。业务场景通过模块接口传递业务结果。
- 新页面先确认控件、字段联动、自动保存和验收依据，再新增模块、工作簿、说明和注册项。数据值在 `data/` 的 Excel 中维护，字段形态改 schema 和模板，定位变化改页面模块，流程预期改场景，部署参数改环境配置。
- 新环境先用 `ps doctor` 排查，再按系统约定选择 `ps login` 或本地浏览器附着。用 `ps scaffold` 新建适配、显式注册，再用 `ps template init/check` 生成及核对工作簿。
- Fill 完成后保留窗口供人工操作。Seed 必须读回真实创建结果。Test 上下文独立，断言业务记录或错误。提交结果未知时先查询。
- 先运行受影响的检查，再运行 `npm run check` 和 `npm test`。报告运行命令、实际结果、证据路径和未验证环境。保留单 worker 与零重试。
- 认证状态放 `.auth/`，实例配置使用 `*.local.json`。运行产物放 `output/`，分享前检查业务数据和认证信息。
- 适配应通过 schema 声明敏感字段。进度及返回结果通过运行接口记录，页面模块自身避免输出原始业务数据。诊断包分享前人工检查。

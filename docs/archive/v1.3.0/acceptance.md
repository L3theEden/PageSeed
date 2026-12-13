# PageSeed v1.3.0 验收与升级

验收日期为 2026-12-14（上海）。范围是本地合成页面、演示工作簿和临时脚手架工程。运行时保持纯 CLI、Excel 单一业务数据源、显式注册和 TypeScript + Playwright。

## 基线与结果

- 基线为 `v1.2.2`（`c59a44ea83d1`）。同仓库标签源码包 `PageSeed-1.2.2.zip` 的 SHA-256 为 `72a179e85705fa7fc349115219fa76298af597319dd14fbadf6c93118a1e27b5`。逐文件比对 Git 对象，150 个文件路径和内容全部相同。
- 在独立源码目录验证旧版。macOS arm64、Node 26.0.0、Playwright 1.65.2、Chromium，`npm run check` 通过，`npm test` 118 项通过。原有 History 和 Hash 选路、编辑保护、模板迁移、三态创建、角色会话及台账继续复用。
- 本版同一平台的两组指定回归分别通过 23 项和 21 项，类型检查通过，全量 160 项通过。按测试文件、分组和名称比对，保留全部 118 个原测试。单 worker、零重试，无跳过、失败或不稳定项。详见[脱敏计数和检查点状态](evidence/observations.json)。
- [七个模块](module-matrix.md)均为 v1 模板，`dataFile` 与原工作簿一致。保留 `profile-delivery`、`filing-flow` 两个场景。逐模块执行 `template check`、`cases`，逐用例执行 `validate`、Fill 与 Seed 预览。17 条都能校验和填写预览，14 条通过造数预检。`PROFILE_LITERAL`、`PROFILE_LITERAL_SLASH` 与 `DELIVERY_COUNTRY_ONLY` 是缺少提交必填项的草稿，按预期退出 1。预览不代表页面或业务验收。

## G0 至 G6 的验收依据

| 阶段 | 基线缺口和本版行为 | 正反例及可复核断言 |
| --- | --- | --- |
| G0 | 先隔离注册和样例，再检查多系统选择 | A01、A17。只复制测试需要的合成样例，临时项目不读取本机默认系统或认证。用 [测试辅助](../../../tests/support/project.ts) 在操作点计数。 |
| G1 | 同路径用参数分流，操作前复核当前对象 | A02。外层和 Hash 内层按键选值，缺失、冲突、歧义或切换记录即停止。 |
| G2 | 明确只读意图，按位置说明遗漏，区分动态适用性 | A03–A06。工作簿实际回读、原文件字节和页面副作用分别断言。 |
| G3 | 按复合标识与业务行号保护局部输入 | A07–A10。覆盖多级、同行、整表和循环依赖，意外联动后不再写下一字段。 |
| G4 | 离线准备、创建前查证、创建事实与验收结果各自记录 | A11、A12、A14。先证明是否允许新建，再决定是否交接。 |
| G5 | 本机占用、不可覆盖的发送意图、附件归属及独立验收 | A13、A15、A16。回执丢失和读取异常只查询原记录。 |
| G6 | 脚手架、能力矩阵、中文说明及技能示例随契约回归 | A01、A17。第二个同路径页面只改适配与静态注册，复用原有 CLI、工作簿解析和会话生命周期。 |

## 需求到测试

| 编号 | 实际观察 | 测试入口 |
| --- | --- | --- |
| A01 | 单系统可推导，显式选择和有效默认值可用。多系统无默认值或默认项错误时拒绝，未触发导航。无默认表仍可传 `--data`。 | [独立注册](../../../tests/scaffold.spec.ts) · [环境](../../../tests/environment.spec.ts) |
| A02 | History 与 Hash 均能命中。内层空值不回退，重复冲突、前缀排除、参数不符、错子表和换记录均阻止写入。禁止来源在连接 CDP 前即被拒绝。附着场景中途换身份也停止，原浏览器保留。 | [参数与脱敏](../../../tests/hash-route.spec.ts) · [来源](../../../tests/v11-safety-routing.spec.ts) · [跨步](../../../tests/scenario.spec.ts) · [托管](../../../tests/seed-lifecycle.spec.ts) |
| A03 | 只读样例累计读值 3 次，页面导航、编辑、文件选择和提交均为 0。要求取锁、就绪中换人、读后登录失效、换页与并发追加均未覆盖目标。 | [采值](../../../tests/capture.spec.ts) · [附着](../../../tests/browser-attach.spec.ts) |
| A04 | 省略 `data.contact`、`items[2].note`、`members[5].attachment` 三处。回读仅各有一条明细，保留第 7 行的 0、第 5 行的 false 和主表前导零文本。 | [遗漏断言](../../../tests/capture.spec.ts) · [台账和诊断包](../../../tests/run-redaction.spec.ts) |
| A05 | 旧表按键迁移，新列留空，退役值进入说明，跨目录后附件仍指向原文件。已有输出、硬链接和符号链接均不覆盖原件。 | [模板](../../../tests/template.spec.ts) · [CLI](../../../tests/phase-cli.spec.ts) |
| A06 | 草稿可填，静态与动态必填在 Seed 合并报告。缺键、停用、角色不可见和读取失败有不同处理。绝对或相对路径预检均保留 `data / 第 4 行 / employee_code` 等 5 个问题位置。 | [条件校验](../../../tests/workbook-conditional-details.spec.ts) · [适用性](../../../tests/support/conditional-field.ts) · [错误脱敏](../../../tests/run-redaction.spec.ts) |
| A07 | `0` 和 `false` 均为已有值。空白、`__CLEAR__` 与转义文本分别保留为跳过、清空和字面文本，禁止清空时拒绝。 | [字段契约](../../../tests/workbook.spec.ts) · [明细补空](../../../tests/workbook-details-fill.spec.ts) |
| A08 | 城市为空且末级配送点有值时保护地区。A/001 已有附件，B/001 无附件，只有 B 行类别被改动。整表与循环依赖能终止，纯行号占位不算数据。 | [联动](../../../tests/workbook-details-fill.spec.ts) |
| A09 | 交换或重复行号、重复完整标识、缺列或改第二列时，首次写入计数为 0。填写中定位行消失、旁行换标识或整表失去读值时，下一次明细写入为 0。 | [定位与中断](../../../tests/workbook-details-fill.spec.ts) |
| A10 | 已验证、失败与剩余输入按表、业务行号和字段区分。`--only` 建议排除定位列和已验证主字段。只剩明细时提供逐行清单。私有路由使用 `--url-clip`。 | [恢复](../../../tests/workbook-details-fill.spec.ts) · [主表](../../../tests/v11-ux.spec.ts) · [私有路由](../../../tests/hash-route.spec.ts) |
| A11 | 仅 Fill 模块或覆写非法时不调用预检。可预检模块离线运行未创建私有目录，无业务请求、页面写入或发送意图。 | [预检顺序](../../../tests/seed-lifecycle.spec.ts) · [实际计数](../../../tests/recovery-flow.spec.ts) |
| A12 | 创建前钩子模拟 5 种返回，均绕开新建、编辑和提交，5 次清理均执行。另用本地服务核对创建编号、跨模块关联和明确拒绝。 | [生命周期](../../../tests/seed-lifecycle.spec.ts) · [业务读回](../../../tests/request-flow.spec.ts) · [多步 CLI](../../../tests/workflows-cli.spec.ts) |
| A13 | 正常与 7 种故障逐一重启。每组累计只发 1 次创建请求，查无、延迟、多条、失效、身份变化与编号冲突均不触发重发。 | [本地故障](../../../tests/recovery-flow.spec.ts) · [发送保护](../../../tests/checkpoint.spec.ts) |
| A14 | 已创建但验收失败保留编号及差异，退出 1，拒绝批量后续、场景后续、复制和清理。场景捕获异常也不能变成成功。旧记录缺验收位仍可查看。 | [结果与台账](../../../tests/seed-lifecycle.spec.ts) · [剪贴板](../../../tests/clipboard-cli.spec.ts) · [场景](../../../tests/scenario.spec.ts) |
| A15 | 跨进程同目标互斥，跨日复用原时间和运行号。改身份、时区、模板、动作上限、材料或编号会停止。占用不明、损坏或落盘冲突时不发送。 | [检查点与附件](../../../tests/checkpoint.spec.ts) |
| A16 | 有效行 2 条，数量 2 + 3 = 5，停用行 8 不计入。读回 13 判差异，缺预期或仅对结构判证据不足。原值使用同报告内稳定别名，字符串 `"false"` 不授权公开。 | [报告与反例](../../../tests/verification.spec.ts) |
| A17 | 两份同路径样板通过类型检查，稀疏行 7、2 逆序读取时保留人工值，按原行号复采。生成场景以 Fill 开始，旧注册和导入可用。技能数据走真实引擎，命令仅执行固定预览参数。 | [脚手架](../../../tests/scaffold.spec.ts) · [能力矩阵](../../../tests/capabilities.spec.ts) · [三个技能](../../../tests/skills.spec.ts) |

## 创建与恢复实测

[测试适配器](../../../tests/support/recoverable-profile.ts)只访问回环演示服务。先预检，再实际执行、换工作簿文件名并重启。代理在收到新建页请求、创建 POST、只读查询时计数，浏览器在 DOM 的 input 事件处计数。每组都只有 1 次新建导航、7 次输入事件、1 次创建 POST。后续核对没有新增导航、编辑或提交。验证测试自身直接查询演示服务的断言不计入代理请求。

下面的检查点列记录最远持久化阶段。`intent` 已有发送意图，`receipt` 已有回执，`complete` 已独立核实。表中退出码依次为首次实际运行和最后一次只读恢复。完整返回序列和检查点文件名见[观察记录](evidence/observations.json)。

| 场景 | 退出码 | 累计查询 | 首次 → 最终 | 判断依据 |
| --- | --- | --- | --- | --- |
| 正常 | 0 → 0 | 5 | complete → complete | 重启先重新查证已确认的记录 |
| 回执丢失 | 2 → 0 | 7 | intent → complete | 移除本次合成普通台账后仍按原键查证。模拟索引延迟、多条命中、401 和身份变化时分别保持 2，最后唯一命中才确认 |
| 服务端已写入后页面关闭 | 2 → 0 | 3 | receipt → complete | 本次关闭时回执已落盘，下一次仍须读回同一条记录 |
| 超时 | 2 → 0 | 3 | intent → complete | 只读查到原对象和内容 |
| 网关错误 | 2 → 2 | 2 | intent → intent | 没有可信结果，保留未决 |
| 307 重定向 | 2 → 2 | 2 | intent → intent | 禁止跟随重定向重发 |
| 编号矛盾 | 2 → 2 | 3 | receipt → receipt | 真实编号与收到的回执冲突，禁止交接 |
| 创建后读回字段差异 | 1 → 0 | 5 | receipt → complete | 首次 `created` 且 `verified: false`。解除读回故障后，重新核实原编号及全部预期才通过 |

附件另用实际浏览器文件选择和内存绑定表。对照本地字节、页面已选字节和模拟接收结果。上传 1 次，保存 1 次，重启共查询 2 次。保存中断后停在 `intent`，没有再次上传或保存。空回执、过期引用或缺内容依据判证据不足，错行或同名异内容不能通过。

### 独立报告

| 读回与证据 | JSON | Markdown |
| --- | --- | --- |
| 有效行数 2，数量 5 | [PASS](evidence/PASS.json) | [通过](evidence/PASS.md) |
| 预期 5，实际 13 | [FAIL](evidence/FAIL.json) | [差异](evidence/FAIL.md) |
| 缺少可推导的预期 | [INCOMPLETE](evidence/INCOMPLETE.json) | [证据不足](evidence/INCOMPLETE.md) |

合成输入来自临时 Excel，读回来自单独保存的结果。报告从同一份结论生成。另见[别名与阶段适用性](evidence/aliases.md)。仅收录经筛选的合成计数、状态、字段位置和报告。原始日志、账号、检查点、材料、截图及 trace 均不随报告发布。

## 本地复现

在干净的本版源码目录安装锁定依赖和 Chromium。只需本机演示系统，Playwright 自行启动测试服务，端口冲突可设置 `PAGESEED_TEST_PORT`。前六条 CLI 示例只检查数据或预览。

```bash
npm ci
npx playwright install chromium

npm run ps -- list --system demo --json
npm run ps -- template check --system demo --module profile --data data/demo/profile.xlsx
npm run ps -- cases --system demo --env local --module profile --json
npm run ps -- validate --system demo --env local --module profile --case PROFILE_001 --json
npm run ps -- fill --system demo --env local --module profile --case PROFILE_001 --only allowance,active --dry-run --json
npm run ps -- seed --system demo --env local --module profile --case PROFILE_001 --dry-run --json
```

负例可将最后一条的用例换为 `PROFILE_LITERAL`，应退出 1 并提示工作表、行和缺少的字段。其他用例通过 `cases` 获取启用标识，逐条执行 `validate --case`。仅对 `seed: true` 的模块做独立 Seed 预检。

```bash
npm test -- tests/hash-route.spec.ts tests/capture.spec.ts tests/workbook-details-fill.spec.ts
npm test -- tests/scenario.spec.ts tests/request-flow.spec.ts tests/phase-cli.spec.ts
npm test -- tests/checkpoint.spec.ts tests/recovery-flow.spec.ts tests/verification.spec.ts tests/seed-lifecycle.spec.ts
npm test -- tests/scaffold.spec.ts tests/capabilities.spec.ts tests/skills.spec.ts
npm run check
npm test
```

首组覆盖只读采值与复杂明细，第二组检查档案到配送的真实编号和角色隔离，第三组重放中断与读回故障，第四组在临时工程复核接入步骤。测试结果默认在 `output/playwright/test-results-report.json`，测试附件中有 `read-only`、`binding`、`recovery` 和各验收报告。运行 `node tests/support/module-matrix.ts` 可复核模块清单。

## 升级与回退

- 既有命令及工作簿保持可用。旧的 `matchesPageUrl(value, patterns)` 与单参数 `assertReady(page)` 可以继续调用。新模块按需声明 `urlQuery`、`readIdentity`、`contextFields`、`detailContextFields` 和 `fillEffects`。同路径的显式模块仍检查参数。采值保持 `omittedSensitive` 并按需增加 `omittedFields`。
- 需要保护的适配器应支持稀疏的单字段输入和读回，定位字段只用于核对。旧多明细模块没有声明逐项保护时，保留原来的整次调用，模块仍须自行检查每个实际写入。采值意图和副作用约束要通过各页面的行为测试验证。
- `prepareSeed`、`beforeSubmit`、`dispose`、检查点和独立验收按模块选用。内置模块继续按旧契约读回创建事实。`created` 无验收位返回 0，台账显示未声明。要求验收的下游检查 `verified === true`。`created` 且验收失败和 `rejected` 返回 1，`unknown` 返回 2。已创建但验收失败和未决结果均停止后续步骤，不保存本次快捷复跑。参见[日常使用](../../daily-use.md)和[适配指南](../../internal-adapter.md)。
- 先停止发起新动作，保护 `.pageseed-checkpoints/`、未决台账及获准的本机证据，核对原目标。需要回退时可在独立干净分支执行 `git revert --no-commit v1.2.2..v1.3.0`，检查差异、保留私有目录的忽略规则并回归后再提交。回退代码不会撤销已经发生的业务操作。旧版不认识新验收位和检查点，不能用旧版清理或重试未决操作。

**验证边界**　仅使用合成数据和本机 Chromium。未连接真实业务系统，未验证真实 SSO/MFA、Windows、办公软件交互、服务端材料转换及多主机幂等。检查点依赖可信的本地文件系统和各执行者共同使用的稳定目录。页面身份、允许动作、查重键和独立验收来源仍需由接入方确认。

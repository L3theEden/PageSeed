# 开发与内部系统接入指南

先准备已授权测试环境的入口、可访问的 macOS 执行机、测试角色与登录方式、两个页面及脱敏数据。确认编号和日期的类型、枚举及联动、实际业务 ID 与回读条件，还有自动保存、通知、审批等提交副作用。写入和负向场景使用允许操作的测试数据。

## 配置与会话

将 `config/environments.example.json` 复制为受 Git 忽略的 `config/environments.local.json`。未显式传 `--config` 时，系统会按环境把本机文件叠加到基线。`--config <文件>` 单独读取该文件。URL 和业务时区为必需项。

| 配置 | 用途 |
| --- | --- |
| `baseUrl`、`timeZone`、`role` | 目标实例、业务时区、已授权角色引用。角色名称不控制服务端权限。 |
| `allowedOrigins`、`blockedOrigins` | 附着授权来源按协议、主机和端口填写。`baseUrl` 的来源自动加入允许列表。全局 `_defaults.blockedOrigins` 与环境拒绝项累加，显式 `--config` 也继承项目全局拒绝项。拒绝优先。 |
| `loginUrl`、`loginCheckUrl`、`loginDetection` | 登录入口、验证会话的受保护页面，以及登录 URL 前缀或页面标识。用于 `ps login` 和失效提示。 |
| `manualLogin`、`storageState` | 可为每次运行启用人工登录。默认保存位置是 `.auth/<系统>/<环境>.json`，CLI 保存并校验后，下一次运行会自动读取。认证状态只保存在本机。 |
| `timeoutMs`、`navigationTimeoutMs`、`slowMo` | 托管页面操作、打开页面和观察节奏。模块可给某些业务控件定义有限等待。 |
| `channel`、`proxy`、`ignoreHTTPSErrors` | 托管会话可选本机 Chrome/Edge、环境代理、已授权测试证书例外。附着会话沿用浏览器本身的网络设置。 |
| `cdpUrl` | 本机回环调试端点，附着时可省略显式的 `--cdp`。 |

在真实测试机实测 VPN、企业证书、代理、SSO/MFA 和角色隔离。会话保存后先验证回放。不同身份应使用不同环境或隔离浏览器，检查 sessionStorage、设备绑定及退出登录对复用的影响。

## 模块开发

```bash
npm run ps -- scaffold system internal
npm run ps -- scaffold module internal basic
npm run ps -- template init --system internal --module basic --out data/internal/basic.local.xlsx
npm run ps -- template check --system internal --module basic --data data/internal/basic.local.xlsx
npm run ps -- doctor --system internal --env uat
npm run ps -- validate --system internal --env uat --module basic --data data/internal/basic.local.xlsx --case EXAMPLE_001
```

脚手架创建系统说明、模块、工作簿和测试骨架，输出显式注册所需的导入和映射。完成注册后再执行模板与诊断命令。样板中的 URL、就绪标记、字段和定位器需要替换为已核对的页面事实。

每个模块通过 `schema.ts` 定义字段和版本，`open` 完成托管导航，`assertReady` 只核验当前页面。附着 Fill 会跳过 `open`，因此检查须能独立判定已就绪。提供 `readValues` 即可记录填前填后对照，明细在 `items` 中用数值 `line_no` 关联显示。局部操作保留未提供字段和未指定明细，页面联动要如实上报。用 `sensitive: true` 声明任何应脱敏的输入。

`urlPatterns` 使用精确路径、单段 `*` 或末尾 `/**` 用于按网址自动选路。使用 `readValues` 支持主表覆盖保护和采值。声明 `fillEffects` 可以保护父字段变更会清空的已有联动值。适配器通过 `fieldLocator` 提供控件高亮定位，用 `Progress` 的 `started` 和 `verified` 字段事件报告可可靠续填的进度，用 `readValidationErrors` 返回该表单的可见校验提示。格式化输入可用 `textValue` 的可选归一化回调。

Seed 只实现明确授权的提交路径，提交前记录可以查原单的键。用业务 ID 和实际结果区分成功、拒绝及待确认。需要组合多个模块时在 TypeScript 中显式注册场景。原始工作簿值和场景断言由各自维护人管理。

## 真实试点与交接

本地验证说明见 [本地里程碑验收](local-milestones.md)。真实试点启动后，按 [日常使用指南](daily-use.md) 由一位非开发者在干净的 macOS 环境独立复现，记录安装、登录、Excel 修改、普通及复杂页面、提交、回读、正负向断言和耗时。维护实验分别记录页面改动、模块修复与回归结果。运行结果保存到本地后，先检查业务数据与凭证再共享。

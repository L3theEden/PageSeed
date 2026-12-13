(() => {
  'use strict';

  /* ========================================================================
     1. Workbench Interactive Data (4 Core Workflows)
     ======================================================================== */
  const WORKBENCH_MODES = {
    fill: {
      meta: 'R1 · 原位补填不提交 · 保留原窗口交人工核对',
      leftTitle: 'Excel 工作簿数据源',
      leftSub: 'data/demo/profile.xlsx',
      leftType: 'table',
      headers: ['case_id', 'employee_code', 'active'],
      rows: [
        { focus: false, cells: ['PROFILE_001', '000271', 'FALSE'] },
        { focus: true, cells: ['PROFILE_002', '000528', 'TRUE'] },
      ],
      tabs: ['data', 'help'],
      activeTab: 'data',
      centerTitle: '纯 CLI 确定性执行',
      centerSub: 'pageseed fill',
      cmd: 'pageseed fill --url http://127.0.0.1:4173/profile/new#/profile/new --case PROFILE_002 --only-empty',
      steps: [
        { label: 'urlPatterns 路由匹配', detail: '识别 demo / local / profile，复核实际标签页' },
        { label: 'allowedOrigins 域护栏通过', detail: '拒绝优先，重定向后再次核对目标来源' },
        { label: '覆盖保护写入控件', detail: '跳过已有手填内容与数值 0，仅补填缺失字段并复验实值' },
        { label: '脱敏落盘并保留窗口', detail: 'run.json 权限 0600，敏感列脱敏，交由人工检查后提交' },
      ],
      rightTitle: '已登录目标浏览器',
      rightSub: 'CDP 附着原标签页',
      url: 'http://127.0.0.1:4173/profile/new#/profile/new',
      fields: [
        { label: '工号（前导零文本）', value: '000528', state: 'filled' },
        { label: '姓名（已手填，--only-empty 保留）', value: '原手工编辑姓名', state: 'preserved' },
        { label: '入职日期（工作簿纯日期）', value: '2026-12-11', state: 'filled' },
      ],
      toast: '页内临时浮层（4 秒自动淡出，不展示敏感值）：已填 2 项，跳过 1 项（已有值），页面保留供人工核对。',
    },
    capture: {
      meta: 'R0 · 只读当前页面，采集到本机工作簿',
      leftTitle: '反采生成的标准工作簿',
      leftSub: 'output/captured.xlsx',
      leftType: 'table',
      headers: ['case_id', 'priority', 'instructions'],
      rows: [
        { focus: true, cells: ['CAPTURED_001', 'NORMAL', '[跳过敏感字段]'] },
      ],
      tabs: ['data', 'items', 'help'],
      activeTab: 'data',
      centerTitle: '反向采值与契约校验',
      centerSub: 'pageseed capture',
      cmd: 'pageseed capture --url http://127.0.0.1:4173/order/new --case CAPTURED_001 --out output/captured.xlsx',
      steps: [
        { label: '附着当前手填标签页', detail: '复用浏览器当前页面状态，不触发刷新与提交' },
        { label: 'readValues 读取主表与明细', detail: '同步采集主表字段、默认 items 及具名 details 子表' },
        { label: '自动过滤 sensitive 字段', detail: '敏感字段不写入导出的 Excel，防止机密数据外泄' },
        { label: '生成带下拉约束的 .xlsx', detail: '自动附带 help 说明页、文本前导零格式与枚举校验' },
      ],
      rightTitle: '业务人员手填表单',
      rightSub: '只读回采源页面',
      url: 'http://127.0.0.1:4173/order/new',
      fields: [
        { label: '优先级', value: '普通', state: 'filled' },
        { label: '明细行号', value: '1、3', state: 'filled' },
        { label: '申请说明（sensitive: true）', value: '页面保留原值，采值自动跳过', state: 'preserved' },
      ],
      toast: '采值完成。核查 omittedSensitive、omittedFields 和写入行数，补齐缺项后再逐例校验。',
    },
    seed: {
      meta: 'R2 · 正式执行示意，示例命令仅预检',
      leftTitle: '多章节申报工作簿组',
      leftSub: 'data/demo/filing-*.xlsx',
      leftType: 'table',
      headers: ['step', 'env', 'module'],
      rows: [
        { focus: false, cells: ['1', 'creator', 'filing-create'] },
        { focus: false, cells: ['2', 'admin', 'filing-admin'] },
        { focus: true, cells: ['3', 'dept_a', 'filing-section-a'] },
      ],
      tabs: ['data', 'members', 'attachments'],
      activeTab: 'members',
      centerTitle: 'Scenario 多角色编排',
      centerSub: 'pageseed seed --scenario',
      cmd: 'pageseed seed --system demo --env local --scenario filing-flow --param sections=a --dry-run --json',
      steps: [
        { label: '按 env 池隔离并复用角色会话', detail: 'creator / admin / dept_a 独立 BrowserContext 与 Cookie' },
        { label: '透传上一步真实 businessId', detail: '核对前一步的退出码、创建事实和验收要求后再传递编号' },
        { label: '条件跳题与多具名 details 校验', detail: 'validateCase 离线拦截联动漏填，支持同源 iframe 控件' },
        { label: '真实读回三态与台账串联', detail: '创建后验收失败返回 1，结果未知返回 2，均停止交接' },
      ],
      rightTitle: '多章节申报业务回执',
      rightSub: '只读接口读回确认',
      url: 'https://uat.example.invalid/filings/FIL-2026-0842/section-a',
      fields: [
        { label: '申报单号（Step 1 透传）', value: 'FIL-2026-0842', state: 'filled' },
        { label: '启用章节（Admin 读回驱动）', value: 'section-a（section-b 已关闭）', state: 'filled' },
        { label: '最终对账状态', value: 'created · 3 / 3 步骤完成', state: 'filled' },
      ],
      toast: '可用 pageseed runs --scenario-run <id> 按 stepIndex 升序回查整条场景链路与脱敏台账。',
    },
    probe: {
      meta: 'R0 · 只读结构探针 · 同源 iframe 递归与联动差异',
      leftTitle: '结构基线与联动差异',
      leftSub: 'probe --save / --diff',
      leftType: 'table',
      headers: ['变更', '控件标识', '帧路径'],
      rows: [
        { focus: true, cells: ['+ 新增', 'followup_reason', 'frame[0]'] },
        { focus: true, cells: ['~ 变更', 'risk_level (+2)', 'top'] },
        { focus: false, cells: ['! 跳过', 'cross-origin', 'iframe'] },
      ],
      tabs: ['controls', 'frames', 'diff'],
      activeTab: 'diff',
      centerTitle: '零值只读探针扫描',
      centerSub: 'pageseed probe',
      cmd: 'pageseed probe --url https://uat.example.invalid/#/filing/a --diff output/before.json --json',
      steps: [
        { label: '未注册模块前即可使用', detail: '仅校验环境来源护栏，精确附着目标标签页' },
        { label: '递归扫描同源 iframe', detail: '输出 framePath 定位层级，跨域 iframe 仅记录跳过标记' },
        { label: '零业务值原则', detail: '绝不读取当前输入框实值与校验文案，保护现场敏感数据' },
        { label: '自动生成路由与 diff 报告', detail: '保留 #/ 结构并将动态段替换为通配符，精准发现条件新题' },
      ],
      rightTitle: '目标陌生表单结构',
      rightSub: '触发选择题联动后',
      url: 'https://uat.example.invalid/#/filing/*/section-a',
      fields: [
        { label: '是否涉及跨境传输（触发项）', value: '是（手工切换触发联动）', state: 'preserved' },
        { label: '补充说明（同源 iframe 内新增必填）', value: 'probe --diff 已捕获', state: 'filled' },
        { label: '推荐 urlPatterns', value: '/#/filing/*/section-a', state: 'filled' },
      ],
      toast: '探针结果可直接交给开发者或 Coding Agent，配合 pageseed scaffold 快速产出 schema.ts 与 page.ts。',
    },
  };

  /* ========================================================================
     2. Layered Architecture Data (L0 - L3)
     ======================================================================== */
  const LAYERS = {
    l0: {
      title: 'L0 引擎内核层：系统无关的确定性底座',
      desc: '沉淀所有跨系统通用的底层能力，包括纯 CLI 命令分发、Excel 工作簿解析与条件校验、模板生成与升级、CDP 附着、域名护栏、Hash/History 路由匹配、脱敏、运行台账、Scenario 编排器、脚手架与企业控件原语。',
      boundary: '严格禁止写入任何特定业务系统的 URL、业务字段名或公司内部逻辑。所有系统适配层统一经由 src/core/index.ts 稳定公共入口调用 L0 能力。',
      paths: [
        { path: 'src/cli.ts · src/cli/', desc: '纯 CLI 入口、参数解析、目标路由反推与 11 组子命令实现' },
        { path: 'src/core/index.ts', desc: 'L0 稳定公共入口，集中导出契约、路由、Scenario 与全部表单控件原语' },
        { path: 'src/core/workbook.ts · template.ts', desc: 'WorkbookSchema 强类型解析、validateCase、details 多明细与模板无损升级' },
        { path: 'src/core/controls/', desc: 'Portal 下拉、级联、单选/复选组、文件上传、富文本、日历与 iframe 原语' },
      ],
    },
    l1: {
      title: 'L1 系统适配层：按系统隔离，与内置靶场严格分界',
      desc: '存放每个真实业务系统的强类型页面模块、跨模块多角色场景以及脱敏环境基线。内部进一步区分 L1-Ref（内置靶场）、L1-Pilot（脚手架新建试点系统）与 L1-Prod（成熟业务系统）。',
      boundary: 'demo/ 与 src/systems/demo/ 仅用于离线演示与引擎自测回归，严禁写入任何真实业务字段。新系统必须用 ps scaffold 独立创建并静态注册。',
      paths: [
        { path: 'src/systems/<system>/modules/', desc: '每个表单独立目录：schema.ts、page.ts 与模块 README.md' },
        { path: 'src/systems/<system>/scenarios/', desc: '多步骤、多角色动态流程编排，由 ps scaffold scenario 生成' },
        { path: 'src/systems/scaffolded-registry.ts', desc: '脚手架自动维护的双数组静态注册表（模块 + 场景），再由 registry.ts 合并' },
        { path: 'demo/ · src/systems/demo/', desc: 'L1-Ref 零外部依赖本地靶场，含 profile、delivery、order 与 filing-flow' },
      ],
    },
    l2: {
      title: 'L2 数据与运行态：业务数据、本机配置与执行证据',
      desc: '实现代码与数据彻底分离。业务与 QA 在 Excel 中维护数据；环境实例差异、登录凭据与单次运行台账均隔离在本机目录中。',
      boundary: 'config/*.local.json、data/*.local.xlsx、.auth/ 与 output/ 已列入 .gitignore，严禁提交公共仓库；分享诊断包前必须人工复核脱敏情况。',
      paths: [
        { path: 'data/<system>/<module>.xlsx', desc: '按系统分目录存放业务工作簿（内置样例统一位于 data/demo/）' },
        { path: 'config/environments.local.json', desc: '本机环境实例覆写，自动叠加到基线且全局 blockedOrigins 始终累加' },
        { path: '.auth/<system>/<env>.json', desc: 'ps login 托管保存的浏览器会话状态，默认 0600 最小权限' },
        { path: 'output/runs/<run_id>/', desc: '单次执行的脱敏 run.json 台账、失败截图、Trace 与导出诊断包' },
      ],
    },
    l3: {
      title: 'L3 文档、回归套件与项目 Agent Skills',
      desc: 'docs/ 说明日常使用与接入方法，docs/archive/ 保存各版本的验收证据。tests/ 使用单 worker 和零重试。三个项目技能分别指导页面接入、工作簿维护与引擎开发。',
      boundary: '修改任何系统模块前先读取根目录 AGENTS.md、系统级 AGENTS.md 与对应模块 README，改动后必须执行 npm run check 与 npm test。',
      paths: [
        { path: 'docs/product-definition.md · daily-use.md · internal-adapter.md', desc: '面向产品、业务 QA 与接入开发者的核心权威主文档' },
        { path: 'docs/archive/', desc: '历史路线图、早期规格与 Wave 1 至 Wave 5 本地验收记录归档' },
        { path: 'tests/*.spec.ts', desc: '覆盖内核契约、路由、脱敏、探针、脚手架、恢复与多角色场景的回归测试' },
        { path: '.agents/skills/', desc: 'pageseed-onboarding、pageseed-workbook 与 pageseed-dev 三套项目技能' },
      ],
    },
  };

  /* ========================================================================
     3. Onboarding Maturity Levels (Level 1 - Level 3)
     ======================================================================== */
  const MATURITY_LEVELS = {
    level1: {
      title: 'Level 1 附着填表级（当天可用）',
      desc: '优先打通高频原位补填能力：用户在已登录的 Chrome/Edge 打开内部表单，直接用 pageseed fill --url 补全字段，完成后保留窗口由人工复核提交。',
      items: [
        '在 <code>schema.ts</code> 中通过 <code>defineWorkbookSchema</code> 声明主表字段、枚举别名与明细结构。',
        '在 <code>page.ts</code> 配置 <code>urlPatterns</code>，同路径子表可补充 <code>urlQuery</code>。',
        '实现 <code>assertReady(page, intent)</code>，按需声明 <code>readIdentity</code>。采值只读、不取锁。',
        '复用 <code>src/core/index.ts</code> 控件原语完成 <code>fill()</code> 与 <code>readValues()</code>，支持 <code>--only-empty</code> 防覆盖。',
      ],
      filename: 'src/systems/pilot/modules/intake/page.ts',
      code: `import {
  navigate, textValue, unique, type PageModule,
} from '../../../../core/index.ts';
import { intakeSchema } from './schema.ts';

export const intakeModule: PageModule<typeof intakeSchema> = {
  schema: intakeSchema,
  dataFile: 'data/pilot/intake.xlsx',
  urlPatterns: ['/#/portal/intake/new', '/#/portal/intake/*/edit'],
  autoSaveNotice: '表单不自动提交，填写完成后请人工复核保存',
  async open(page, env) {
    await navigate(page, new URL('/#/portal/intake/new', env.baseUrl).href, env);
  },
  async assertReady(page) {
    const title = await unique(page.getByRole('heading', { name: '申请登记' }));
    await title.waitFor({ state: 'visible' });
  },
  async fill(page, data, progress) {
    if (data.values.code !== undefined) {
      progress('intake.fill.code', undefined, { field: 'code', stage: 'started' });
      await textValue(page.getByTestId('code'), data.values.code);
      progress('intake.fill.code', undefined, { field: 'code', stage: 'verified' });
    }
  },
  async readValues(page) {
    return { code: await page.getByTestId('code').inputValue() };
  },
};`,
    },
    level2: {
      title: 'Level 2 契约采值与安全级（团队自助）',
      desc: '补齐条件跳题校验、多具名明细、反向采值、局部断点续填与全链路敏感字段脱敏，让业务与 QA 能够独立维护规范工作簿。',
      items: [
        '在 <code>schema.ts</code> 声明 <code>sensitive: true</code> 与 <code>validateCase</code> 条件校验，离线精确指出冲突行号。',
        '配置具名 <code>details</code> 多子表，支持同一表单内多个动态明细区域独立维护。',
        '实现 4 参数 <code>fieldLocator(page, field, lineNo, detail)</code> 与 <code>fillEffects</code>，保障精确高亮与级联保护。',
        '实现 <code>readValidationErrors(page)</code> 扫描页面红字，并通过 <code>ps capture</code> 验证手填反采闭环。',
      ],
      filename: 'src/systems/pilot/modules/intake/schema.ts',
      code: `import { defineWorkbookSchema } from '../../../../core/index.ts';

export const intakeSchema = defineWorkbookSchema({
  moduleId: 'intake',
  version: 1,
  fields: {
    code: { kind: 'text', label: '申请编号', requiredForSeed: true },
    need_review: { kind: 'enum', label: '是否需合规复核', options: [{ code: 'yes' }, { code: 'no' }] },
    review_note: { kind: 'text', label: '复核说明' },
    id_number: { kind: 'text', label: '证件号', sensitive: true },
  },
  details: {
    attachments: {
      fields: {
        doc_title: { kind: 'text', label: '附件名称', requiredForSeed: true },
        doc_file: { kind: 'file', label: '本地文件路径' },
      },
    },
  },
}, (row, { mode }) => {
  if (mode === 'seed' && row.values.need_review === 'yes' && !row.values.review_note) {
    return [{ field: 'review_note', message: '选择合规复核时必须填写复核说明' }];
  }
  return [];
});`,
    },
    level3: {
      title: 'Level 3 造数与回归级（多步自动化）',
      desc: '仅在确认写入副作用与只读查询路径后启用。实现托管导航、确定性 Seed 读回、多角色 Scenario 编排与独立上下文 Playwright 回归。',
      items: [
        '实现 <code>open(page, env, params)</code> 支持按 <code>params</code> 动态打开特定单据页面。',
        '实现 <code>seed(page, row, progress)</code> 提交并按业务 ID 真实读回，严格区分 <code>created</code>、<code>rejected</code> 与 <code>unknown</code>。',
        '运行 <code>ps scaffold scenario &lt;system&gt; &lt;name&gt;</code> 编排跨步骤多角色流程，同角色复用页面、跨 <code>env</code> 隔离会话。',
        '补齐 <code>tests/&lt;system&gt;-*.spec.ts</code>，在单 worker 零重试基线下断言真实业务状态。',
      ],
      filename: 'src/systems/pilot/scenarios/intake-flow.ts',
      code: `import type { Scenario } from '../../../core/index.ts';

export const scenario: Scenario = async (ctx) => {
  const created = await ctx.step({
    module: 'intake',
    caseId: ctx.caseId ?? 'EXAMPLE_001',
    overrides: ctx.overrides,
    params: ctx.params,
  });
  if (created.exitCode || ctx.dryRun || ctx.mode === 'fill') return created.exitCode;
  // 本示例要求上游独立验收通过。
  if (created.outcome?.status !== 'created' || created.outcome.verified !== true) return 1;

  const businessId = created.outcome.businessId;
  // 切换审批角色 env，隔离 Cookie 与存储态并透传单号
  const reviewed = await ctx.seed({
    module: 'review',
    env: 'approver',
    caseId: 'REVIEW_001',
    params: { intakeId: businessId },
  });
  return reviewed.exitCode;
};`,
    },
  };

  /* ========================================================================
     4. Complete Repository Directory Map
     ======================================================================== */
  const DIRECTORIES = [
    {
      id: 'cli',
      path: 'src/cli.ts & src/cli/',
      layer: 'L0',
      layerName: 'L0 引擎内核',
      summary: '纯 CLI 入口与命令分发层，负责解析参数、根据 --url 自动选路并路由至各个子命令处理器。',
      files: [
        { name: 'src/cli.ts', desc: '可执行命令 pageseed 的总入口，注册 17 个顶层子命令并统一 JSON/文本错误处理' },
        { name: 'src/cli/args.ts', desc: '参数解析器、帮助文本生成与输入合法性检查' },
        { name: 'src/cli/target.ts', desc: '解析 --system / --env / --module 与 --url 自动反推目标的统一路由调度' },
        { name: 'src/cli/commands/*.ts', desc: '11 组命令实现：browser、capture、fill、info、last、ledger、probe、scaffold、scenario、seed、template' },
      ],
      policy: '纳入版本控制。保持系统无关，严禁在 CLI 层硬编码任何具体业务系统逻辑。',
    },
    {
      id: 'core',
      path: 'src/core/',
      layer: 'L0',
      layerName: 'L0 引擎内核',
      summary: 'PageSeed 最核心的确定性引擎目录，涵盖数据契约、附着、域护栏、脱敏、台账、探针、脚手架与 Scenario 编排。',
      files: [
        { name: 'src/core/index.ts', desc: 'L0 稳定公共入口，所有系统适配模块统一从此文件导入类型与工具' },
        { name: 'src/core/workbook.ts · template.ts', desc: 'Excel 读取、类型校验、validateCase、details 多明细、占位符展开与模板升级' },
        { name: 'src/core/route.ts · origin-guard.ts', desc: 'History 与 #/ Hash 路由解析匹配、allowedOrigins/blockedOrigins 域防呆' },
        { name: 'src/core/attach.ts · session.ts', desc: 'CDP 附着已有普通/无痕标签页、托管浏览器登录态复用与生命周期管理' },
        { name: 'src/core/scenario.ts', desc: '多步骤、多角色 Scenario 运行引擎，管理 env 会话池、跨步脱敏与 unknown 熔断' },
        { name: 'src/core/probe.ts · probe-snapshot.ts', desc: '只读页面结构探针、同源 iframe 递归扫描与 --save / --diff 动态差异比较' },
        { name: 'src/core/redact.ts · ledger.ts', desc: '字段级敏感值脱敏、0600 权限台账、runs 场景筛选与诊断包导出' },
        { name: 'src/core/scaffold.ts', desc: '带并发锁与回滚机制的 system / module / scenario 脚手架生成器' },
      ],
      policy: '纳入版本控制。任何内核修改都需同步更新对应 tests/ 回归，且严禁引入业务系统耦合。',
    },
    {
      id: 'controls',
      path: 'src/core/controls/',
      layer: 'L0',
      layerName: 'L0 引擎内核',
      summary: '面向企业后台复杂前端框架的通用 Playwright 控件原语库，按定位、输入、选择与容器职责拆分。',
      files: [
        { name: 'form.ts', desc: '统一聚合导出并封装 drawerControl、dialogControl、switchTab、inFrame 与明细行操作' },
        { name: 'input.ts', desc: 'textValue、normalizeMoney、switchValue、checkboxGroupValue、radioGroupValue、fileValue、richTextValue、calendarDateValue' },
        { name: 'select.ts', desc: 'chooseAsync 异步下拉、choosePortalOption 弹层选项、chooseCascade 多级级联选择' },
        { name: 'locator.ts', desc: 'unique 唯一性严格定位守卫、waitForSettled 稳定态等待与 visibleAlerts 告警读取' },
      ],
      policy: '纳入版本控制。保持框架中立与薄原语风格，避免绑死某一家前端组件库的私有 DOM 结构。',
    },
    {
      id: 'systems',
      path: 'src/systems/',
      layer: 'L1',
      layerName: 'L1 系统适配与注册表',
      summary: '按系统名称隔离存放各业务的页面模块与多步场景，并通过显式静态注册表接入内核。',
      files: [
        { name: 'registry.ts', desc: '合并内置靶场模块与脚手架注册项的总入口，拒绝重复系统或模块注册' },
        { name: 'scaffolded-registry.ts', desc: '由 ps scaffold 自动维护的双数组静态注册表（scaffoldedModules 与 scaffoldedScenarios）' },
        { name: 'demo/', desc: 'L1-Ref 内置参考靶场适配，包含 profile、delivery、order 与 4 个 filing 申报模块及 filing-flow 场景' },
        { name: '<your-system>/', desc: '通过 ps scaffold system 创建的真实业务系统目录，含系统级 AGENTS.md、modules/ 与 scenarios/' },
      ],
      policy: '公共开源仓库仅保留脱敏 demo 样板；真实内部系统适配保留在公司私有仓库或内网分支。',
    },
    {
      id: 'demo',
      path: 'demo/',
      layer: 'L1',
      layerName: 'L1-Ref 内置参考靶场服务端',
      summary: '本地 Node HTTP 演示应用，提供合成表单与只读查询，供日常练习和回归测试使用。',
      files: [
        { name: 'server.ts', desc: '本地演示 HTTP 服务（默认 127.0.0.1:4173），内存态存储，进程退出自动清空' },
        { name: 'filings.ts · filings.js', desc: '多章节动态申报服务端与前端联动脚本，模拟条件跳题、附件上传、富文本、日历与同源 iframe' },
        { name: 'orders.ts', desc: '订单与动态明细行后端接口，支持提交校验、业务 ID 读回与异常模拟' },
        { name: 'demo.js · demo.css', desc: '基础员工档案、级联配送与 Portal 下拉前端交互实现' },
      ],
      policy: '纳入版本控制。仅用于引擎演示与回归验证，绝不写入任何真实内部系统的业务字段或接口。',
    },
    {
      id: 'config',
      path: 'config/',
      layer: 'L1',
      layerName: 'L1 / L2 环境配置',
      summary: '定义目标系统的环境地址、时区、角色引用、登录检测策略、CDP 端点以及域护栏黑白名单。',
      files: [
        { name: 'environments.json', desc: '仓库基线环境配置，仅包含本地靶场与脱敏默认项' },
        { name: 'environments.example.json', desc: '新系统接入时的完整配置示例模板，展示 allowedOrigins 与 blockedOrigins 用法' },
        { name: 'environments.local.json', desc: '本机覆写文件（.gitignore 忽略），用于保存真实内网测试环境地址与本地调试端口' },
      ],
      policy: '基线与示例提交仓库；包含真实内网域名或代理的 *.local.json 严格留在本地。',
    },
    {
      id: 'data',
      path: 'data/',
      layer: 'L2',
      layerName: 'L2 业务数据工作簿',
      summary: '按系统子目录存放标准 .xlsx 业务数据源及随表附件，实现业务用例与自动化代码的彻底解耦。',
      files: [
        { name: 'data/demo/*.xlsx', desc: '内置靶场的 7 份脱敏样例工作簿（profile、delivery、order、filing-create/admin/section-a/b）' },
        { name: 'data/demo/filing-example.txt', desc: '与申报工作簿同目录放置的脱敏附件样例，演示 file 字段相对路径解析' },
        { name: 'data/<system>/*.xlsx', desc: '真实系统的业务工作簿；临时或含个人测试数据的 *.local.xlsx 自动受 Git 忽略' },
      ],
      policy: '仅脱敏演示样例提交公共仓库；任何真实业务数据或本地工作簿严禁进入开源提交。',
    },
    {
      id: 'auth-output',
      path: '.auth/ & output/',
      layer: 'L2',
      layerName: 'L2 运行态与敏感产物',
      summary: '存放托管登录会话、单次执行台账、失败现场截图、Playwright Trace 以及可分享的诊断包。',
      files: [
        { name: '.auth/<system>/<env>.json', desc: 'ps login 保存的 storageState 会话快照，默认 0600 权限' },
        { name: 'output/runs/<run_id>/run.json', desc: '每次执行的脱敏结构化台账，记录步骤状态、校验告警、业务 ID 或查询线索' },
        { name: 'output/.last-run.json', desc: 'ps last 仅为可安全复跑的单条操作保留入口，私有路由和未决提交不保留' },
        { name: 'output/runs/<run_id>/failure.png', desc: '执行失败自动留存的页面现场截图与诊断包产物' },
      ],
      policy: '全部位于 .gitignore，严禁提交 Git。对外分享 export-bundle 诊断包前须人工复核。',
    },
    {
      id: 'tests',
      path: 'tests/',
      layer: 'L3',
      layerName: 'L3 自动化回归套件',
      summary: '基于 Playwright 的离线回归基线，覆盖端到端与契约断言，强制单 worker 与零重试。',
      files: [
        { name: 'workbook*.spec.ts · template.spec.ts', desc: '验证工作簿解析、条件校验、多具名明细、模板升级与中文错误定位' },
        { name: 'hash-route.spec.ts · v11-safety-routing.spec.ts', desc: '验证 #/ Hash 路由、域护栏拒绝优先、跨域重定向拦截与 OAuth 阻断' },
        { name: 'scenario.spec.ts · filing-flow.spec.ts', desc: '验证多步骤多角色会话隔离、动态章节、unknown 熔断与跨步脱敏' },
        { name: 'probe*.spec.ts · scaffold.spec.ts · controls*.spec.ts', desc: '验证同源 iframe 探针、diff 对比、脚手架回滚与 Wave 5 复杂控件' },
      ],
      policy: '纳入版本控制。每次内核或适配改动都必须通过 npm run check 与 npm test 全量验证。',
    },
    {
      id: 'docs',
      path: 'docs/ & showcase/',
      layer: 'L3',
      layerName: 'L3 文档体系与项目展示页',
      summary: '分层治理的文档目录：顶层仅放权威产品与操作指南，过程研发与历史验收归档至 archive/，showcase/ 提供交互式全景介绍。',
      files: [
        { name: 'docs/product-definition.md', desc: '产品定位、形态边界、L0 到 L3 分级与 R0 到 R2 安全分级定义' },
        { name: 'docs/internal-adapter.md', desc: '面向开发者与 Coding Agent 的新系统三级接入指南与 SOP' },
        { name: 'docs/daily-use.md', desc: '面向业务与 QA 的日常填表、Excel 契约维护与台账排查手册' },
        { name: 'docs/archive/', desc: '历史版本设计方案与 Wave 1 至 Wave 5 本地验收记录归档' },
        { name: 'showcase/', desc: '你正在浏览的独立静态 HTML 项目展示页，支持直接双击打开或静态托管' },
      ],
      policy: '纳入版本控制。禁止将临时过程草稿直接混入 docs/ 顶层主文档。',
    },
    {
      id: 'skills',
      path: '.agents/skills/',
      layer: 'L3',
      layerName: 'L3 项目内建 Agent Skills',
      summary: '面向 Coding Agent 的三套模块化技能包，确保 AI 协助接入新系统、维护表格契约或演进内核时严格遵守项目红线。',
      files: [
        { name: 'pageseed-onboarding/SKILL.md', desc: '陌生系统接入全流程、probe 扫描规范、Hash 路由与模块化 checklist' },
        { name: 'pageseed-workbook/SKILL.md', desc: 'WorkbookSchema 设计、details 多子表、validateCase 条件校验与模板升级规范' },
        { name: 'pageseed-dev/SKILL.md', desc: 'L0 内核开发边界、src/core/index.ts 公共接口约束与安全脱敏红线' },
      ],
      policy: '纳入版本控制。每次引擎核心能力升级后，同步校准三套 Skill 与文档。',
    },
  ];

  /* ========================================================================
     5. Seed Three-State Simulator Data
     ======================================================================== */
  const SEED_STATES = {
    created: {
      rules: [
        { label: '退出码', value: '0（已读回真实编号，独立验收通过或旧模块未声明）' },
        { label: '批量行为', value: '可继续下一条用例。--copy-id 仅支持单条实际 Seed。' },
        { label: '场景行为', value: '将 outcome.businessId 与只读读回字段经 params 安全透传给下游步骤。' },
        { label: '操作建议', value: '旧模块省略 verified。下游要求独立验收时须确认 verified === true。' },
      ],
      filename: 'output/runs/<run_id>/run.json（created）',
      json: `{
  "runId": "2026-12-12T09-14-22.104Z-8f2a...",
  "system": "demo",
  "module": "order",
  "requestedCase": "ORDER_001",
  "status": "created",
  "outcome": {
    "status": "created",
    "businessId": "ORD-2026-0194",
    "evidence": { "totalAmount": "1280.00", "itemCount": 2 }
  }
}`,
    },
    unverified: {
      rules: [
        { label: '退出码', value: '1（真实编号已确认，独立验收未通过）' },
        { label: '批量行为', value: '停止批量，保留编号与差异。跳过复制、快捷复跑和自动清理。' },
        { label: '场景行为', value: '禁止后续填写或提交，即使场景自行返回成功也不能交接。' },
        { label: '操作建议', value: '按原编号核查持久化读回与工作簿预期，不要再创建一条记录。' },
      ],
      filename: '独立验收示例 · run.json 节选',
      json: `{
  "status": "created",
  "outcome": {
    "status": "created",
    "businessId": "SAMPLE-001",
    "verified": false,
    "evidence": {
      "status": "FAIL",
      "rows": [
        { "field": "total", "expected": 5, "actual": 13 }
      ]
    }
  }
}`,
    },
    rejected: {
      rules: [
        { label: '退出码', value: '1（输入校验失败或服务端明确拒绝提交）' },
        { label: '批量行为', value: '记录明确拒绝原因与页面红字告警，不产生重复脏单，按策略汇报失败条目。' },
        { label: '场景行为', value: '立即停止当前场景后续依赖步骤，防止下游在缺少上游单号时继续执行。' },
        { label: '操作建议', value: '核对 outcome.reason，修正输入后先运行 validate 与 seed --dry-run。' },
      ],
      filename: 'output/runs/<run_id>/run.json（rejected）',
      json: `{
  "runId": "2026-12-12T09-18-05.412Z-3c9b...",
  "system": "demo",
  "module": "order",
  "requestedCase": "ORDER_BAD_01",
  "status": "rejected",
  "outcome": {
    "status": "rejected",
    "reason": "库存校验未通过：SKU-09 可用数量不足"
  }
}`,
    },
    unknown: {
      rules: [
        { label: '退出码', value: '2（提交后响应超时或回执丢失，真实状态未知）' },
        { label: '批量行为', value: '中止批量并保留查询线索。遇到超时、重定向或网关错误，不自动重发。' },
        { label: '场景行为', value: '触发强制熔断：即使业务场景代码吞掉异常，引擎仍拦截后续调用并保留退出码 2。' },
        { label: '操作建议', value: '先执行 pageseed runs --status unknown 与 pageseed inspect <run_id>，凭 lookup 反查原单后再决策。' },
      ],
      filename: 'output/runs/<run_id>/run.json（unknown）',
      json: `{
  "runId": "2026-12-12T09-21-40.889Z-a71d...",
  "system": "demo",
  "module": "order",
  "requestedCase": "ORDER_002",
  "status": "unknown",
  "outcome": {
    "status": "unknown",
    "reason": "提交后网关 504 超时，未能读回业务 ID",
    "lookup": "correlation_ref=ps-20261212-092140"
  }
}`,
    },
  };

  /* ========================================================================
     6. CLI Quick Reference Data
     ======================================================================== */
  const CLI_GROUPS = {
    attach: [
      { cmd: 'pageseed browser open --port 9222', desc: '启动支持远程调试的隔离 Chrome（加 --incognito 启动无痕窗口）' },
      { cmd: 'pageseed fill --url <目标表单网址> --case <case_id> --only-empty', desc: '附着已打开标签页原位补填，跳过已有手填值与数值 0' },
      { cmd: 'pageseed fill --url-clip --case <case_id>', desc: '直接读取 macOS 剪贴板中的表单网址并执行原位填写' },
      { cmd: 'pageseed fill --url <网址> --case <case_id> --only field_a,field_b', desc: '仅填写指定字段白名单（也可换用 --skip 排除特定字段）' },
      { cmd: 'pageseed last --case <另一case_id>', desc: '复用上次非敏感路由与参数，一键切换用例重新填写' },
      { cmd: 'pageseed fill --scenario <场景> --case <case_id>', desc: '按 R1 只填不提交护栏执行多步填表场景，严格禁止触发 seed' },
    ],
    workbook: [
      { cmd: 'pageseed template init --module <模块> --out output/template.xlsx', desc: '生成带帮助页、前导零格式与下拉约束的标准 .xlsx 模板' },
      { cmd: 'pageseed template check --module <模块> --data data/<系统>/<模块>.xlsx', desc: '离线核对工作簿列结构、明细表与当前 schema 版本兼容性' },
      { cmd: 'pageseed template upgrade --module <模块> --from old.local.xlsx --out new.xlsx', desc: '保留原表只读，将旧数据按键迁移，检查退役列和相对附件路径' },
      { cmd: 'pageseed validate --module <模块> --case <case_id>', desc: '离线校验静态类型、枚举、明细与 validateCase 条件规则' },
      { cmd: 'pageseed capture --url <已手填表单网址> --case <新case_id> --out output/captured.xlsx', desc: '从已手填页面反向采集标准工作簿，自动跳过 sensitive 字段' },
      { cmd: 'pageseed cases --module <模块>', desc: '列出工作簿中所有可用用例、中文说明及启用状态' },
    ],
    seed: [
      { cmd: 'pageseed seed --module <模块> --case <case_id> --copy-id', desc: '确定性造数并按业务 ID 真实读回，成功后复制单号至剪贴板' },
      { cmd: 'pageseed seed --module <模块> --all', desc: '顺序批量造数（单 worker 零重试，遇 unknown 退出码 2 即停）' },
      { cmd: 'pageseed seed --scenario <场景> --param key=value --json', desc: '执行多步骤多角色场景并透传参数，输出结构化 JSON 报告' },
      { cmd: 'pageseed runs --status unknown --limit 10', desc: '筛选状态待确认的历史运行记录与反查线索' },
      { cmd: 'pageseed runs --scenario <场景> --scenario-run <场景运行ID>', desc: '按 stepIndex 升序还原整条场景链路的每一步台账' },
      { cmd: 'pageseed inspect <run_id> && pageseed export-bundle <run_id>', desc: '查看单次执行详情并打包脱敏诊断包（分享前须人工核查）' },
    ],
    onboard: [
      { cmd: 'pageseed env init --system <系统> --env uat --base-url <地址> --port 9222', desc: '生成可合并到 config/environments.local.json 的本机环境片段' },
      { cmd: 'pageseed doctor --system <系统> --env uat', desc: '诊断 Node、浏览器调试端口、会话状态与来源配置' },
      { cmd: 'pageseed probe --url <陌生表单网址> --cdp http://127.0.0.1:9222 --json', desc: '零值只读扫描顶层与同源 iframe 控件结构，给出 urlPatterns 建议' },
      { cmd: 'pageseed probe --url <网址> --save output/before.json && pageseed probe --url <网址> --diff output/before.json', desc: '保存结构基线并在手动触发联动后对比新增/变化字段' },
      { cmd: 'pageseed scaffold system <系统> && pageseed scaffold module <系统> <模块>', desc: '生成系统目录、强类型 schema/page 骨架、工作簿、测试并静态注册' },
      { cmd: 'pageseed scaffold scenario <系统> <场景>', desc: '生成多步场景编排骨架与测试文件并自动登记到静态注册表' },
    ],
    verify: [
      { cmd: 'npm run demo', desc: '启动本地脱敏靶场服务（默认 127.0.0.1:4173，退出清空内存数据）' },
      { cmd: 'npm run ps -- list', desc: '列出当前所有已注册系统、环境、页面模块与场景清单' },
      { cmd: 'npm run ps -- fill --module profile --case PROFILE_001 --dry-run', desc: '离线预览展开后的有效字段值，不启动浏览器' },
      { cmd: 'npm run check', desc: '运行 TypeScript 严格类型检查（tsc --noEmit）' },
      { cmd: 'npm test', desc: '运行全量 Playwright 回归套件（单 worker、零重试）' },
    ],
  };

  /* ========================================================================
     DOM Helpers
     ======================================================================== */
  function escapeHtml(text) {
    return String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function bindTablist(containerId, onSelect) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));

    function activate(tab) {
      tabs.forEach((item) => {
        item.setAttribute('aria-selected', item === tab ? 'true' : 'false');
      });
      onSelect(tab);
    }

    container.addEventListener('click', (event) => {
      const target = event.target.closest('[role="tab"]');
      if (target && container.contains(target)) activate(target);
    });

    container.addEventListener('keydown', (event) => {
      const current = document.activeElement;
      const index = tabs.indexOf(current);
      if (index === -1) return;
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next !== -1) {
        event.preventDefault();
        tabs[next].focus();
        activate(tabs[next]);
      }
    });
  }

  async function copyText(text, button) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      const prev = button.textContent;
      button.textContent = '已复制';
      button.classList.add('is-copied');
      window.setTimeout(() => {
        button.textContent = prev;
        button.classList.remove('is-copied');
      }, 1500);
    } catch {
      button.textContent = '请手动复制';
    }
  }

  /* ========================================================================
     Renderers
     ======================================================================== */
  function renderWorkbench(key) {
    const data = WORKBENCH_MODES[key];
    if (!data) return;

    document.getElementById('wbMeta').textContent = data.meta;
    document.getElementById('wbLeftTitle').textContent = data.leftTitle;
    document.getElementById('wbLeftSub').textContent = data.leftSub;

    const headCells = data.headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join('');
    const bodyRows = data.rows.map((row) => {
      const cells = row.cells.map((cell) => {
        const masked = cell.includes('sensitive') || cell.includes('跳过') ? ' class="is-masked"' : '';
        return `<td${masked}>${escapeHtml(cell)}</td>`;
      }).join('');
      return `<tr${row.focus ? ' class="is-focus"' : ''}>${cells}</tr>`;
    }).join('');
    const sheetTabs = data.tabs.map((tab) => (
      `<span${tab === data.activeTab ? ' class="is-current"' : ''}>${escapeHtml(tab)}</span>`
    )).join('');

    document.getElementById('wbLeftBody').innerHTML = `
      <div class="table-scroll">
        <table class="sheet-table">
          <thead><tr>${headCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
      <div class="sheet-tabs">${sheetTabs}</div>
    `;

    document.getElementById('wbCenterTitle').textContent = data.centerTitle;
    document.getElementById('wbCenterSub').textContent = data.centerSub;
    document.getElementById('wbCmd').textContent = data.cmd;
    document.getElementById('wbSteps').innerHTML = data.steps.map((step) => `
      <li>
        <span class="step-mark" aria-hidden="true">✓</span>
        <div>
          <strong>${escapeHtml(step.label)}</strong>
          <span class="step-detail">${escapeHtml(step.detail)}</span>
        </div>
      </li>
    `).join('');

    document.getElementById('wbRightTitle').textContent = data.rightTitle;
    document.getElementById('wbRightSub').textContent = data.rightSub;
    document.getElementById('wbUrl').textContent = data.url;
    document.getElementById('wbFields').innerHTML = data.fields.map((field) => `
      <div class="mock-field">
        <span class="mock-label">${escapeHtml(field.label)}</span>
        <div class="mock-input ${field.state === 'filled' ? 'is-filled' : 'is-preserved'}">${escapeHtml(field.value)}</div>
      </div>
    `).join('');
    document.getElementById('wbToast').textContent = data.toast;
  }

  function renderLayer(key) {
    const data = LAYERS[key];
    if (!data) return;
    const panel = document.getElementById('layerPanel');
    panel.innerHTML = `
      <div class="layer-summary">
        <h3>${escapeHtml(data.title)}</h3>
        <p>${escapeHtml(data.desc)}</p>
        <div class="layer-boundary"><strong>边界约束：</strong>${escapeHtml(data.boundary)}</div>
      </div>
      <ul class="layer-paths">
        ${data.paths.map((item) => `
          <li>
            <code>${escapeHtml(item.path)}</code>
            <span>${escapeHtml(item.desc)}</span>
          </li>
        `).join('')}
      </ul>
    `;
  }

  function renderMaturity(key) {
    const data = MATURITY_LEVELS[key];
    if (!data) return;
    const panel = document.getElementById('maturityPanel');
    panel.innerHTML = `
      <div class="maturity-info">
        <h3>${escapeHtml(data.title)}</h3>
        <p>${escapeHtml(data.desc)}</p>
        <ul class="maturity-checklist">
          ${data.items.map((item) => `<li>${item}</li>`).join('')}
        </ul>
      </div>
      <div class="code-panel">
        <div class="code-panel-bar">
          <span>${escapeHtml(data.filename)}</span>
          <button type="button" class="copy-btn" data-copy-inline>复制</button>
        </div>
        <pre><code>${escapeHtml(data.code)}</code></pre>
      </div>
    `;
    const btn = panel.querySelector('[data-copy-inline]');
    if (btn) btn.addEventListener('click', () => copyText(data.code, btn));
  }

  let currentDirFilter = 'all';
  let selectedDirId = DIRECTORIES[0].id;

  function renderDirectoryExplorer() {
    const tree = document.getElementById('dirTree');
    const detail = document.getElementById('dirDetail');
    const visible = currentDirFilter === 'all'
      ? DIRECTORIES
      : DIRECTORIES.filter((item) => item.layer === currentDirFilter);

    if (!visible.some((item) => item.id === selectedDirId)) {
      selectedDirId = visible[0].id;
    }

    tree.innerHTML = visible.map((item) => `
      <li role="none">
        <button type="button" class="dir-btn" role="option" aria-selected="${item.id === selectedDirId ? 'true' : 'false'}" data-dir-id="${escapeHtml(item.id)}">
          <span class="dir-path">${escapeHtml(item.path)}</span>
          <span class="dir-layer">${escapeHtml(item.layer)}</span>
        </button>
      </li>
    `).join('');

    const active = visible.find((item) => item.id === selectedDirId) || visible[0];
    detail.innerHTML = `
      <div class="dir-detail-head">
        <p class="dir-detail-path">${escapeHtml(active.path)}</p>
        <p class="dir-detail-meta">${escapeHtml(active.layerName)}</p>
      </div>
      <p class="dir-detail-desc">${escapeHtml(active.summary)}</p>
      <ul class="dir-files">
        ${active.files.map((file) => `
          <li>
            <code>${escapeHtml(file.name)}</code>
            <span>${escapeHtml(file.desc)}</span>
          </li>
        `).join('')}
      </ul>
      <div class="dir-policy"><strong>版本与隐私约束：</strong>${escapeHtml(active.policy)}</div>
    `;
  }

  function renderSeedState(key) {
    const data = SEED_STATES[key];
    if (!data) return;
    const stage = document.getElementById('seedStage');
    stage.innerHTML = `
      <ul class="seed-rules">
        ${data.rules.map((rule) => `
          <li>
            <strong>${escapeHtml(rule.label)}</strong>
            <span>${escapeHtml(rule.value)}</span>
          </li>
        `).join('')}
      </ul>
      <div class="code-panel">
        <div class="code-panel-bar">
          <span>${escapeHtml(data.filename)}</span>
        </div>
        <pre><code>${escapeHtml(data.json)}</code></pre>
      </div>
    `;
  }

  function renderCliList(key) {
    const items = CLI_GROUPS[key];
    if (!items) return;
    const list = document.getElementById('cliList');
    list.innerHTML = items.map((item, idx) => `
      <li class="cli-row">
        <p class="cli-code"><code>${escapeHtml(item.cmd)}</code></p>
        <p class="cli-desc">${escapeHtml(item.desc)}</p>
        <button type="button" class="copy-btn" data-cli-copy="${idx}">复制</button>
      </li>
    `).join('');

    list.querySelectorAll('[data-cli-copy]').forEach((btn) => {
      const idx = Number(btn.getAttribute('data-cli-copy'));
      btn.addEventListener('click', () => copyText(items[idx].cmd, btn));
    });
  }

  /* ========================================================================
     Navigation, Scrolled Header Separation & Scroll Reveal
     ======================================================================== */
  function setupHeaderAndNav() {
    const header = document.getElementById('siteHeader');
    const toggle = document.getElementById('navToggle');
    const nav = document.getElementById('primaryNav');
    const links = Array.from(nav.querySelectorAll('a[href^="#"]'));

    function syncHeader() {
      header.classList.toggle('is-scrolled', window.scrollY > 24);
    }
    syncHeader();
    window.addEventListener('scroll', syncHeader, { passive: true });

    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    links.forEach((link) => {
      link.addEventListener('click', () => {
        nav.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
      });
    });

    if ('IntersectionObserver' in window) {
      const sectionIds = links.map((a) => a.getAttribute('href').slice(1));
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const id = entry.target.id;
          links.forEach((a) => {
            a.classList.toggle('is-active', a.getAttribute('href') === `#${id}`);
          });
        });
      }, { rootMargin: '-32% 0px -56% 0px' });

      sectionIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el) observer.observe(el);
      });
    }
  }

  function setupScrollReveal() {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !('IntersectionObserver' in window)) return;

    document.documentElement.classList.add('has-motion');
    const nodes = document.querySelectorAll('.reveal');
    const observer = new IntersectionObserver((entries, obs) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });

    nodes.forEach((node) => observer.observe(node));
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  document.addEventListener('DOMContentLoaded', () => {
    renderWorkbench('fill');
    renderLayer('l0');
    renderMaturity('level1');
    renderDirectoryExplorer();
    renderSeedState('created');
    renderCliList('attach');

    bindTablist('workbenchTabs', (tab) => renderWorkbench(tab.dataset.wb));
    bindTablist('layerTabs', (tab) => renderLayer(tab.dataset.layer));
    bindTablist('maturityTabs', (tab) => renderMaturity(tab.dataset.level));
    bindTablist('dirFilterTabs', (tab) => {
      currentDirFilter = tab.dataset.filter;
      renderDirectoryExplorer();
    });
    bindTablist('seedStateTabs', (tab) => renderSeedState(tab.dataset.seed));
    bindTablist('cliTabs', (tab) => renderCliList(tab.dataset.cli));

    document.getElementById('dirTree').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-dir-id]');
      if (!btn) return;
      selectedDirId = btn.dataset.dirId;
      renderDirectoryExplorer();
    });

    document.querySelectorAll('[data-copy-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.copyTarget);
        if (target) copyText(target.textContent, btn);
      });
    });

    setupHeaderAndNav();
    setupScrollReveal();
  });
})();

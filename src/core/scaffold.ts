import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { initTemplate } from './template.ts';
import type { WorkbookSchema } from './workbook.ts';

const slug = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const registryPath = 'src/systems/scaffolded-registry.ts';

export interface ScaffoldResult {
  files: string[];
  instructions: string[];
}

function checkName(value: string, description: string) {
  if (!validName(value)) {
    throw new Error(`${description}应为小写标识，例如 supply-test，只可使用英文字母、数字和单个 . _ - 分隔符。`);
  }
}

function validName(value: string) {
  return value.length <= 64 && slug.test(value);
}

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
  }
}

async function ensureDirectory(root: string, path: string) {
  for (const part of relative(root, path).split('/').filter(Boolean)) {
    root = join(root, part);
    const existing = await inspect(root);
    if (!existing) {
      await mkdir(root).catch((cause: unknown) => {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      });
    }
    if (!(await inspect(root))?.isDirectory()) throw new Error(`需要普通项目目录 ${root}。`);
  }
}

type Registration = readonly [system: string, name: string];
type RegistrationKind = 'module' | 'scenario';

function registrySource(modules: readonly Registration[], scenarios?: readonly Registration[]): string {
  const moduleImports = modules.map(([system, name], index) =>
    `import { pageModule as module${index} } from './${system}/modules/${name}/page.ts';\n`).join('');
  const moduleEntries = modules.map(([system], index) => `  ['${system}', module${index}],\n`).join('');
  const moduleArray = `export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [\n${moduleEntries}];\n`;
  if (scenarios === undefined) {
    return `// 由 ps scaffold module 维护，模块通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';
${moduleImports}
${moduleArray}`;
  }
  const scenarioImports = scenarios.map(([system, name], index) =>
    `import { scenario as scenario${index} } from './${system}/scenarios/${name}.ts';\n`).join('');
  const scenarioEntries = scenarios.map(([system, name], index) => `  ['${system}', '${name}', scenario${index}],\n`).join('');
  return `// 由 ps scaffold module / scenario 维护，模块与场景通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';
import type { Scenario } from '../core/scenario.ts';
${moduleImports}${scenarioImports}
${moduleArray}
export const scaffoldedScenarios: readonly (readonly [string, string, Scenario])[] = [
${scenarioEntries}];
`;
}

function registrationNames(rows: readonly Registration[]) {
  return new Set(rows.map(entry => entry.join('/')));
}

async function updatedRegistry(path: string, kind: RegistrationKind, system: string, name: string) {
  const info = await inspect(path);
  if (info && !info.isFile()) throw new Error(`${registryPath} 不是普通文件。`);
  const existing = info ? (await readFile(path, 'utf8')).replaceAll('\r\n', '\n') : registrySource([], []);
  const modules = Array.from(existing.matchAll(/^import \{ pageModule as module[0-9]+ \} from '\.\/([^/]+)\/modules\/([^/]+)\/page\.ts';$/gm),
    ([, entrySystem, entryModule]) => [entrySystem!, entryModule!] as const);
  const scenarios = Array.from(existing.matchAll(/^import \{ scenario as scenario[0-9]+ \} from '\.\/([^/]+)\/scenarios\/([^/]+)\.ts';$/gm),
    ([, entrySystem, entryScenario]) => [entrySystem!, entryScenario!] as const);
  const validRows = (rows: readonly Registration[]) => rows.every(row => row.every(validName)) &&
    registrationNames(rows).size === rows.length;
  if (!validRows(modules) || !validRows(scenarios) ||
      (registrySource(modules, scenarios) !== existing && registrySource(modules) !== existing)) {
    throw new Error(`${registryPath} 含有非脚手架生成的内容，已保留原文件。`);
  }
  const entries = kind === 'module' ? modules : scenarios;
  if (registrationNames(entries).has(`${system}/${name}`)) {
    const description = kind === 'module' ? '模块' : '场景';
    throw new Error(`${description} ${system}/${name} 已在脚手架注册表中。`);
  }
  const sort = (rows: Registration[]) => rows.sort((first, second) => {
    const left = first.join('/');
    const right = second.join('/');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  entries.push([system, name]);
  return registrySource(sort(modules), sort(scenarios));
}

async function requireSystem(root: string, path: string, name: string) {
  if (!(await inspect(resolve(root, path)))?.isDirectory()) {
    throw new Error(`系统 ${name} 尚未创建。请先运行 npm run ps -- scaffold system ${name}。`);
  }
}

function testUrlVariable(system: string) {
  return `PAGESEED_${system.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TEST_URL`;
}

function moduleSources(system: string, moduleName: string, workbookFile: string) {
  const directory = `src/systems/${system}/modules/${moduleName}`;
  const testEnv = testUrlVariable(system);
  return {
    schema: `import { defineWorkbookSchema } from '../../../../core/index.ts';

export const schema = defineWorkbookSchema({
  moduleId: '${moduleName}',
  version: 1,
  fields: {
    business_code: { kind: 'text', label: '业务编号' },
  },
  // 按需添加 details 明细表，并通过第二个参数传入 validateCase 条件校验回调。
});
`,
    page: `import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { navigate, textValue, unique, visibleAlerts, type PageModule, type TypedWorkbookCase } from '../../../../core/index.ts';
import { schema } from './schema.ts';

// Replace the route and locators with verified application details.
const route = '/confirmed-form-route/${moduleName}';
const heading = 'Confirmed form title';
const formSelector = 'form';
const testId = 'confirmed-business-code';

const form = (page: Page) => page.locator(formSelector);
const businessCode = (page: Page) => form(page).getByTestId(testId);

export const pageModule = {
  schema,
  dataFile: '${workbookFile}',
  urlPatterns: [route],
  autoSaveNotice: '初次使用前，记录经已获授权环境核实的自动保存行为。',
  async open(page, environment) {
    await navigate(page, new URL(route, environment.baseUrl).href, environment);
  },
  async assertReady(page) {
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(await unique(form(page))).toBeVisible();
  },
  async fill(page, data: TypedWorkbookCase<typeof schema>, progress) {
    const value = data.values.business_code;
    if (value === undefined) return;
    const step = '${moduleName}.fill.business_code';
    progress(step, undefined, { field: 'business_code', stage: 'started' });
    await textValue(businessCode(page), value);
    progress(step, undefined, { field: 'business_code', stage: 'verified' });
  },
  async readValues(page) {
    return { business_code: await (await unique(businessCode(page))).inputValue() };
  },
  fieldLocator: (page, field, _lineNo, _detail) => field === 'business_code' ? businessCode(page) : undefined,
  readValidationErrors: page => visibleAlerts(form(page)),
} satisfies PageModule<typeof schema>;
`,
    readme: `# ${system}/${moduleName}

把业务页面的入口、就绪标识、可用角色和自动保存事实记录在本页，再替换 page.ts 中的示例定位。

- 在 schema.ts 声明业务字段和类型。工作簿位于 \`${workbookFile}\`。
- 脚手架已在 src/systems/scaffolded-registry.ts 静态注册模块。请在本机配置文件登记已授权的测试环境。
- Fill 逐项核查输入字段，支持保留用户已打开的表单。
- 确认写入、业务读回和结果未知的处理方式后，再实现 Seed。
- 指定 \`${testEnv}\` 后运行生成的测试。测试使用独立浏览器上下文，只填写并核对字段。
`,
    test: `import { expect, test } from '@playwright/test';
import { loadWorkbook, selectCase } from '../src/core/index.ts';
import { pageModule } from '../${directory}/page.ts';

test('${system}/${moduleName} fills the form using an Excel sample', async ({ page }) => {
  const url = process.env.${testEnv};
  test.skip(!url, '配置 ${testEnv} 后运行此模块的只读填写验证');
  if (!url) throw new Error('缺少模块测试环境 URL。');
  const row = selectCase(await loadWorkbook(pageModule.dataFile, pageModule.schema), 'EXAMPLE_001');
  await pageModule.open(page, { baseUrl: url, timeZone: 'Asia/Shanghai', manualLogin: false });
  await pageModule.assertReady(page);
  await pageModule.fill(page, row, () => {});
  expect(await pageModule.readValues(page)).toMatchObject({ business_code: '001234' });
});
`,
  };
}

function scenarioSources(system: string, name: string) {
  const testEnv = testUrlVariable(system);
  const path = `src/systems/${system}/scenarios/${name}.ts`;
  return {
    path,
    scenario: `import type { Scenario } from '../../../core/index.ts';

export const scenario: Scenario = async ctx => {
  // 替换为本系统已注册的模块。先按只填写模式核对页面及工作簿。
  const first = await ctx.step({
    module: '<first-module>',
    caseId: ctx.caseId ?? 'EXAMPLE_001',
    mode: 'fill',
    overrides: ctx.overrides,
    params: ctx.params,
  });
  if (first.exitCode || ctx.dryRun || ctx.mode === 'fill') return first.exitCode;

  // 首步实现提交和读回后，可通过 params 传递真实业务 ID，并按需选择角色环境。
  // if (first.outcome?.status === 'created') {
  //   const next = await ctx.step({ module: '<next-module>', caseId: ctx.caseId ?? 'EXAMPLE_001',
  //     env: '<role-env>', params: { ...ctx.params, business_id: first.outcome.businessId } });
  //   return next.exitCode;
  // }
  return first.exitCode;
};
`,
    test: `import { expect, test } from '@playwright/test';
import { scenario } from '../${path}';

test('${system}/${name} opens its test environment', async ({ page }) => {
  const url = process.env.${testEnv};
  test.skip(!url, '配置 ${testEnv} 后运行场景接入测试');
  if (!url) throw new Error('缺少场景测试环境 URL。');
  expect(typeof scenario).toBe('function');
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
  expect(response?.ok()).toBe(true);
  // 接入实际流程后，补充独立会话、已授权的场景执行和业务读回断言。
});
`,
  };
}

export async function scaffold(kind: 'system' | RegistrationKind, system: string, name?: string,
  root = process.cwd(),
): Promise<ScaffoldResult> {
  checkName(system, '系统名称');
  const description = kind === 'scenario' ? '场景名称' : '模块名称';
  if (kind !== 'system' && !name) throw new Error(`请提供${description}。`);
  if (kind === 'system' && name) throw new Error('创建系统时无需提供模块名称。');
  if (name) checkName(name, description);
  root = await realpath(root);
  const systemPath = `src/systems/${system}`;
  const registration = kind === 'system' ? undefined : { kind, name: name! };
  if (registration) await requireSystem(root, systemPath, system);
  const moduleName = kind === 'module' ? name : undefined;
  const moduleDirectory = moduleName ? `${systemPath}/modules/${moduleName}` : undefined;
  const directory = kind === 'system' ? systemPath : moduleDirectory;
  const text = new Map<string, string>();
  const dataPath = moduleName ? `data/${system}/${moduleName}.xlsx` : undefined;
  const instructions: string[] = [];
  if (moduleName && moduleDirectory && dataPath) {
    const sources = moduleSources(system, moduleName, dataPath);
    text.set(`${moduleDirectory}/schema.ts`, sources.schema);
    text.set(`${moduleDirectory}/page.ts`, sources.page);
    text.set(`${moduleDirectory}/README.md`, sources.readme);
    text.set(`tests/${system}-${moduleName}.spec.ts`, sources.test);
    instructions.push(
      `模块已显式注册至 ${registryPath}。`,
      '核实页面就绪和自动保存规则，替换 page.ts 中的示例定位。将授权地址写入 config/environments.local.json。',
      `npm run ps -- validate --system ${system} --module ${moduleName} --case EXAMPLE_001`,
    );
  } else if (registration?.kind === 'scenario') {
    const sources = scenarioSources(system, registration.name);
    text.set(sources.path, sources.scenario);
    text.set(`tests/${system}-scenario-${registration.name}.spec.ts`, sources.test);
    instructions.push(
      `场景已显式注册至 ${registryPath}。`,
      `将 ${sources.path} 中的示例模块名替换为本系统已注册模块。`,
      `npm run ps -- seed --system ${system} --scenario ${registration.name} --dry-run --json`,
    );
  } else {
    text.set(`${systemPath}/AGENTS.md`, `# ${system} 系统适配约定

- 先读取根目录 AGENTS.md、系统 README、待修改模块的 schema 与页面代码及测试。
- 确认角色、登录入口、自动保存、副作用和业务读回方式，再使用授权测试环境。
- 私有配置放在 config/environments.local.json，登录文件放在 .auth/。
`);
    text.set(`${systemPath}/README.md`, `# ${system}

登记获授权的测试环境、角色和登录方式后，再添加模块。

\`\`\`bash
npm run ps -- scaffold module ${system} <模块名>
npm run ps -- scaffold scenario ${system} <场景名>
\`\`\`

模块和场景命令会自动生成静态注册项。实例配置放 config/environments.local.json。
`);
    instructions.push(`npm run ps -- scaffold module ${system} <模块名>`);
  }

  const files = [...text.keys(), ...(dataPath ? [dataPath] : [])];
  async function assertTargetsMissing() {
    for (const target of directory ? [directory, ...files] : files) {
      if (await inspect(resolve(root, target))) throw new Error(`${target} 已存在。脚手架不会覆盖现有内容。`);
    }
  }
  await assertTargetsMissing();
  const stage = await mkdtemp(join(tmpdir(), 'pageseed-scaffold-'));
  const created: string[] = [];
  let claimedDirectory: string | undefined;
  const registry = resolve(root, registryPath);
  const lockPath = `${registry}.lock`;
  const pendingPath = `${registry}.${randomUUID()}.tmp`;
  let lock: Awaited<ReturnType<typeof open>> | undefined;
  try {
    for (const [path, content] of text) {
      const target = resolve(stage, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, { flag: 'wx' });
    }
    if (dataPath && moduleName) {
      const schema: WorkbookSchema = {
        moduleId: moduleName, version: 1, fields: { business_code: { kind: 'text', label: '业务编号' } },
      };
      await initTemplate(resolve(stage, dataPath), schema, { rows: [{ case_id: 'EXAMPLE_001', enabled: true, business_code: '001234' }] });
    }

    await ensureDirectory(root, dirname(registry));
    lock = await open(lockPath, 'wx', 0o600).catch((cause: unknown) => {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      throw new Error('另一个脚手架正在更新项目，请稍后重试。');
    });
    await assertTargetsMissing();
    if (registration) {
      await requireSystem(root, systemPath, system);
      await writeFile(pendingPath, await updatedRegistry(registry, registration.kind, system, registration.name), { flag: 'wx' });
    }
    if (directory) {
      const target = resolve(root, directory);
      await ensureDirectory(root, dirname(target));
      await mkdir(target);
      claimedDirectory = target;
    }
    for (const path of files) {
      const target = resolve(root, path);
      await ensureDirectory(root, dirname(target));
      await copyFile(resolve(stage, path), target, constants.COPYFILE_EXCL);
      created.push(target);
    }
    if (registration) {
      await rename(pendingPath, registry);
      files.push(registryPath);
    }
    return { files, instructions };
  } catch (cause) {
    await Promise.allSettled(created.map((file) => unlink(file)));
    if (claimedDirectory) await rmdir(claimedDirectory).catch(() => {});
    throw cause;
  } finally {
    const cleanup = [rm(stage, { recursive: true, force: true })];
    if (lock) {
      if (registration) cleanup.push(rm(pendingPath, { force: true }));
      cleanup.push(lock.close().finally(() => rm(lockPath, { force: true })));
    }
    await Promise.allSettled(cleanup);
  }
}

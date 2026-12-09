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
  if (value.length > 64 || !slug.test(value)) {
    throw new Error(`${description}应为小写标识，例如 supply-test，只可使用英文字母、数字和单个 . _ - 分隔符。`);
  }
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

type Registration = readonly [system: string, module: string];

function registrySource(rows: readonly Registration[]): string {
  const imports = rows.map(([system, name], index) =>
    `import { pageModule as module${index} } from './${system}/modules/${name}/page.ts';\n`).join('');
  const entries = rows.map(([system], index) => `  ['${system}', module${index}],\n`).join('');
  return `// 由 ps scaffold module 维护，模块通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';
${imports}
export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [
${entries}];
`;
}

async function updatedRegistry(path: string, system: string, name: string) {
  const info = await inspect(path);
  if (info && !info.isFile()) throw new Error(`${registryPath} 不是普通文件。`);
  const existing = info ? (await readFile(path, 'utf8')).replaceAll('\r\n', '\n') : registrySource([]);
  const entries = Array.from(existing.matchAll(/^import \{ pageModule as module[0-9]+ \} from '\.\/([^/]+)\/modules\/([^/]+)\/page\.ts';$/gm),
    ([, entrySystem, entryModule]) => [entrySystem!, entryModule!] as const);
  if (entries.some(([entrySystem, entryModule]) => !slug.test(entrySystem) || !slug.test(entryModule)) ||
      registrySource(entries) !== existing) {
    throw new Error(`${registryPath} 含有非脚手架生成的内容，已保留原文件。`);
  }
  if (entries.some(([entrySystem, entryModule]) => entrySystem === system && entryModule === name)) {
    throw new Error(`模块 ${system}/${name} 已在脚手架注册表中。`);
  }
  const sorted = [...entries, [system, name] as const].sort((first, second) => {
    const left = first.join('/');
    const right = second.join('/');
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return registrySource(sorted);
}

async function requireSystem(root: string, path: string, name: string) {
  if (!(await inspect(resolve(root, path)))?.isDirectory()) {
    throw new Error(`系统 ${name} 尚未创建。请先运行 npm run ps -- scaffold system ${name}。`);
  }
}

function moduleSources(system: string, moduleName: string, workbookFile: string) {
  const directory = `src/systems/${system}/modules/${moduleName}`;
  const testEnv = `PAGESEED_${system.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TEST_URL`;
  return {
    schema: `import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const schema = {
  moduleId: '${moduleName}',
  version: 1,
  fields: {
    business_code: { kind: 'text', label: '业务编号' },
  },
} as const satisfies WorkbookSchema;
`,
    page: `import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { textValue, unique, visibleAlerts } from '../../../../core/controls/form.ts';
import { navigate } from '../../../../core/environment.ts';
import type { PageModule } from '../../../../core/module.ts';
import type { TypedWorkbookCase } from '../../../../core/workbook.ts';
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
  fieldLocator: (page, field) => field === 'business_code' ? businessCode(page) : undefined,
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
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';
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

export async function scaffold(kind: 'system' | 'module', system: string, moduleName?: string,
  root = process.cwd(),
): Promise<ScaffoldResult> {
  checkName(system, '系统名称');
  if (kind === 'module' && !moduleName) throw new Error('请提供模块名称。');
  if (kind === 'system' && moduleName) throw new Error('创建系统时无需提供模块名称。');
  if (moduleName) checkName(moduleName, '模块名称');
  root = await realpath(root);
  const systemPath = `src/systems/${system}`;
  const directory = moduleName ? `${systemPath}/modules/${moduleName}` : systemPath;
  const text = new Map<string, string>();
  const dataPath = moduleName ? `data/${system}/${moduleName}.xlsx` : undefined;
  const instructions: string[] = [];
  if (moduleName && dataPath) {
    await requireSystem(root, systemPath, system);
    const sources = moduleSources(system, moduleName, dataPath);
    text.set(`${directory}/schema.ts`, sources.schema);
    text.set(`${directory}/page.ts`, sources.page);
    text.set(`${directory}/README.md`, sources.readme);
    text.set(`tests/${system}-${moduleName}.spec.ts`, sources.test);
    instructions.push(
      `模块已显式注册至 ${registryPath}。`,
      '核实页面就绪和自动保存规则，替换 page.ts 中的示例定位。将授权地址写入 config/environments.local.json。',
      `npm run ps -- validate --system ${system} --module ${moduleName} --case EXAMPLE_001`,
    );
  } else {
    text.set(`${directory}/AGENTS.md`, `# ${system} 系统适配约定

- 先读取根目录 AGENTS.md、系统 README、待修改模块的 schema 与页面代码及测试。
- 确认角色、登录入口、自动保存、副作用和业务读回方式，再使用授权测试环境。
- 私有配置放在 config/environments.local.json，登录文件放在 .auth/。
`);
    text.set(`${directory}/README.md`, `# ${system}

登记获授权的测试环境、角色和登录方式后，再添加模块。

\`\`\`bash
npm run ps -- scaffold module ${system} <模块名>
\`\`\`

模块命令会自动生成静态注册项。实例配置放 config/environments.local.json。
`);
    instructions.push(`npm run ps -- scaffold module ${system} <模块名>`);
  }

  const files = [...text.keys(), ...(dataPath ? [dataPath] : [])];
  async function assertTargetsMissing() {
    for (const target of [directory, ...files]) {
      if (await inspect(resolve(root, target))) throw new Error(`${target} 已存在。脚手架不会覆盖现有内容。`);
    }
  }
  await assertTargetsMissing();
  const stage = await mkdtemp(join(tmpdir(), 'pageseed-scaffold-'));
  const created: string[] = [];
  let claimedDirectory = false;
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
    if (moduleName) {
      await requireSystem(root, systemPath, system);
      await writeFile(pendingPath, await updatedRegistry(registry, system, moduleName), { flag: 'wx' });
    }
    await ensureDirectory(root, dirname(resolve(root, directory)));
    await mkdir(resolve(root, directory));
    claimedDirectory = true;
    for (const path of files) {
      const target = resolve(root, path);
      await ensureDirectory(root, dirname(target));
      await copyFile(resolve(stage, path), target, constants.COPYFILE_EXCL);
      created.push(target);
    }
    if (moduleName) {
      await rename(pendingPath, registry);
      files.push(registryPath);
    }
    return { files, instructions };
  } catch (cause) {
    await Promise.allSettled(created.map((file) => unlink(file)));
    if (claimedDirectory) await rmdir(resolve(root, directory)).catch(() => {});
    throw cause;
  } finally {
    const cleanup = [rm(stage, { recursive: true, force: true })];
    if (lock) {
      if (moduleName) cleanup.push(rm(pendingPath, { force: true }));
      cleanup.push(lock.close().finally(() => rm(lockPath, { force: true })));
    }
    await Promise.allSettled(cleanup);
  }
}

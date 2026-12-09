import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { initTemplate } from './template.ts';
import type { WorkbookSchema } from './workbook.ts';

const slug = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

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
import { navigate } from '../../../../core/environment.ts';
import type { PageModule } from '../../../../core/module.ts';
import { schema } from './schema.ts';

// Replace the route and locators with verified application details.
const route = '/confirmed-form-route';
const heading = 'Confirmed form title';
const testId = 'confirmed-business-code';

export const pageModule = {
  schema,
  dataFile: '${workbookFile}',
  autoSaveNotice: '初次使用前，记录经已获授权环境核实的自动保存行为。',
  async open(page, environment) {
    await navigate(page, new URL(route, environment.baseUrl).href, environment);
  },
  async assertReady(page) {
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  },
  async fill(page, data, progress) {
    const value = data.values.business_code;
    if (value === undefined) return;
    if (value !== null && typeof value !== 'string') throw new Error('business_code 应为文本');
    const control = page.getByTestId(testId);
    progress('${moduleName}.fill.business_code');
    await control.fill(value ?? '');
    await expect(control).toHaveValue(value ?? '');
  },
  async readValues(page) {
    return { business_code: await page.getByTestId(testId).inputValue() };
  },
} satisfies PageModule;
`,
    readme: `# ${system}/${moduleName}

把业务页面的入口、就绪标识、可用角色和自动保存事实记录在本页，再替换 page.ts 中的示例定位。

- 在 schema.ts 声明业务字段和类型。工作簿位于 \`${workbookFile}\`。
- 在 src/systems/registry.ts 显式注册该模块，并在本机配置文件登记已授权的测试环境。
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
    if (!(await inspect(resolve(root, systemPath)))?.isDirectory()) {
      throw new Error(`系统 ${system} 尚未创建。请先运行 npm run ps -- scaffold system ${system}。`);
    }
    const sources = moduleSources(system, moduleName, dataPath);
    text.set(`${directory}/schema.ts`, sources.schema);
    text.set(`${directory}/page.ts`, sources.page);
    text.set(`${directory}/README.md`, sources.readme);
    text.set(`tests/${system}-${moduleName}.spec.ts`, sources.test);
    const exportName = `${system}_${moduleName}_Module`.replace(/[^a-z0-9_]/g, '_');
    instructions.push(
      `在 src/systems/registry.ts 添加 import { pageModule as ${exportName} } from './${system}/modules/${moduleName}/page.ts';`,
      `在 ${system} 的模块映射添加 ['${moduleName}', ${exportName}]。若系统还未注册，先添加 ['${system}', new Map<string, PageModule>([['${moduleName}', ${exportName}]])]。`,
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

按模块命令输出在 src/systems/registry.ts 显式注册。实例配置放 config/environments.local.json。
`);
    instructions.push(`npm run ps -- scaffold module ${system} <模块名>`);
  }

  const files = [...text.keys(), ...(dataPath ? [dataPath] : [])];
  for (const target of [directory, ...files]) {
    if (await inspect(resolve(root, target))) throw new Error(`${target} 已存在。脚手架不会覆盖现有内容。`);
  }
  const stage = await mkdtemp(join(tmpdir(), 'pageseed-scaffold-'));
  const created: string[] = [];
  let claimedDirectory = false;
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

    await ensureDirectory(root, dirname(resolve(root, directory)));
    await mkdir(resolve(root, directory));
    claimedDirectory = true;
    for (const path of files) {
      const target = resolve(root, path);
      await ensureDirectory(root, dirname(target));
      await copyFile(resolve(stage, path), target, constants.COPYFILE_EXCL);
      created.push(target);
    }
    return { files, instructions };
  } catch (cause) {
    await Promise.allSettled(created.map((file) => unlink(file)));
    if (claimedDirectory) await rmdir(resolve(root, directory)).catch(() => {});
    throw cause;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

import { execFile } from 'node:child_process';
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// Isolate fixtures from any locally registered adapters, credentials and workbooks.
export async function temporaryProject(root: string) {
  await mkdir(join(root, 'config'), { recursive: true });
  await Promise.all([
    ...['src/core', 'src/cli', 'src/cli.ts', 'src/systems/demo', 'src/systems/registry.ts', 'package.json', 'tsconfig.json']
      .map(file => cp(file, join(root, file), { recursive: true })),
    symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir'),
    writeFile(join(root, 'config/environments.json'), '{}\n'),
  ]);
  await writeFile(join(root, 'src/systems/scaffolded-registry.ts'), `// 由 ps scaffold module / scenario 维护，模块与场景通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';
import type { Scenario } from '../core/scenario.ts';

export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [
];

export const scaffoldedScenarios: readonly (readonly [string, string, Scenario])[] = [
];
`);
  return (...args: string[]) => exec(process.execPath, ['src/cli.ts', ...args], { cwd: root, timeout: 10_000 });
}

export function actionCounts() {
  return { navigation: 0, edit: 0, upload: 0, save: 0, submit: 0, query: 0 };
}

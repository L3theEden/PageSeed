// 由 ps scaffold module / scenario 维护，模块与场景通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';
import type { Scenario } from '../core/scenario.ts';

export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [
];

export const scaffoldedScenarios: readonly (readonly [string, string, Scenario])[] = [
];

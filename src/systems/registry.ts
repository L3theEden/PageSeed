import type { PageModule } from '../core/module.ts';
import type { Scenario } from '../core/scenario.ts';
import { filingFlow } from './demo/filing-flow.ts';
import { deliveryModule } from './demo/modules/delivery/page.ts';
import { filingAdminModule } from './demo/modules/filing-admin/page.ts';
import { filingCreateModule } from './demo/modules/filing-create/page.ts';
import { filingSectionAModule } from './demo/modules/filing-section-a/page.ts';
import { filingSectionBModule } from './demo/modules/filing-section-b/page.ts';
import { orderModule } from './demo/modules/order/page.ts';
import { profileModule } from './demo/modules/profile/page.ts';
import * as scaffolded from './scaffolded-registry.ts';

// Allow the CLI to load the previous registry format before the scaffold command upgrades it.
const { scaffoldedModules, scaffoldedScenarios = [] }: {
  scaffoldedModules: readonly (readonly [string, PageModule])[];
  scaffoldedScenarios?: readonly (readonly [string, string, Scenario])[];
} = scaffolded;

const registeredSystems = new Map<string, Map<string, PageModule>>([
  ['demo', new Map<string, PageModule>([
    [profileModule.schema.moduleId, profileModule],
    [deliveryModule.schema.moduleId, deliveryModule],
    [orderModule.schema.moduleId, orderModule],
    [filingCreateModule.schema.moduleId, filingCreateModule],
    [filingAdminModule.schema.moduleId, filingAdminModule],
    [filingSectionAModule.schema.moduleId, filingSectionAModule],
    [filingSectionBModule.schema.moduleId, filingSectionBModule],
  ])],
]);

for (const [system, pageModule] of scaffoldedModules) {
  let modules = registeredSystems.get(system);
  if (!modules) {
    modules = new Map();
    registeredSystems.set(system, modules);
  }
  const id = pageModule.schema.moduleId;
  if (modules.has(id)) throw new Error(`模块 ${system}/${id} 重复注册`);
  modules.set(id, pageModule);
}

export const systems: ReadonlyMap<string, ReadonlyMap<string, PageModule>> = registeredSystems;

const profileDelivery: Scenario = async ctx => {
  const profile = await ctx.step({ module: 'profile', caseId: ctx.caseId ?? 'PROFILE_001', overrides: ctx.overrides, params: ctx.params });
  if (profile.exitCode || profile.outcome?.status !== 'created') return profile.exitCode;
  const delivery = await ctx.seed({ module: 'delivery', caseId: 'DELIVERY_001', overrides: [`profile_id=${profile.outcome.businessId}`] });
  return delivery.exitCode;
};

const registeredScenarios = new Map<string, Map<string, Scenario>>([
  ['demo', new Map([['profile-delivery', profileDelivery], ['filing-flow', filingFlow]])],
]);

for (const [system, name, scenario] of scaffoldedScenarios) {
  let entries = registeredScenarios.get(system);
  if (!entries) {
    entries = new Map();
    registeredScenarios.set(system, entries);
  }
  if (entries.has(name)) throw new Error(`场景 ${system}/${name} 重复注册`);
  entries.set(name, scenario);
}

export const scenarios: ReadonlyMap<string, ReadonlyMap<string, Scenario>> = registeredScenarios;

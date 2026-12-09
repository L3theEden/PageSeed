import type { PageModule } from '../core/module.ts';
import { deliveryModule } from './demo/modules/delivery/page.ts';
import { orderModule } from './demo/modules/order/page.ts';
import { profileModule } from './demo/modules/profile/page.ts';

export const systems: ReadonlyMap<string, ReadonlyMap<string, PageModule>> = new Map([
  ['demo', new Map<string, PageModule>([
    [profileModule.schema.moduleId, profileModule],
    [deliveryModule.schema.moduleId, deliveryModule],
    [orderModule.schema.moduleId, orderModule],
  ])],
]);

export type Scenario = (seed: (module: string, caseId: string, overrides?: readonly string[]) =>
  Promise<import('../core/run.ts').RunResult>) => Promise<number>;

const profileDelivery: Scenario = async seed => {
  const profile = await seed('profile', 'PROFILE_001');
  if (profile.outcome?.status !== 'created') return profile.exitCode;
  const delivery = await seed('delivery', 'DELIVERY_001', [`profile_id=${profile.outcome.businessId}`]);
  return delivery.exitCode;
};

export const scenarios: ReadonlyMap<string, ReadonlyMap<string, Scenario>> = new Map([
  ['demo', new Map([['profile-delivery', profileDelivery]])],
]);

import type { PageModule } from '../core/module.ts';
import { deliveryModule } from './demo/modules/delivery/page.ts';
import { profileModule } from './demo/modules/profile/page.ts';

export const systems: ReadonlyMap<string, ReadonlyMap<string, PageModule>> = new Map([
  ['demo', new Map<string, PageModule>([
    [profileModule.schema.moduleId, profileModule],
    [deliveryModule.schema.moduleId, deliveryModule],
  ])],
]);

import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const deliverySchema = {
  moduleId: 'delivery',
  version: 1,
  fields: {
    profile_id: 'text',
    country: 'text',
    city: 'text',
    scheduled_at: 'instant',
    instructions: 'text',
  },
} as const satisfies WorkbookSchema;

export const deliveryCities: ReadonlyMap<string, readonly string[]> = new Map([
  ['US', ['NYC', 'SEA']],
  ['CA', ['TOR', 'VAN']],
]);

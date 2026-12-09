import type { WorkbookSchema } from '../../../../core/workbook.ts';

export const profileSchema = {
  moduleId: 'profile',
  version: 1,
  fields: {
    employee_code: 'text',
    display_name: 'text',
    start_date: 'date',
    allowance: 'number',
    active: 'boolean',
    note: 'text',
  },
} as const satisfies WorkbookSchema;

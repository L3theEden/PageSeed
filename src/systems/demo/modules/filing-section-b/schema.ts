import { defineWorkbookSchema } from '../../../../core/workbook.ts';
import { filingChoice } from '../../filing.ts';

export const filingSectionBSchema = defineWorkbookSchema({
  moduleId: 'filing-section-b', version: 1,
  fields: {
    show_notes: { ...filingChoice, label: '是否填写补充说明' },
    secondary_notes: { kind: 'text', label: '补充说明' },
  },
}, ({ values }, { mode }) => {
  if (values.show_notes === 'NO' && values.secondary_notes != null) {
    return [{ field: 'secondary_notes', message: '选择 NO 时，请将补充说明留空。' }];
  }
  if (values.show_notes === 'YES' && mode === 'seed' && !values.secondary_notes?.trim()) {
    return [{ field: 'secondary_notes', message: '选择 YES 时，正式保存需要填写补充说明。' }];
  }
  return [];
});

import { defineWorkbookSchema } from '../../../../core/workbook.ts';
import type { CaseValidationIssue } from '../../../../core/workbook.ts';
import { filingChoice } from '../../filing.ts';

export const externalPartyFields = ['external_party_name', 'effective_date', 'summary_notes', 'supporting_doc'] as const;

export const filingSectionASchema = defineWorkbookSchema({
  moduleId: 'filing-section-a', version: 1,
  fields: {
    has_external_party: { ...filingChoice, label: '是否涉及外部参与方' },
    external_party_name: { kind: 'text', label: '外部参与方名称' },
    effective_date: { kind: 'date', label: '生效日期' },
    summary_notes: { kind: 'text', label: '申报摘要' },
    supporting_doc: { kind: 'file', label: '证明文件', sensitive: true },
  },
  details: {
    members: { label: '参与人', fields: {
      member_code: { kind: 'text', label: '参与人编号', requiredForSeed: true },
      member_name: { kind: 'text', label: '参与人姓名', requiredForSeed: true },
    } },
    attachments: { label: '材料清单', fields: {
      document_name: { kind: 'text', label: '材料名称', requiredForSeed: true },
      sensitive_note: { kind: 'text', label: '私密备注', sensitive: true },
    } },
  },
}, ({ values }, { mode }) => {
  const issues: CaseValidationIssue[] = [];
  for (const field of externalPartyFields) {
    if (values.has_external_party === 'NO' && values[field] != null) {
      issues.push({ field, message: '外部参与方选择 NO 时，请将该字段留空。' });
    }
    if (values.has_external_party === 'YES' && mode === 'seed' && !values[field]?.trim()) {
      issues.push({ field, message: '外部参与方选择 YES 时，正式保存需要填写该字段。' });
    }
  }
  return issues;
});

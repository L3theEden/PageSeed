import type { IncomingMessage, ServerResponse } from 'node:http';

export type FilingRole = 'local' | 'general' | 'admin' | 'dept-a' | 'dept-b';
type Section = 'a' | 'b';
type Choice = 'YES' | 'NO';
type Category = 'GENERAL' | 'SPECIAL';
type Receipt = { submit_ref: string; role: FilingRole };
type Member = { line_no: number; member_code: string; member_name: string };
type Attachment = { line_no: number; document_name: string; sensitive_note: string };
type SectionA = Receipt & {
  status: 'DRAFT' | 'SAVED';
  has_external_party: Choice;
  external_party_name: string;
  effective_date: string;
  summary_notes: string;
  supporting_doc: string;
  members: Member[];
  attachments: Attachment[];
};
type SectionB = Receipt & { show_notes: Choice; secondary_notes: string };
type Filing = {
  id: string;
  title: string;
  category: Category;
  correlation_ref: string;
  status: 'DRAFT';
  enabledSections: Section[];
  admin: Receipt | null;
  sectionA: SectionA | null;
  sectionB: SectionB | null;
};

export class FilingRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface FilingHttp {
  role: FilingRole;
  formBody(request: IncomingMessage): Promise<Record<string, unknown>>;
  html(response: ServerResponse, status: number, body: string): void;
  json(response: ServerResponse, status: number, body: unknown): void;
  layout(title: string, body: string): string;
  escapeHtml(value: string | number | boolean): string;
}

const filings = new Map<string, Filing>();
let nextFiling = 1;

function search(reference: string) {
  return [...filings.values()].filter(record => record.correlation_ref === reference);
}

function text(data: Record<string, unknown>, key: string) {
  const value = data[key];
  if (typeof value !== 'string') throw new FilingRequestError(422, `Missing text field: ${key}.`);
  return value;
}

function choice(data: Record<string, unknown>, key: string): Choice {
  const value = text(data, key);
  if (value !== 'YES' && value !== 'NO') throw new FilingRequestError(422, `Choose Yes or No: ${key}.`);
  return value;
}

function checked(data: Record<string, unknown>, key: string) {
  const value = data[key];
  if (typeof value !== 'boolean') throw new FilingRequestError(422, `Expected a switch value: ${key}.`);
  return value;
}

function calendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function storeFiling(data: Record<string, unknown>): Filing {
  const title = text(data, 'title');
  const category = text(data, 'category');
  const reference = text(data, 'correlation_ref');
  if (!title.trim()) throw new FilingRequestError(422, 'Enter a title.');
  if (category !== 'GENERAL' && category !== 'SPECIAL') throw new FilingRequestError(422, 'Choose a category.');
  if (reference && search(reference).length) throw new FilingRequestError(409, 'The correlation reference already exists.');
  const id = `FLG-${String(nextFiling++).padStart(4, '0')}`;
  const filing: Filing = { id, title, category, correlation_ref: reference, status: 'DRAFT', enabledSections: [],
    admin: null, sectionA: null, sectionB: null };
  filings.set(id, filing);
  return filing;
}

function details<T>(data: Record<string, unknown>, key: string,
  read: (row: Record<string, unknown>, line_no: number) => T,
) {
  const rows = data[key];
  if (!Array.isArray(rows)) throw new FilingRequestError(422, `The ${key} entries must be a list.`);
  const seen = new Set<number>();
  return rows.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FilingRequestError(422, 'Invalid detail row.');
    const row = value as Record<string, unknown>;
    const line = row.line_no;
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 || seen.has(line)) {
      throw new FilingRequestError(422, `Use unique positive line numbers in ${key}.`);
    }
    seen.add(line);
    return { line, data: read(row, line) };
  }).sort((left, right) => left.line - right.line).map(row => row.data);
}

function storeA(data: Record<string, unknown>, receipt: Receipt): SectionA {
  const external = choice(data, 'has_external_party');
  const saveMode = text(data, 'save_mode');
  if (saveMode !== 'draft' && saveMode !== 'final') throw new FilingRequestError(422, 'Choose draft or final save.');
  const status = saveMode === 'draft' ? 'DRAFT' : 'SAVED';
  const name = text(data, 'external_party_name');
  const date = text(data, 'effective_date');
  const notes = text(data, 'summary_notes');
  const document = text(data, 'supporting_doc');
  if (external === 'NO' && (name || date || notes || document)) {
    throw new FilingRequestError(422, 'Clear the external party section before saving No.');
  }
  if (external === 'YES' && status === 'SAVED' && (!name.trim() || !date || !notes.trim() || !document)) {
    throw new FilingRequestError(422, 'Complete the external party details before final save.');
  }
  if (date && !calendarDate(date)) throw new FilingRequestError(422, 'Choose a valid effective date.');
  if (/[\\/]/u.test(document)) throw new FilingRequestError(422, 'Provide file name metadata only.');
  return {
    ...receipt, status, has_external_party: external, external_party_name: name, effective_date: date,
    summary_notes: notes, supporting_doc: document,
    members: details(data, 'members', (row, line_no) => {
      const member_code = text(row, 'member_code');
      const member_name = text(row, 'member_name');
      if (status === 'SAVED' && (!member_code.trim() || !member_name.trim())) {
        throw new FilingRequestError(422, 'Enter a code and name for every member.');
      }
      return { line_no, member_code, member_name };
    }),
    attachments: details(data, 'attachments', (row, line_no) => {
      const document_name = text(row, 'document_name');
      if (status === 'SAVED' && !document_name.trim()) throw new FilingRequestError(422, 'Name every attachment.');
      return { line_no, document_name, sensitive_note: text(row, 'sensitive_note') };
    }),
  };
}

function storeB(data: Record<string, unknown>, receipt: Receipt): SectionB {
  const show_notes = choice(data, 'show_notes');
  const secondary_notes = text(data, 'secondary_notes');
  if (show_notes === 'NO' && secondary_notes) throw new FilingRequestError(422, 'Clear notes before saving No.');
  if (show_notes === 'YES' && !secondary_notes.trim()) throw new FilingRequestError(422, 'Enter secondary notes.');
  return { ...receipt, show_notes, secondary_notes };
}

const hiddenReceipt = '<input type="hidden" name="submit_ref" data-testid="submit_ref">';
const alerts = '<p class="form-error" role="alert" hidden></p><p role="status" hidden></p>';
const client = '<script src="/filings.js" defer></script>';
const roles = { admin: 'admin', a: 'dept-a', b: 'dept-b' } as const;

function newForm() {
  return `${client}<form data-filing="create" action="/filing" method="post" aria-label="Create filing" novalidate>
    <div class="form-grid">
      <label>Title<input name="title" data-testid="title" required></label>
      <label>Category<select name="category" data-testid="category" required>
        <option value="">Choose a category</option><option value="GENERAL">General</option><option value="SPECIAL">Special</option>
      </select></label>
      <label>Correlation reference<input name="correlation_ref" data-testid="correlation_ref"></label>
    </div>
    ${alerts}<button type="submit" class="primary">Create filing</button>
    <p><a data-testid="created-filing" hidden>Open filing settings</a></p>
  </form>`;
}

function adminForm(filing: Filing) {
  function enable(section: Section) {
    return `<label class="check"><input type="checkbox" role="switch" name="section_${section}" data-testid="section_${section}"
      ${filing.enabledSections.includes(section) ? 'checked' : ''}>Enable section ${section.toUpperCase()}</label>`;
  }
  return `${client}<form data-filing="admin" action="/filing/${filing.id}/admin" method="post" aria-label="Filing admin" novalidate>
    ${enable('a')}${enable('b')}${hiddenReceipt}${alerts}<button type="submit" class="primary">Save sections</button>
  </form>`;
}

function radioGroup(key: 'has_external_party' | 'show_notes', label: string, selected: Choice = 'NO') {
  const options = [{ name: 'Yes', code: 'YES' }, { name: 'No', code: 'NO' }];
  return `<fieldset data-testid="${key}"><legend>${label}</legend>${options.map(({ name, code }) =>
    `<label class="check"><input type="radio" name="${key}" value="${code}" ${selected === code ? 'checked' : ''}>${name}</label>`
  ).join('')}</fieldset>`;
}

const detailFields = {
  members: [['member_code', 'Member code'], ['member_name', 'Member name']],
  attachments: [['document_name', 'Document name'], ['sensitive_note', 'Private note']],
} as const;

function detailTable(sheet: keyof typeof detailFields, title: string, rows: (Member | Attachment)[], escape: FilingHttp['escapeHtml']) {
  function row(data?: Member | Attachment) {
    const line = data?.line_no;
    const values: Record<string, string | number> = data ?? {};
    return `<fieldset data-line${line === undefined ? '' : `="${line}" data-testid="${sheet}-line-${line}"`}>
      <legend>${line === undefined ? 'Line' : `Line ${line}`}</legend>
      ${detailFields[sheet].map(([key, label]) =>
    `<label>${label}<input data-testid="${key}" value="${escape(values[key] ?? '')}"></label>`).join('')}
    </fieldset>`;
  }
  return `<section data-testid="${sheet}" data-detail="${sheet}"><h2>${title}</h2>
    <div data-detail-rows>${rows.map(row).join('')}</div>
    <label>New line number<input type="number" min="1" step="1" data-testid="${sheet}-new-line" data-new-line></label>
    <button type="button" data-testid="${sheet}-add" data-add-line>Add ${sheet === 'members' ? 'member' : 'attachment'}</button>
    <template>${row()}</template>
  </section>`;
}

function sectionAForm(filing: Filing, escape: FilingHttp['escapeHtml']) {
  const a = filing.sectionA;
  const date = escape(a?.effective_date ?? '');
  const document = escape(a?.supporting_doc ?? '');
  return `${client}<form data-filing="a" action="/filing/${filing.id}/section/a" method="post" aria-label="Section A" novalidate>
    ${radioGroup('has_external_party', 'External party', a?.has_external_party)}
    <fieldset data-condition="has_external_party" ${a?.has_external_party === 'YES' ? '' : 'hidden'}><legend>External party details</legend>
      <label>External party name<input name="external_party_name" data-testid="external_party_name"
        value="${escape(a?.external_party_name ?? '')}"></label>
      <div><span class="field-label">Effective date</span>
        <output data-testid="calendar-display" aria-label="Effective date">${date}</output>
        <input name="effective_date" type="hidden" value="${date}">
        <button type="button" data-testid="effective_date">Choose date</button>
        <button type="button" data-testid="calendar-clear">Clear date</button>
        <dialog data-testid="calendar-panel" aria-label="Choose effective date">
          <label>Calendar month<input type="month" data-testid="calendar-month"></label>
          <div data-calendar-days></div><button type="button" data-close-calendar>Cancel</button>
        </dialog>
      </div>
      <span id="summary-label" class="field-label">Summary notes</span>
      <div contenteditable="true" role="textbox" aria-labelledby="summary-label" aria-multiline="true"
        data-testid="summary_notes">${escape(a?.summary_notes ?? '')}</div>
      <label>Supporting document<input type="file" name="supporting_doc" data-testid="supporting_doc" data-existing="${document}"></label>
      <p data-testid="supporting-doc-name">${document}</p>
      <small>The demo stores only the file name.</small>
    </fieldset>
    ${detailTable('members', 'Members', a?.members ?? [], escape)}
    ${detailTable('attachments', 'Attachments', a?.attachments ?? [], escape)}
    ${hiddenReceipt}${alerts}
    <button type="submit" name="save_mode" value="final" class="primary">Save section A</button>
    <button type="submit" name="save_mode" value="draft">Save draft</button>
  </form>`;
}

function sectionBForm(filing: Filing, escape: FilingHttp['escapeHtml']) {
  const b = filing.sectionB;
  return `${client}<form data-filing="b" action="/filing/${filing.id}/section/b" method="post" aria-label="Section B" novalidate>
    ${radioGroup('show_notes', 'Show notes', b?.show_notes)}
    <fieldset data-condition="show_notes" ${b?.show_notes === 'YES' ? '' : 'hidden'}><legend>Notes</legend>
      <label>Secondary notes<input name="secondary_notes" data-testid="secondary_notes"
        value="${escape(b?.secondary_notes ?? '')}"></label>
    </fieldset>
    ${hiddenReceipt}${alerts}<button type="submit" class="primary">Save section B</button>
  </form>`;
}

function getFiling(id: string) {
  const filing = filings.get(id);
  if (!filing) throw new FilingRequestError(404, 'Filing not found.');
  return filing;
}

export async function serveFilings(req: IncomingMessage, res: ServerResponse, url: URL, http: FilingHttp) {
  const { pathname: path } = url;
  if (!/^\/(?:api\/filings|filing)(?:\/|$)/u.test(path)) return false;
  const { method } = req;
  if (method !== 'GET' && method !== 'POST') throw new FilingRequestError(405, 'Unsupported method.');
  if (method === 'GET' && path === '/api/filings') {
    const reference = url.searchParams.get('correlation_ref');
    if (!reference) throw new FilingRequestError(400, 'Provide a correlation reference.');
    http.json(res, 200, { records: search(reference) });
    return true;
  }
  const readback = method === 'GET' && /^\/api\/filings\/(FLG-\d{4,})$/u.exec(path);
  if (readback) {
    http.json(res, 200, getFiling(readback[1]!));
    return true;
  }
  if (method === 'GET' && path === '/filing/new') {
    http.html(res, 200, http.layout('Create filing', newForm()));
    return true;
  }
  if (method === 'POST' && path === '/filing') {
    const { id } = storeFiling(await http.formBody(req));
    http.json(res, 201, { id });
    return true;
  }

  const matched = /^\/filing\/(FLG-\d{4,})\/(admin|section\/a|section\/b|section\/b-frame)$/u.exec(path);
  if (!matched) throw new FilingRequestError(404, 'Filing page not found.');
  const id = matched[1]!;
  const route = matched[2]!;
  const filing = getFiling(id);
  const section = route === 'admin' ? 'admin' : route === 'section/a' ? 'a' : 'b';
  if (http.role !== 'local' && http.role !== roles[section]) throw new FilingRequestError(403, 'This role cannot open or save this section.');
  function assertEnabled() {
    if (section !== 'admin' && !filing.enabledSections.includes(section)) {
      throw new FilingRequestError(409, 'Enable this section before opening it.');
    }
  }
  assertEnabled();
  if (method === 'GET') {
    if (section === 'admin') http.html(res, 200, http.layout('Filing admin', adminForm(filing)));
    else if (section === 'a') http.html(res, 200, http.layout('Section A', sectionAForm(filing, http.escapeHtml)));
    else if (route === 'section/b-frame') http.html(res, 200, http.layout('Section B form', sectionBForm(filing, http.escapeHtml)));
    else http.html(res, 200, http.layout('Section B', `<iframe title="Section B form" data-testid="filing-section-b-frame"
      width="100%" height="540" src="/filing/${id}/section/b-frame"></iframe>`));
    return true;
  }
  if (route === 'section/b-frame') throw new FilingRequestError(405, 'Submit through the section B form.');

  const data = await http.formBody(req);
  assertEnabled();
  const receipt = { submit_ref: text(data, 'submit_ref'), role: http.role };
  if (section === 'admin') {
    const enableA = checked(data, 'section_a');
    const enableB = checked(data, 'section_b');
    filing.enabledSections = [];
    if (enableA) filing.enabledSections.push('a');
    if (enableB) filing.enabledSections.push('b');
    filing.admin = receipt;
  } else if (section === 'a') filing.sectionA = storeA(data, receipt);
  else filing.sectionB = storeB(data, receipt);
  http.json(res, 200, { id });
  return true;
}

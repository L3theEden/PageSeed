'use strict';

const filingForm = document.querySelector('form[data-filing]');
if (filingForm) {
  const kind = filingForm.dataset.filing;
  const byTestId = id => filingForm.querySelector(`[data-testid="${id}"]`);
  const control = name => filingForm.elements.namedItem(name);
  const error = filingForm.querySelector('[role="alert"]');
  const status = filingForm.querySelector('[role="status"]');
  const calendar = byTestId('calendar-panel');
  const supportingDoc = byTestId('supporting_doc');

  function setDate(value) {
    control('effective_date').value = value;
    byTestId('calendar-display').textContent = value;
  }

  function setFileName(value) {
    supportingDoc.dataset.existing = value;
    byTestId('supporting-doc-name').textContent = value;
  }

  if (supportingDoc) supportingDoc.addEventListener('change', () => setFileName(supportingDoc.files[0]?.name ?? ''));

  for (const panel of filingForm.querySelectorAll('[data-condition]')) {
    const key = panel.dataset.condition;
    for (const radio of byTestId(key).querySelectorAll('input[type="radio"]')) {
      radio.addEventListener('change', () => {
        const reveal = control(key).value === 'YES';
        panel.hidden = !reveal;
        if (reveal) return;
        if (key === 'has_external_party') {
          control('external_party_name').value = '';
          setDate('');
          byTestId('summary_notes').textContent = '';
          supportingDoc.value = '';
          setFileName('');
          if (calendar.open) calendar.close();
        } else control('secondary_notes').value = '';
      });
    }
  }

  if (calendar) {
    const month = byTestId('calendar-month');
    const days = calendar.querySelector('[data-calendar-days]');
    function showDays() {
      days.replaceChildren();
      if (!/^\d{4}-\d{2}$/.test(month.value)) return;
      const last = new Date(`${month.value}-01T00:00:00Z`);
      last.setUTCMonth(last.getUTCMonth() + 1, 0);
      for (let day = 1; day <= last.getUTCDate(); day++) {
        const iso = `${month.value}-${String(day).padStart(2, '0')}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = String(day);
        button.dataset.testid = `calendar-day-${iso}`;
        button.setAttribute('aria-label', iso);
        button.addEventListener('click', () => {
          setDate(iso);
          calendar.close();
        });
        days.append(button);
      }
    }
    byTestId('effective_date').addEventListener('click', () => {
      month.value = (control('effective_date').value || new Date().toISOString()).slice(0, 7);
      showDays();
      calendar.showModal();
    });
    month.addEventListener('input', showDays);
    byTestId('calendar-clear').addEventListener('click', () => setDate(''));
    calendar.querySelector('[data-close-calendar]').addEventListener('click', () => calendar.close());
  }

  for (const detail of filingForm.querySelectorAll('[data-detail]')) {
    const entry = detail.querySelector('[data-new-line]');
    const list = detail.querySelector('[data-detail-rows]');
    detail.querySelector('[data-add-line]').addEventListener('click', () => {
      const line = Number(entry.value);
      if (!Number.isSafeInteger(line) || line < 1 || list.querySelector(`[data-line="${line}"]`)) {
        error.textContent = 'Enter a new, positive line number.';
        error.hidden = false;
        return;
      }
      const row = detail.querySelector('template').content.firstElementChild.cloneNode(true);
      row.dataset.line = String(line);
      row.dataset.testid = `${detail.dataset.detail}-line-${line}`;
      row.querySelector('legend').textContent = `Line ${line}`;
      list.append(row);
      entry.value = '';
      error.hidden = true;
    });
  }

  function detailRows(sheet) {
    return [...byTestId(sheet).querySelectorAll('[data-detail-rows] > [data-line]')].map(row => ({
      line_no: Number(row.dataset.line),
      ...Object.fromEntries([...row.querySelectorAll('input[data-testid]')].map(input => [input.dataset.testid, input.value])),
    }));
  }

  let sending = false;
  filingForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending) return;
    const values = Object.fromEntries(new FormData(filingForm));
    if (control('submit_ref') && !values.submit_ref) values.submit_ref = crypto.randomUUID();
    if (kind === 'admin') {
      values.section_a = control('section_a').checked;
      values.section_b = control('section_b').checked;
    }
    if (kind === 'a') {
      values.supporting_doc = supportingDoc.files[0]?.name ?? supportingDoc.dataset.existing ?? '';
      values.summary_notes = byTestId('summary_notes').innerText;
      values.members = detailRows('members');
      values.attachments = detailRows('attachments');
      values.save_mode = event.submitter?.value || 'final';
    }

    const buttons = [...filingForm.querySelectorAll('button[type="submit"]')];
    sending = true;
    for (const button of buttons) button.disabled = true;
    error.hidden = true;
    status.hidden = true;
    try {
      const response = await fetch(filingForm.action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values),
      });
      const receipt = await response.json();
      if (!response.ok) {
        error.textContent = receipt.error;
        error.hidden = false;
        return;
      }
      if (kind === 'create') {
        const link = byTestId('created-filing');
        link.href = `/filing/${encodeURIComponent(receipt.id)}/admin`;
        link.hidden = false;
        status.textContent = `Created ${receipt.id}`;
      } else {
        control('submit_ref').value = '';
        status.textContent = values.save_mode === 'draft' ? 'Draft saved' : 'Saved';
      }
      status.hidden = false;
    } catch {
      error.textContent = 'Save response could not be confirmed. Check the record before saving again.';
      error.hidden = false;
    } finally {
      sending = false;
      for (const button of buttons) button.disabled = false;
    }
  });
}

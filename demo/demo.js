'use strict';

const form = document.querySelector('form');

if (form) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const error = form.querySelector('[role="alert"]');
    if (submit.disabled) return;
    const values = Object.fromEntries(new FormData(form));
    if (form.elements.active) values.active = form.elements.active.checked;
    if (form.hasAttribute('data-order')) {
      values.items = [...form.querySelectorAll('[data-order-line]')].map(line => ({
        line_no: Number(line.dataset.orderLine),
        sku: line.querySelector('[data-testid="sku"]').value,
        quantity: Number(line.querySelector('[data-testid="quantity"]').value),
      }));
    }

    submit.disabled = true;
    error.hidden = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      const receipt = await response.json();
      if (!response.ok) {
        error.textContent = receipt.error;
        error.hidden = false;
        submit.disabled = false;
        return;
      }
      window.location.assign(`${new URL(form.action).pathname}/${encodeURIComponent(receipt.id)}`);
    } catch {
      error.textContent = 'Save response could not be confirmed. Check for the record before saving again.';
      error.hidden = false;
      submit.disabled = false;
    }
  });
}

function installPicker(name, getUrl, valueChanged) {
  const picker = document.querySelector(`[data-picker="${name}"]`);
  const button = picker.querySelector('[role="combobox"]');
  const list = picker.querySelector('[role="listbox"]');
  const input = picker.querySelector('input');
  const status = picker.querySelector('[role="status"]');
  let request;

  function close() {
    request?.abort();
    request = undefined;
    button.setAttribute('aria-expanded', 'false');
    list.setAttribute('aria-busy', 'false');
    list.hidden = true;
    status.hidden = true;
  }

  function select(code, label) {
    const previous = input.value;
    input.value = code;
    button.dataset.value = code;
    button.textContent = code ? label : `Select ${name}`;
    close();
    if (previous !== code) valueChanged?.(code);
  }

  function renderOptions(options) {
    list.replaceChildren();
    for (const { code, label } of [...options, { code: '', label: 'Clear selection' }]) {
      const option = document.createElement('button');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(input.value === code));
      option.tabIndex = -1;
      option.dataset.testid = `${name}-${code || 'clear'}`;
      option.dataset.code = code;
      option.textContent = label;
      option.addEventListener('click', () => {
        select(code, label);
        button.focus();
      });
      list.append(option);
    }
  }

  function focusOption(index) {
    const options = [...list.querySelectorAll('[role="option"]')];
    options[Math.max(0, Math.min(options.length - 1, index))]?.focus();
  }

  async function open(focusFirstOption = false) {
    if (button.disabled || request) return;
    const controller = new AbortController();
    request = controller;
    list.replaceChildren();
    list.hidden = false;
    list.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-expanded', 'true');
    status.textContent = `Loading ${name} options…`;
    status.hidden = false;
    try {
      const response = await fetch(getUrl(), { signal: controller.signal });
      if (!response.ok) throw new Error('Failed to load locations');
      const { options } = await response.json();
      if (request !== controller) return;
      renderOptions(options);
      status.hidden = true;
      if (focusFirstOption) focusOption(0);
    } catch (error) {
      if (request !== controller) return;
      status.textContent = `Could not load ${name} options. Close and reopen to try again.`;
    } finally {
      if (request === controller) {
        request = undefined;
        list.setAttribute('aria-busy', 'false');
      }
    }
  }

  button.addEventListener('click', () => {
    if (button.getAttribute('aria-expanded') === 'true') close();
    else void open();
  });
  picker.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
      event.preventDefault();
      close();
      button.focus();
    }
    if (event.key === 'Tab') close();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (button.getAttribute('aria-expanded') === 'false') {
        void open(true);
        return;
      }
      const options = [...list.querySelectorAll('[role="option"]')];
      const current = options.indexOf(document.activeElement);
      if (current < 0) focusOption(event.key === 'ArrowDown' ? 0 : options.length - 1);
      else focusOption(current + (event.key === 'ArrowDown' ? 1 : -1));
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!picker.contains(event.target)) close();
  });

  return { button, input, select };
}

if (form?.elements.country) {
  const country = installPicker('country', () => '/api/locations?kind=countries', (code) => {
    city.select('', '');
    city.button.disabled = !code;
  });
  const city = installPicker('city', () => `/api/locations?kind=cities&country=${encodeURIComponent(country.input.value)}`);
}

if (form?.hasAttribute('data-order')) {
  const dialog = form.querySelector('dialog');
  const lineNumber = dialog.querySelector('[data-new-line]');
  const lineError = dialog.querySelector('[data-line-error]');
  const container = form.querySelector('[data-order-lines]');
  const lines = () => [...container.querySelectorAll('[data-order-line]')];

  form.querySelector('[data-add-line]').addEventListener('click', () => {
    lineNumber.value = String(Math.max(0, ...lines().map(line => Number(line.dataset.orderLine))) + 1);
    lineError.hidden = true;
    dialog.showModal();
  });
  dialog.querySelector('[data-cancel-line]').addEventListener('click', () => dialog.close());
  dialog.querySelector('[data-confirm-line]').addEventListener('click', () => {
    const number = Number(lineNumber.value);
    if (!Number.isSafeInteger(number) || number < 1 || lines().some(line => Number(line.dataset.orderLine) === number)) {
      lineError.textContent = 'Choose a unique positive line number.';
      lineError.hidden = false;
      return;
    }
    const line = document.createElement('fieldset');
    line.dataset.orderLine = String(number);
    line.dataset.testid = `line-${number}`;
    line.innerHTML = '<legend></legend><label>SKU<input data-testid="sku"></label>' +
      '<label>Quantity<input type="number" min="1" data-testid="quantity"></label>' +
      '<button type="button" data-remove-line>Remove item</button>';
    line.querySelector('legend').textContent = `Line ${number}`;
    line.querySelector('[data-remove-line]').addEventListener('click', () => line.remove());
    const next = lines().find(row => Number(row.dataset.orderLine) > number);
    container.insertBefore(line, next ?? null);
    dialog.close();
  });
}

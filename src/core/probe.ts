import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import type { Environment } from './module.ts';
import { assertAllowedOrigin } from './route.ts';

type ProbeOptions = {
  environment: Environment;
  attach: Omit<AttachOptions, 'environment' | 'openIfMissing' | 'exactUrlOnly' | 'readOnly'>;
  scope?: string;
};

function routeMetadata(url: URL) {
  const segments = url.pathname.split('/').map(segment =>
    /^(?:[a-z][a-z_-]{0,31}|v[0-9]{1,3})$/i.test(segment) || segment === '' ? segment : undefined);
  return {
    pathname: segments.map(segment => segment ?? '…').join('/'),
    urlPattern: segments.map(segment => segment ?? '*').join('/'),
  };
}

export async function probePage({ environment, attach, scope }: ProbeOptions) {
  assertAllowedOrigin(attach.url, environment);
  const target = new URL(attach.url);
  const connection = await connectAttachedPage({
    ...attach, url: target.href, environment, exactUrlOnly: true, readOnly: true,
  });
  const { page } = connection;
  try {
    assertAllowedOrigin(page.url(), environment);
    attach.signal?.throwIfAborted();
    const result = await page.evaluate(({ targetUrl, scope }) => {
      // Navigation can win the race between the host-side check and evaluation.
      if (location.href !== targetUrl) return { status: 'target-changed' } as const;
      const target = new URL(targetUrl);
      const requestDetails = [target.search, target.hash, ...target.searchParams.values()]
        .filter(value => value.length > 0).sort((left, right) => right.length - left.length);
      const controlSelector = 'input, select, textarea, button, [contenteditable]:not([contenteditable="false"]), ' +
        '[role~="textbox"], [role~="searchbox"], [role~="spinbutton"], [role~="button"], [role~="checkbox"], ' +
        '[role~="radio"], [role~="switch"], [role~="combobox"], [role~="listbox"], [role~="slider"]';
      const regionSelector = '[role="alert"], [role="status"], [aria-live]:not([aria-live="off"])';
      const formSelector = 'form, [role~="form"]';
      let roots: Element[];
      try {
        roots = scope === undefined ? [document.body] : [...document.querySelectorAll(scope)];
      } catch {
        return { status: 'invalid-scope' } as const;
      }
      if (roots.length === 0) return { status: 'missing-scope' } as const;

      function redactRequestDetails(value: string) {
        return requestDetails.reduce((result, detail) => result.replaceAll(detail, '[已脱敏]'), value);
      }

      function clean(value: string | null | undefined) {
        return value == null ? undefined :
          redactRequestDetails(value).replace(/\p{C}/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 160) || undefined;
      }

      function visible(element: Element) {
        return element.getClientRects().length > 0 &&
          !element.closest('[hidden], [aria-hidden="true"]') &&
          element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      }

      function select(selector: string) {
        return [...new Set(roots.flatMap(root => [
          ...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector),
        ]))].filter(visible);
      }

      function labelText(element: Element) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const parts: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const excluded = node.parentElement?.closest(`${controlSelector}, ${regionSelector}, [hidden], [aria-hidden="true"]`);
          if (excluded && excluded !== element && element.contains(excluded)) continue;
          parts.push(node.nodeValue ?? '');
        }
        return clean(parts.join(' '));
      }

      function name(element: Element) {
        const referenceText = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/u).flatMap(id => {
          const reference = document.getElementById(id);
          if (!reference || reference.matches(`${controlSelector}, ${regionSelector}`)) return [];
          return labelText(reference) ?? [];
        }).join(' ');
        const labels = 'labels' in element ? element.labels as NodeListOf<HTMLLabelElement> | null : null;
        return clean(referenceText) ?? clean(element.getAttribute('aria-label')) ??
          clean(labels ? [...labels].flatMap(label => labelText(label) ?? []).join(' ') : undefined);
      }

      function attributes(element: Element) {
        return {
          tag: element.localName,
          role: clean(element.getAttribute('role')),
          id: clean(element.getAttribute('id')),
          name: clean(element.getAttribute('name')),
          testId: clean(element.getAttribute('data-testid')),
        };
      }

      function nativeRole(element: Element, type: string | undefined) {
        if (element instanceof HTMLTextAreaElement) return 'textbox';
        if (element instanceof HTMLButtonElement) return 'button';
        if (element instanceof HTMLSelectElement) return element.multiple || element.size > 1 ? 'listbox' : 'combobox';
        if (!(element instanceof HTMLInputElement)) return undefined;
        if (type === 'checkbox' || type === 'radio') return type;
        if (type === 'number') return 'spinbutton';
        if (type === 'range') return 'slider';
        if (type === 'search') return 'searchbox';
        if (type && ['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
        if (type && ['text', 'email', 'tel', 'url'].includes(type)) return 'textbox';
      }

      const forms = select(formSelector);
      const controlElements = select(controlSelector).filter(element =>
        !(element instanceof HTMLInputElement && element.type === 'hidden'));
      const errorTargets = controlElements.flatMap(element =>
        (element.getAttribute('aria-errormessage') ?? '').split(/\s+/u).flatMap(id => {
          const target = document.getElementById(id);
          return target && visible(target) && roots.some(root => root.contains(target)) ? [target] : [];
        }));
      return {
        status: 'ok',
        metadata: {
          title: clean(document.title),
          headings: select('h1,h2,h3,h4,h5,h6,[role~="heading"]').map(element => ({
            ...attributes(element),
            level: clean(element.getAttribute('aria-level')) ?? (/^h[1-6]$/u.test(element.localName) ? element.localName.slice(1) : undefined),
            label: name(element) ?? labelText(element),
          })),
          forms: forms.map((form, formIndex) => ({ ...attributes(form), role: 'form', formIndex, label: name(form) })),
          controls: controlElements.map(element => {
            const attrs = attributes(element);
            const type = element instanceof HTMLInputElement ? element.type : clean(element.getAttribute('type'));
            const parent = ('form' in element ? element.form as HTMLFormElement | null : null) ?? element.closest(formSelector);
            const formIndex = parent ? forms.indexOf(parent) : -1;
            const role = attrs.role ?? nativeRole(element, type);
            return {
              ...attrs, role, type,
              formIndex: formIndex >= 0 ? formIndex : undefined,
              label: name(element) ?? (role === 'button' ? labelText(element) : undefined),
              placeholder: clean(element.getAttribute('placeholder') ?? element.getAttribute('aria-placeholder')),
              required: element.matches(':required') || element.getAttribute('aria-required') === 'true',
              disabled: element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true',
              options: element instanceof HTMLSelectElement ? [...element.options].map(option => ({
                label: clean(option.label),
                value: redactRequestDetails(option.getAttribute('value') ?? option.text),
              })) : undefined,
            };
          }),
          validationRegions: [...new Set([...select(regionSelector), ...errorTargets])].map(element => ({
            ...attributes(element),
            live: clean(element.getAttribute('aria-live')),
          })),
        },
      } as const;
    }, { targetUrl: target.href, scope }).catch(error => {
      attach.signal?.throwIfAborted();
      assertAllowedOrigin(page.url(), environment);
      throw new Error('页面结构读取失败，请确认目标标签页仍然打开。', { cause: error });
    });
    assertAllowedOrigin(page.url(), environment);
    attach.signal?.throwIfAborted();
    if (page.url() !== target.href || result.status === 'target-changed') {
      throw new Error('目标标签页已切换，请确认后再探测。');
    }
    if (result.status === 'invalid-scope') throw new Error('--scope 需要有效的 CSS 选择器。');
    if (result.status === 'missing-scope') throw new Error('--scope 未匹配页面元素。');
    return { ...routeMetadata(target), ...result.metadata };
  } finally {
    await connection.disconnect().catch(() => {});
  }
}

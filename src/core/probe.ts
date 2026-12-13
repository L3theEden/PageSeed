import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import type { Environment } from './module.ts';
import { assertAllowedOrigin, dynamicSegments, parseRoutePath, sanitizePathSegments, staticPathSegmentPattern } from './route.ts';

type ProbeOptions = {
  environment: Environment;
  attach: Omit<AttachOptions, 'environment' | 'openIfMissing' | 'exactUrlOnly' | 'readOnly'>;
  patterns?: readonly string[];
  scope?: string;
  noFrames?: boolean;
};

interface ProbeFrame {
  framePath: readonly string[];
  origin?: string;
  crossOrigin: boolean;
  skipped?: boolean;
}

function routeMetadata(url: URL, privateParts: readonly string[]) {
  const { pathname, hashPath } = parseRoutePath(url);
  const path = sanitizePathSegments(pathname, privateParts);
  if (hashPath === undefined) return path;
  const hash = sanitizePathSegments(hashPath, privateParts);
  return {
    pathname: `${path.pathname}#${hash.pathname}`,
    urlPattern: `${path.urlPattern}#${hash.urlPattern}`,
  };
}

export async function probePage({ environment, attach, patterns, scope, noFrames = false }: ProbeOptions) {
  assertAllowedOrigin(attach.url, environment);
  const target = new URL(attach.url);
  const privateParts = dynamicSegments(target, patterns);
  const connection = await connectAttachedPage({
    ...attach, url: target.href, environment, exactUrlOnly: true, readOnly: true,
  });
  const { page } = connection;
  try {
    assertAllowedOrigin(page.url(), environment);
    attach.signal?.throwIfAborted();
    const result = await page.evaluate(({ targetUrl, scope, noFrames, staticSegment, privateParts }) => {
      // Navigation can win the race between the host-side check and evaluation.
      if (location.href !== targetUrl) return { status: 'target-changed' } as const;
      const target = new URL(targetUrl);
      const staticPathSegment = new RegExp(staticSegment.source, staticSegment.flags);
      const controlSelector = 'input, select, textarea, button, [contenteditable]:not([contenteditable="false"]), ' +
        '[role~="textbox"], [role~="searchbox"], [role~="spinbutton"], [role~="button"], [role~="checkbox"], ' +
        '[role~="radio"], [role~="switch"], [role~="combobox"], [role~="listbox"], [role~="slider"]';
      const regionSelector = '[role="alert"], [role="status"], [aria-live]:not([aria-live="off"])';
      const formSelector = 'form, [role~="form"]';
      let roots: Element[];
      try {
        roots = scope === undefined ? (document.body ? [document.body] : []) : [...document.querySelectorAll(scope)];
      } catch {
        return { status: 'invalid-scope' } as const;
      }
      if (roots.length === 0) return { status: 'missing-scope' } as const;

      function visible(element: Element) {
        return element.getClientRects().length > 0 &&
          !element.closest('[hidden], [aria-hidden="true"]') &&
          element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      }

      function requestDetailsPattern(urls: readonly URL[]) {
        const details = new Set<string>();
        function decoded(raw: string) {
          try {
            return decodeURIComponent(raw);
          } catch {
            return raw;
          }
        }
        function remember(raw: string) {
          if (!raw) return;
          const value = decoded(raw);
          details.add(raw);
          details.add(value);
          details.add(encodeURIComponent(value.toWellFormed()));
          details.add(new URLSearchParams([['', value]]).toString().slice(1));
        }
        function rememberQuery(query: string) {
          const parameters = query.replace(/^\?/, '');
          if (!parameters) return;
          remember(query);
          for (const parameter of parameters.split('&')) {
            const equals = parameter.indexOf('=');
            if (equals >= 0) remember(parameter.slice(equals + 1));
          }
          for (const value of new URLSearchParams(parameters).values()) remember(value);
        }
        function rememberFragmentParameters(fragment: string) {
          const normalized = fragment.replace(/%(?:25)*3d/gi, '=').replace(/%(?:25)*3f/gi, '?')
            .replace(/%(?:25)*26/gi, '&');
          for (const candidate of new Set([fragment, normalized])) {
            const equals = candidate.indexOf('=');
            if (equals === -1) continue;
            const queryStart = candidate.indexOf('?');
            rememberQuery(queryStart >= 0 && queryStart < equals ? candidate.slice(queryStart) : candidate);
          }
        }
        privateParts.forEach(remember);
        for (const url of urls) {
          for (const segment of url.pathname.split('/')) if (segment && !staticPathSegment.test(segment)) remember(segment);
          rememberQuery(url.search);
          const fragment = url.hash.slice(1);
          if (!fragment.startsWith('/')) {
            remember(url.hash);
            // OAuth callbacks may reflect a value without its surrounding fragment.
            rememberFragmentParameters(fragment);
            continue;
          }
          const queryStart = fragment.indexOf('?');
          if (queryStart >= 0) {
            const query = fragment.slice(queryStart);
            remember(query);
            rememberFragmentParameters(query);
          }
          const path = queryStart >= 0 ? fragment.slice(0, queryStart) : fragment;
          for (const segment of path.split('/')) {
            if (!segment || staticPathSegment.test(segment)) continue;
            remember(segment);
            rememberFragmentParameters(segment);
          }
        }
        if (!details.size) return undefined;
        const alternatives = [...details].sort((left, right) => right.length - left.length)
          .map(detail => detail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        return new RegExp(alternatives.join('|'), 'g');
      }

      function scanDocument(doc: Document, view: Window & typeof globalThis, roots: readonly Element[], path: readonly string[]) {
        const requestDetails = requestDetailsPattern([target, new URL(doc.URL)]);
        const framePath = path.length ? path : undefined;

        function redactRequestDetails(value: string) {
          return requestDetails ? value.replace(requestDetails, '[已脱敏]') : value;
        }

        function clean(value: string | null | undefined) {
          return value == null ? undefined :
            redactRequestDetails(value).replace(/\p{C}/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 160) || undefined;
        }

        function select(selector: string) {
          return [...new Set(roots.flatMap(root => [
            ...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector),
          ]))].filter(visible);
        }

        function labelText(element: Element) {
          const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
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
            const reference = doc.getElementById(id);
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
            framePath,
          };
        }

        function nativeRole(element: Element, type: string | undefined) {
          if (element instanceof view.HTMLTextAreaElement) return 'textbox';
          if (element instanceof view.HTMLButtonElement) return 'button';
          if (element instanceof view.HTMLSelectElement) return element.multiple || element.size > 1 ? 'listbox' : 'combobox';
          if (!(element instanceof view.HTMLInputElement)) return undefined;
          if (type === 'checkbox' || type === 'radio') return type;
          if (type === 'number') return 'spinbutton';
          if (type === 'range') return 'slider';
          if (type === 'search') return 'searchbox';
          if (type && ['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
          if (type && ['text', 'email', 'tel', 'url'].includes(type)) return 'textbox';
        }

        const forms = select(formSelector);
        const controlElements = select(controlSelector).filter(element =>
          !(element instanceof view.HTMLInputElement && element.type === 'hidden'));
        const errorTargets = controlElements.flatMap(element =>
          (element.getAttribute('aria-errormessage') ?? '').split(/\s+/u).flatMap(id => {
            const target = doc.getElementById(id);
            return target && visible(target) && roots.some(root => root.contains(target)) ? [target] : [];
          }));
        const iframes = noFrames ? [] : select('iframe').filter((element): element is HTMLIFrameElement =>
          element instanceof view.HTMLIFrameElement);
        const frameNames = iframes.map((frame, index) =>
          ['data-testid', 'name', 'id', 'title'].map(attribute => clean(frame.getAttribute(attribute))).find(Boolean) ?? `iframe[${index}]`);
        const seenNames = new Set<string>();
        const children = iframes.map((frame, index) => {
          const name = frameNames[index]!;
          let segment = name;
          for (let suffix = 2; seenNames.has(segment) || segment !== name && frameNames.includes(segment); suffix++) {
            segment = `${name}#${suffix}`;
          }
          seenNames.add(segment);
          return { frame, framePath: [...path, segment] };
        });
        return {
          children,
          metadata: {
            title: clean(doc.title),
            headings: select('h1,h2,h3,h4,h5,h6,[role~="heading"]').map(element => ({
              ...attributes(element),
              level: clean(element.getAttribute('aria-level')) ?? (/^h[1-6]$/u.test(element.localName) ? element.localName.slice(1) : undefined),
              label: name(element) ?? labelText(element),
            })),
            forms: forms.map((form, formIndex) => ({ ...attributes(form), role: 'form', formIndex, label: name(form) })),
            controls: controlElements.map(element => {
              const attrs = attributes(element);
              const type = element instanceof view.HTMLInputElement ? element.type : clean(element.getAttribute('type'));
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
                options: element instanceof view.HTMLSelectElement ? [...element.options].map(option => ({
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
        };
      }

      const main = scanDocument(document, window, roots, []);
      const frames: ProbeFrame[] = [];
      function sameOriginFrame(frame: HTMLIFrameElement) {
        try {
          const doc = frame.contentDocument;
          const view = doc?.defaultView;
          if (doc && view?.origin === target.origin) return { doc, view };
        } catch {
          // A frame may have switched origins while the top-level document stayed open.
        }
      }
      function visit(children: typeof main.children) {
        for (const { frame, framePath } of children) {
          const sameOrigin = sameOriginFrame(frame);
          if (!sameOrigin) {
            frames.push({ framePath, crossOrigin: true, skipped: true });
            continue;
          }
          const { doc, view } = sameOrigin;
          if (!doc.body) {
            frames.push({ framePath, origin: target.origin, crossOrigin: false, skipped: true });
            continue;
          }
          frames.push({ framePath, origin: target.origin, crossOrigin: false });
          const child = scanDocument(doc, view, [doc.body], framePath);
          main.metadata.headings.push(...child.metadata.headings);
          main.metadata.forms.push(...child.metadata.forms);
          main.metadata.controls.push(...child.metadata.controls);
          main.metadata.validationRegions.push(...child.metadata.validationRegions);
          visit(child.children);
        }
      }
      visit(main.children);
      return { status: 'ok', metadata: { ...main.metadata, frames } } as const;
    }, { targetUrl: target.href, scope, noFrames, privateParts,
      staticSegment: { source: staticPathSegmentPattern.source, flags: staticPathSegmentPattern.flags } }).catch(error => {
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
    return { ...routeMetadata(target, privateParts), ...result.metadata };
  } finally {
    await connection.disconnect().catch(() => {});
  }
}

export type ProbeMetadata = Awaited<ReturnType<typeof probePage>>;
export type ProbeControl = ProbeMetadata['controls'][number];

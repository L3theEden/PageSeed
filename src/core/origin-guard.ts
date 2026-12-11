import type { Dialog, Frame, Page } from '@playwright/test';
import type { Environment } from './module.ts';
import { masked } from './redact.ts';
import { assertAllowedOrigin } from './route.ts';

export function createOriginGuard(environment: Environment | undefined, disconnect: () => void,
  checkAdditionalOrigin?: (url: string) => void) {
  let failure: Error | undefined;

  function assert(url: string) {
    if (failure) throw failure;
    if (!environment) return;
    try {
      assertAllowedOrigin(url, environment);
      checkAdditionalOrigin?.(url);
    } catch (error) {
      failure = error as Error;
      throw error;
    }
  }

  function watch(page: Page, reportDialog: (detail: { type: string; message: string; response: string }) => void,
    sensitive: () => boolean) {
    const check = (url: string) => {
      try {
        assert(url);
        return true;
      } catch {
        disconnect();
        return false;
      }
    };
    const dialogListener = (dialog: Dialog) => {
      if (!check(page.url())) return;
      const type = dialog.type();
      const message = sensitive() ? masked : dialog.message();
      const operation = type === 'alert' ? dialog.accept() : dialog.dismiss();
      void operation.catch(() => undefined);
      reportDialog({ type, message, response: type === 'alert' ? 'acknowledged' : 'dismissed' });
    };
    const navigationListener = (frame: Frame) => {
      if (frame === page.mainFrame()) check(frame.url());
    };
    page.on('dialog', dialogListener);
    if (environment) page.on('framenavigated', navigationListener);
    return () => {
      page.off('dialog', dialogListener);
      if (environment) page.off('framenavigated', navigationListener);
    };
  }

  return { assert, watch, get failure() { return failure; } };
}

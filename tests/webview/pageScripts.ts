// For a test file that imports a webview's page script afresh in each test
// (vi.resetModules, then import). The script adds listeners to the window and the
// document and starts timers, and nothing takes them away when the test ends: the
// copy goes on answering the next test's events and writing to its page. A zoom timer
// left that way once changed the page number under the next PDF test, on the Linux
// runner only, where timers are finer than on Windows.
//
// Call isolatePageScripts() once at the top of the file, before its own hooks, so
// that it is watching when the script is imported.
import { afterEach, beforeEach } from 'vitest';

type Listener = EventListenerOrEventListenerObject | null;
type Options = boolean | AddEventListenerOptions;

export function isolatePageScripts(): void {
  let undo: Array<() => void> = [];

  beforeEach(() => {
    // Off once the test has ended: whatever still holds one of these wrappers then
    // gets the real function.
    let live = true;
    const restore: Array<() => void> = [];

    for (const target of [window, document] as EventTarget[]) {
      const own = Object.hasOwn(target, 'addEventListener');
      const add = target.addEventListener;
      target.addEventListener = (type: string, listener: Listener, options?: Options): void => {
        add.call(target, type, listener, options);
        if (live) {
          undo.push(() => target.removeEventListener(type, listener, options));
        }
      };
      restore.push(() => {
        if (own) {
          target.addEventListener = add;
        } else {
          Reflect.deleteProperty(target, 'addEventListener');
        }
      });
    }

    const pending = new Map<unknown, () => void>();
    const { setTimeout: later, clearTimeout: cancel, requestAnimationFrame: nextFrame } = window;
    const timeout = (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (!live || typeof callback !== 'function') {
        return later(callback, ms, ...args);
      }
      const run = (): void => {
        pending.delete(id);
        callback(...args);
      };
      const id = later(run, ms);
      pending.set(id, run);
      return id;
    };
    window.setTimeout = timeout as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      pending.delete(id);
      cancel(id);
    }) as typeof window.clearTimeout;
    window.requestAnimationFrame = (callback: FrameRequestCallback): number =>
      live ? nextFrame((time) => live && callback(time)) : nextFrame(callback);
    restore.push(() => {
      window.setTimeout = later;
      window.clearTimeout = cancel;
      window.requestAnimationFrame = nextFrame;
    });

    undo.push(() => {
      live = false;
      // Timers are run now, not dropped: jsdom's animation frames are on one of them,
      // and none would come again. What one of them starts is left to run.
      for (const [id, run] of [...pending]) {
        cancel(id as number);
        try {
          run();
        } catch {
          // Its page is gone; nothing was waiting for it.
        }
      }
      pending.clear();
      restore.forEach((step) => step());
    });
  });

  afterEach(() => {
    undo.forEach((step) => step());
    undo = [];
  });
}

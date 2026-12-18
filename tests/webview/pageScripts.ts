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

/**
 * How many times over the timers are run out: each round runs what the round before
 * started (a resize debounce starts a zoom debounce). A page whose timer restarts itself
 * for ever is told so instead of being left running.
 */
const MAX_ROUNDS = 20;

export function isolatePageScripts(): void {
  let end = (): void => undefined;
  beforeEach(() => {
    end = watchPageScript();
  });
  afterEach(() => {
    const ending = end;
    end = () => undefined;
    ending();
  });
}

/** Records what a page script adds from now on, and returns what undoes it. */
export function watchPageScript(): () => void {
  // 'test' while the test runs, 'ending' while its timers are run out, 'over' after:
  // whatever still holds one of these wrappers then gets the real function.
  let phase = 'test' as 'test' | 'ending' | 'over';
  const restore: Array<() => void> = [];

  const removals: Array<() => void> = [];
  for (const target of [window, document] as EventTarget[]) {
    const own = Object.hasOwn(target, 'addEventListener');
    const add = target.addEventListener;
    target.addEventListener = (type: string, listener: Listener, options?: Options): void => {
      add.call(target, type, listener, options);
      if (phase !== 'over') {
        removals.push(() => target.removeEventListener(type, listener, options));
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
    if (phase === 'over' || typeof callback !== 'function') {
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
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    if (phase === 'over') {
      return nextFrame(callback);
    }
    // A frame asked for while the timers are run out has no test to draw for.
    return phase === 'test' ? nextFrame((time) => phase === 'test' && callback(time)) : 0;
  };
  restore.push(() => {
    window.setTimeout = later;
    window.clearTimeout = cancel;
    window.requestAnimationFrame = nextFrame;
  });

  return () => {
    phase = 'ending';
    // Timers are run now, not dropped: jsdom's animation frames are on one of them, and
    // none would come again. One that a timer starts, or cancels, is still seen here.
    let rounds = 0;
    while (pending.size > 0 && rounds < MAX_ROUNDS) {
      rounds++;
      for (const [id, run] of [...pending]) {
        if (!pending.has(id)) {
          continue; // cancelled by one that ran before it
        }
        cancel(id as number);
        try {
          run();
        } catch {
          // Its page is gone; nothing was waiting for it.
        }
      }
    }
    const restarting = pending.size;
    for (const id of pending.keys()) {
      cancel(id as number);
    }
    pending.clear();
    removals.forEach((remove) => remove());
    restore.forEach((step) => step());
    phase = 'over';
    if (restarting > 0) {
      throw new Error(
        `${restarting} timer(s) of the page script were still restarting after ${MAX_ROUNDS} rounds. ` +
          'Stop what starts them before the test ends.',
      );
    }
  };
}

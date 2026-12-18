// The cleanup that preview test files rely on (tests/webview/pageScripts.ts), on its own.
import { describe, expect, it, vi } from 'vitest';
import { watchPageScript } from './webview/pageScripts';

describe('watchPageScript', () => {
  it('removes the listeners added while it watched, capture ones included', () => {
    const end = watchPageScript();
    const heard: string[] = [];
    window.addEventListener('message', () => heard.push('window'));
    document.addEventListener('click', () => heard.push('capture'), true);
    document.addEventListener('click', () => heard.push('options'), { capture: true });
    document.body.click();
    window.dispatchEvent(new MessageEvent('message'));
    expect(heard).toEqual(['capture', 'options', 'window']);
    end();
    document.body.click();
    window.dispatchEvent(new MessageEvent('message'));
    expect(heard).toHaveLength(3);
  });

  it('runs out a pending timer, and the timers that one starts', () => {
    const before = window.setTimeout;
    const end = watchPageScript();
    const ran: string[] = [];
    setTimeout(() => {
      ran.push('resize');
      setTimeout(() => {
        ran.push('zoom');
        setTimeout(() => ran.push('label'), 120);
      }, 120);
    }, 120);
    end();
    expect(ran).toEqual(['resize', 'zoom', 'label']);
    expect(window.setTimeout).toBe(before);
  });

  it('does not run a timer that an earlier one cancelled', () => {
    const end = watchPageScript();
    const ran: string[] = [];
    let second = 0;
    setTimeout(() => {
      ran.push('first');
      clearTimeout(second);
    }, 50);
    second = window.setTimeout(() => ran.push('second'), 60);
    end();
    expect(ran).toEqual(['first']);
  });

  it('drops a frame asked for while the timers are run out, and one still due', async () => {
    const end = watchPageScript();
    const drawn: string[] = [];
    requestAnimationFrame(() => drawn.push('due'));
    setTimeout(() => requestAnimationFrame(() => drawn.push('asked for late')), 50);
    end();
    // Frames still work afterwards, for the next test.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(drawn).toEqual([]);
  });

  it('says so when a timer keeps restarting itself, and stops it', async () => {
    const end = watchPageScript();
    const tick = vi.fn(() => void setTimeout(tick, 1));
    setTimeout(tick, 1);
    expect(end).toThrow(/still restarting/);
    const count = tick.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(tick).toHaveBeenCalledTimes(count);
  });
});

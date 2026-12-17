// Regression coverage for the sound-copy swap in src/webview/video.ts keeping
// the reader's playback speed. Assigning `src` runs the media load algorithm,
// which puts `playbackRate` back to `defaultPlaybackRate`, so a reader at 2x
// used to land on the copy at 1x. jsdom implements none of that algorithm, so
// the test plays the spec's part by hand: it resets the rate itself before the
// new source's `loadedmetadata`, which is exactly the moment the webview has to
// put it back.
//
// The real module is imported, after the DOM it expects (the ids written by
// src/videoEditor.ts's html()) and the globals it reaches for at the top level
// are in place: acquireVsCodeApi, and a ResizeObserver stub since jsdom has
// none. HTMLMediaElement play/pause/load are stubbed for the same reason.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolatePageScripts } from './webview/pageScripts';

const BODY = `
  <div id="mc-stage" hidden><video id="mc-video"></video></div>
  <div id="mc-error" hidden></div>
  <div id="mc-notice" hidden></div>
  <div id="mc-status"></div>
  <div id="mc-menu" hidden></div>
  <div id="mc-toast" hidden></div>`;

const play = vi.fn(() => Promise.resolve());
let posted = vi.fn();

isolatePageScripts();

beforeEach(() => {
  vi.resetModules();
  document.body.className = 'mc-video';
  document.body.dataset.mcSrc = 'https://file.test/clip.mp4';
  document.body.dataset.mcProxySrc = 'https://file.test/proxy.mp4';
  document.body.innerHTML = BODY;
  play.mockClear();
  posted = vi.fn();
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: posted,
    getState: () => undefined,
    setState: vi.fn(),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  HTMLMediaElement.prototype.play = play;
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Deliver a host message the way the webview receives it. */
function fromHost(data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin: window.origin }));
}

const load = (source: 'file' | 'proxy', extra: Record<string, unknown> = {}) => ({
  type: 'load',
  source,
  name: 'clip.mp4',
  path: '/videos/clip.mp4',
  size: 1,
  autoplay: false,
  loop: false,
  ...extra,
});

describe('video webview sound-copy swap', () => {
  it('keeps the playback rate, position and playing state across the swap', async () => {
    await import('../src/webview/video');
    const video = document.getElementById('mc-video') as HTMLVideoElement;

    fromHost(load('file'));
    expect(video.src).toBe('https://file.test/clip.mp4');
    // jsdom loads nothing, so fake an original that has metadata and is playing
    // at 2x, three seconds in.
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    Object.defineProperty(video, 'currentTime', { value: 3, writable: true, configurable: true });
    video.playbackRate = 2;

    fromHost(load('proxy', { proxyNote: 'ffmpeg copy · sound re-encoded to MP3' }));
    expect(video.src).toBe('https://file.test/proxy.mp4');
    // What the browser does when the new source starts loading.
    video.playbackRate = 1;
    video.currentTime = 0;
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.playbackRate).toBe(2);
    expect(video.currentTime).toBe(3);
    expect(play).toHaveBeenCalled();
  });
});

describe('video webview autoplay', () => {
  const refused = () =>
    Promise.reject(Object.assign(new Error('play() needs a gesture'), { name: 'NotAllowedError' }));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  async function openAutoplay(firstPlay: () => Promise<void>): Promise<HTMLVideoElement> {
    await import('../src/webview/video');
    const video = document.getElementById('mc-video') as HTMLVideoElement;
    play.mockImplementationOnce(firstPlay);
    fromHost(load('file', { autoplay: true }));
    // The attempt waits for metadata, and does not use the autoplay attribute.
    expect(video.autoplay).toBe(false);
    expect(play).not.toHaveBeenCalled();
    video.dispatchEvent(new Event('loadedmetadata'));
    await tick();
    return video;
  }

  it('plays with sound when the browser allows it', async () => {
    const video = await openAutoplay(() => Promise.resolve());
    expect(play).toHaveBeenCalledTimes(1);
    expect(video.muted).toBe(false);
    expect(document.getElementById('mc-toast')?.hidden).toBe(true);
  });

  it('falls back to muted, then unmutes on the first click', async () => {
    const video = await openAutoplay(refused);
    expect(play).toHaveBeenCalledTimes(2);
    expect(video.muted).toBe(true);
    expect(document.getElementById('mc-toast')?.textContent).toContain('Playing muted');

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await tick();
    expect(video.muted).toBe(false);
  });

  it('still unmutes on the first click after the sound copy swaps in', async () => {
    const video = await openAutoplay(refused);
    expect(video.muted).toBe(true);

    // The muted autoplay of an AAC file is exactly what the sound copy replaces,
    // so the click the toast promised has to survive the swap.
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
    fromHost(
      load('proxy', {
        autoplay: true,
        proxyNote: 'ffmpeg copy · sound re-encoded to MP3',
      }),
    );
    video.dispatchEvent(new Event('loadedmetadata'));
    await tick();
    expect(video.muted).toBe(true);

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await tick();
    expect(video.muted).toBe(false);
  });

  it('leaves a pause alone when it cancels the pending autoplay', async () => {
    await import('../src/webview/video');
    const video = document.getElementById('mc-video') as HTMLVideoElement;
    let reject: (err: Error) => void = () => undefined;
    play.mockImplementationOnce(
      () => new Promise<void>((_resolve, rejectPlay) => (reject = rejectPlay)),
    );
    fromHost(load('file', { autoplay: true }));
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(play).toHaveBeenCalledTimes(1);

    // The reader pauses (the play button, or Space) while the first play() is
    // still waiting for frames, and the pause rejects that promise with
    // AbortError, as the spec requires. Paused on the element itself: modules
    // booted by earlier tests still listen on the shared document.
    video.pause();
    reject(Object.assign(new Error('interrupted by pause()'), { name: 'AbortError' }));
    await tick();

    expect(play).toHaveBeenCalledTimes(1);
    expect(video.muted).toBe(false);
    expect(document.getElementById('mc-toast')?.textContent).not.toContain('Playing muted');
  });

  it('does not override a mute the reader changed themselves', async () => {
    const video = await openAutoplay(refused);
    expect(video.muted).toBe(true);

    // The reader presses the speaker, which toggles muted and reports it.
    video.muted = false;
    video.dispatchEvent(new Event('volumechange'));
    video.muted = true;
    video.dispatchEvent(new Event('volumechange'));

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await tick();
    expect(video.muted).toBe(true);
  });
});

describe('video webview volume', () => {
  const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
  const savedVolumes = () =>
    posted.mock.calls
      .map(([msg]) => msg as { type: string; key?: string; value?: unknown })
      .filter((msg) => msg.type === 'updateSetting' && msg.key === 'video.volume')
      .map((msg) => msg.value);

  async function open(extra: Record<string, unknown> = {}): Promise<HTMLVideoElement> {
    await import('../src/webview/video');
    fromHost(load('file', extra));
    return document.getElementById('mc-video') as HTMLVideoElement;
  }

  const key = (k: string) =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

  it('opens at the remembered level without saving it back', async () => {
    const video = await open({ volume: 40 });
    expect(video.volume).toBeCloseTo(0.4);
    await tick(600);
    expect(savedVolumes()).toEqual([]);
  });

  it('opens at full volume when the host sends no level', async () => {
    const video = await open();
    expect(video.volume).toBe(1);
  });

  it('steps 10% with Up and Down, unmutes, and saves the level once', async () => {
    const video = await open({ volume: 50 });
    video.muted = true;
    key('ArrowUp');
    key('ArrowUp');
    expect(video.volume).toBeCloseTo(0.7);
    expect(video.muted).toBe(false);
    expect(document.getElementById('mc-toast')?.textContent).toBe('Volume 70%');
    key('ArrowDown');
    await tick(600);
    expect(savedVolumes()).toEqual([60]);
  });

  it('Left and Right seek five seconds outside review mode', async () => {
    const video = await open();
    Object.defineProperty(video, 'duration', { value: 20, configurable: true });
    video.currentTime = 8;
    key('ArrowRight');
    expect(video.currentTime).toBe(13);
    key('ArrowLeft');
    key('ArrowLeft');
    expect(video.currentTime).toBe(3);
  });

  it('clamps at the ends', async () => {
    const video = await open({ volume: 95 });
    key('ArrowUp');
    expect(video.volume).toBe(1);
    video.volume = 0.05;
    key('ArrowDown');
    expect(video.volume).toBe(0);
  });

  it('turns the wheel over the picture into volume, 5% a notch', async () => {
    const video = await open({ volume: 50 });
    const down = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    video.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(video.volume).toBeCloseTo(0.45);
    video.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true }));
    expect(video.volume).toBeCloseTo(0.55);
  });

  it('leaves the wheel alone off the picture', async () => {
    const video = await open({ volume: 50 });
    const stage = document.getElementById('mc-stage') as HTMLDivElement;
    const wheel = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    stage.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    expect(video.volume).toBe(0.5);
  });

  it('the speaker button mutes and unmutes, and its icon and label follow', async () => {
    const video = await open({ volume: 60 });
    const speaker = document.querySelector('.mc-video-speaker') as HTMLButtonElement;
    const slider = document.querySelector('.mc-video-volume-slider') as HTMLInputElement;
    await tick();
    expect(speaker.getAttribute('aria-label')).toBe('Mute (m)');
    expect(slider.value).toBe('60');
    speaker.click();
    await tick();
    expect(video.muted).toBe(true);
    expect(speaker.getAttribute('aria-pressed')).toBe('true');
    expect(speaker.getAttribute('aria-label')).toBe('Unmute (m)');
    expect(slider.value).toBe('0');
    speaker.click();
    await tick();
    expect(video.muted).toBe(false);
    expect(slider.value).toBe('60');
  });

  it('the slider sets the level and unmutes', async () => {
    const video = await open({ volume: 60 });
    const slider = document.querySelector('.mc-video-volume-slider') as HTMLInputElement;
    video.muted = true;
    slider.value = '25';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(video.volume).toBeCloseTo(0.25);
    expect(video.muted).toBe(false);
    await tick(600);
    expect(savedVolumes()).toEqual([25]);
  });

  it('keeps the status line to the file readout', async () => {
    await open();
    const status = document.getElementById('mc-status') as HTMLDivElement;
    expect(status.textContent).toContain('clip.mp4');
    expect(status.querySelector('.mc-video-speaker')).toBeNull();
  });

  it('m mutes without touching the saved level', async () => {
    const video = await open({ volume: 80 });
    key('m');
    expect(video.muted).toBe(true);
    expect(document.getElementById('mc-toast')?.textContent).toBe('Muted');
    await tick(600);
    expect(savedVolumes()).toEqual([]);
  });
});

describe('video webview control bar', () => {
  const bar = () => document.getElementById('mc-controls') as HTMLDivElement;
  const playBtn = () => bar().querySelector('button') as HTMLButtonElement;
  const timeEl = () => bar().querySelector('.mc-video-time') as HTMLElement;
  const seek = () => bar().querySelector('.mc-video-seek') as HTMLInputElement;
  const key = (k: string, target: Element = document.body) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

  async function open(): Promise<HTMLVideoElement> {
    await import('../src/webview/video');
    fromHost(load('file'));
    return document.getElementById('mc-video') as HTMLVideoElement;
  }

  /** Give the element the facts a media engine would: its length, place and play state. */
  function fake(
    video: HTMLVideoElement,
    state: { duration: number; time: number; paused: boolean },
  ): void {
    Object.defineProperty(video, 'duration', { value: state.duration, configurable: true });
    Object.defineProperty(video, 'currentTime', {
      value: state.time,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(video, 'paused', { value: state.paused, configurable: true });
  }

  it('has no native controls', async () => {
    const video = await open();
    expect(video.hasAttribute('controls')).toBe(false);
    expect(video.controls).toBe(false);
  });

  it('is hidden until metadata arrives, and again when the file fails', async () => {
    const video = await open();
    expect(bar().hidden).toBe(true);
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(bar().hidden).toBe(false);
    fromHost({ type: 'error', message: 'broken' });
    expect(bar().hidden).toBe(true);
  });

  it('holds play, the speaker, the time, the seek slider, the time left and fullscreen in that order', async () => {
    await open();
    const parts = [...bar().children].map((el) => el.className);
    expect(parts).toEqual([
      'mc-video-ctl',
      'mc-video-volume',
      'mc-video-scrub',
      'mc-video-ctl mc-video-fullscreen',
    ]);
    const scrub = [...bar().querySelector('.mc-video-scrub')!.children].map((el) => el.className);
    expect(scrub).toEqual([
      'mc-video-time',
      'mc-video-seek mc-range',
      'mc-video-time mc-video-remain',
    ]);
    expect(bar().querySelector('.mc-video-volume .mc-video-speaker')).not.toBeNull();
  });

  it('the play button toggles playback and its label follows', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 0, paused: true });
    video.dispatchEvent(new Event('pause'));
    expect(playBtn().getAttribute('aria-label')).toBe('Play (space)');
    expect(playBtn().title).toBe('Play (space)');

    playBtn().click();
    expect(play).toHaveBeenCalledTimes(1);

    fake(video, { duration: 100, time: 0, paused: false });
    video.dispatchEvent(new Event('play'));
    expect(playBtn().getAttribute('aria-label')).toBe('Pause (space)');
    playBtn().click();
    expect(video.pause).toHaveBeenCalled();

    fake(video, { duration: 100, time: 100, paused: true });
    video.dispatchEvent(new Event('ended'));
    expect(playBtn().getAttribute('aria-label')).toBe('Play (space)');
  });

  it('the time readout and seek slider follow the video', async () => {
    const video = await open();
    fake(video, { duration: 3725, time: 65, paused: false });
    video.dispatchEvent(new Event('durationchange'));
    video.dispatchEvent(new Event('timeupdate'));
    expect(timeEl().textContent).toBe('1:05');
    expect(bar().querySelector('.mc-video-remain')?.textContent).toBe('-1:01:00');
    expect(seek().max).toBe('3725');
    expect(seek().value).toBe('65');
    expect(seek().disabled).toBe(false);

    (video as { currentTime: number }).currentTime = 90;
    video.dispatchEvent(new Event('timeupdate'));
    expect(seek().value).toBe('90');
  });

  it('leaves the thumb alone while it is being dragged', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 10, paused: false });
    video.dispatchEvent(new Event('durationchange'));
    video.dispatchEvent(new Event('timeupdate'));
    seek().dispatchEvent(new Event('pointerdown'));
    seek().value = '50';
    video.dispatchEvent(new Event('timeupdate'));
    expect(seek().value).toBe('50');
    seek().dispatchEvent(new Event('pointerup'));
    expect(seek().value).toBe('10');
  });

  it('dragging the slider seeks', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 0, paused: true });
    video.dispatchEvent(new Event('durationchange'));
    seek().value = '42';
    seek().dispatchEvent(new Event('input', { bubbles: true }));
    expect(video.currentTime).toBe(42);
    expect(timeEl().textContent).toBe('0:42');
    expect(bar().querySelector('.mc-video-remain')?.textContent).toBe('-0:58');
  });

  it('a press on the slider pauses, and playback stays paused after the drag', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 10, paused: false });
    video.dispatchEvent(new Event('durationchange'));
    const pause = vi.fn();
    video.pause = pause;
    seek().dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
    expect(pause).toHaveBeenCalledTimes(1);
    seek().value = '60';
    seek().dispatchEvent(new Event('input', { bubbles: true }));
    document.dispatchEvent(new MouseEvent('pointerup', { button: 0 }));
    expect(play).not.toHaveBeenCalled();
    expect(video.currentTime).toBe(60);
  });

  it('a press while paused, or with another button, does not pause', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 10, paused: true });
    const pause = vi.fn();
    video.pause = pause;
    seek().dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
    fake(video, { duration: 100, time: 10, paused: false });
    seek().dispatchEvent(new MouseEvent('pointerdown', { button: 2 }));
    expect(pause).not.toHaveBeenCalled();
  });

  it('fills the track up to the playhead', async () => {
    const video = await open();
    fake(video, { duration: 200, time: 50, paused: true });
    video.dispatchEvent(new Event('timeupdate'));
    expect(seek().style.getPropertyValue('--mc-seek-frac')).toBe('0.25');
    seek().value = '150';
    seek().dispatchEvent(new Event('input', { bubbles: true }));
    expect(seek().style.getPropertyValue('--mc-seek-frac')).toBe('0.75');
  });

  it('shows the time under the pointer while hovering the slider', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 0, paused: true });
    video.dispatchEvent(new Event('durationchange'));
    seek().getBoundingClientRect = () =>
      ({ left: 100, width: 212, top: 0, bottom: 32, right: 312, height: 32 }) as DOMRect;
    const tip = document.querySelector('.mc-seek-tip') as HTMLElement;
    expect(tip.hidden).toBe(true);
    // 6px in is 0, 6px short of the end is 100: x = 100 + 6 + 200 * 0.65.
    seek().dispatchEvent(new MouseEvent('pointermove', { clientX: 236 }));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('1:05');
    seek().dispatchEvent(new MouseEvent('pointerleave'));
    expect(tip.hidden).toBe(true);
  });

  it('space plays from the page, the picture and a slider, but not from a button', async () => {
    const video = await open();
    fake(video, { duration: 100, time: 0, paused: true });
    // Counted on this element: modules booted by earlier tests still hear the key.
    const started = vi.fn(() => Promise.resolve());
    video.play = started;
    key(' ');
    expect(started).toHaveBeenCalledTimes(1);
    key(' ', video);
    expect(started).toHaveBeenCalledTimes(2);
    key(' ', seek());
    expect(started).toHaveBeenCalledTimes(3);
    // A button takes Space as its own click, so the page must not also toggle.
    key(' ', playBtn());
    expect(started).toHaveBeenCalledTimes(3);
  });

  it('lets go of focus after a pointer click so space still plays', async () => {
    const video = await open();
    // A hidden bar cannot take focus, even in jsdom.
    video.dispatchEvent(new Event('loadedmetadata'));
    const speaker = document.querySelector('.mc-video-speaker') as HTMLButtonElement;
    for (const button of [playBtn(), speaker]) {
      button.focus();
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(document.activeElement).not.toBe(button);
    }
    // A keyboard press (detail 0) keeps focus where the reader put it.
    playBtn().focus();
    playBtn().click();
    expect(document.activeElement).toBe(playBtn());
  });

  it('keeps the arrow keys of the sliders to the sliders', async () => {
    const video = await open();
    video.volume = 0.5;
    seek().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(video.volume).toBe(0.5);
    key('ArrowUp');
    expect(video.volume).toBeCloseTo(0.6);
  });

  it('fullscreens the page, so the bar comes along, from the button and the f key', async () => {
    await open();
    const request = vi.fn(() => Promise.resolve());
    document.documentElement.requestFullscreen = request;
    const fullscreen = bar().lastElementChild as HTMLButtonElement;
    expect(fullscreen.getAttribute('aria-label')).toBe('Full screen (f)');
    fullscreen.click();
    expect(request).toHaveBeenCalledTimes(1);
    request.mockClear();
    // Modules booted by earlier tests hear the key too, so only a floor is checked.
    key('f');
    expect(request).toHaveBeenCalled();

    Object.defineProperty(document, 'fullscreenElement', {
      value: document.documentElement,
      configurable: true,
    });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(fullscreen.getAttribute('aria-label')).toBe('Exit full screen (f)');
    expect(document.body.classList.contains('mc-fullscreen')).toBe(true);

    const exit = vi.fn(() => Promise.resolve());
    document.exitFullscreen = exit;
    key('f');
    expect(exit).toHaveBeenCalled();

    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(fullscreen.getAttribute('aria-label')).toBe('Full screen (f)');
    expect(document.body.classList.contains('mc-fullscreen')).toBe(false);
  });
});

describe('video webview failed build', () => {
  it('offers Try Again, which asks the host to build again', async () => {
    await import('../src/webview/video');
    fromHost({ type: 'proxy', state: 'failed', detail: 'could not run ffmpeg' });
    const buttons = [...document.querySelectorAll('#mc-error button')] as HTMLButtonElement[];
    const retry = buttons.find((b) => b.textContent === 'Try Again');
    expect(retry).toBeDefined();
    retry?.click();
    expect(posted).toHaveBeenCalledWith({ type: 'proxyStart' });
  });
});

describe('video webview channel meters', () => {
  it('shows a strip for a well-formed meters message and makes room for it', async () => {
    await import('../src/webview/video');
    const meters = document.getElementById('mc-meters') as HTMLElement;
    expect(meters.hidden).toBe(true);
    // Two channels, two windows: peak then RMS bytes per channel.
    const data = btoa(String.fromCharCode(255, 200, 150, 100, 10, 20, 5, 5));
    fromHost({ type: 'meters', channels: 2, rate: 50, data });
    expect(meters.hidden).toBe(false);
    expect(meters.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true');
    expect(document.body.style.getPropertyValue('--mc-meters-h')).toMatch(/^\d+px$/);
  });

  it('ignores a malformed meters message', async () => {
    await import('../src/webview/video');
    const meters = document.getElementById('mc-meters') as HTMLElement;
    for (const bad of [
      { type: 'meters', channels: 2, rate: 50, data: btoa('abc') },
      { type: 'meters', channels: 2, rate: 25, data: btoa('abcd') },
      { type: 'meters', channels: 0, rate: 50, data: btoa('abcd') },
      { type: 'meters', channels: 2, rate: 50, data: '%%%' },
      { type: 'meters', channels: 2, rate: 50, data: '' },
      { type: 'meters', channels: '2', rate: 50, data: btoa('abcd') },
    ]) {
      fromHost(bad);
      expect(meters.hidden).toBe(true);
    }
  });

  it('says meters need trust in Restricted Mode, then swaps in the levels', async () => {
    await import('../src/webview/video');
    const meters = document.getElementById('mc-meters') as HTMLElement;
    const note = document.getElementById('mc-meters-note') as HTMLElement;
    const canvas = meters.querySelector('canvas') as HTMLCanvasElement;
    fromHost({ type: 'metersUntrusted' });
    expect(meters.hidden).toBe(false);
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('Channel meters need a trusted workspace.');
    expect(canvas.hidden).toBe(true);
    expect(document.body.style.getPropertyValue('--mc-meters-h')).toMatch(/^\d+px$/);

    const data = btoa(String.fromCharCode(200, 150, 20, 5));
    fromHost({ type: 'meters', channels: 1, rate: 50, data });
    expect(note.hidden).toBe(true);
    expect(canvas.hidden).toBe(false);
    expect(meters.hidden).toBe(false);
  });
});

describe('video webview meter redraws', () => {
  it('redraws a playing meter strip well below the screen rate, without reading styles', async () => {
    let redraws = 0;
    const ctx = new Proxy({ measureText: () => ({ width: 10 }) } as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : () => undefined),
      set: () => true,
    });
    // Pages imported by earlier tests still hear messages; only this one's canvas is in the
    // document, so only its redraws count.
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      redraws += this.isConnected ? 1 : 0;
      return ctx;
    } as never;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 500,
      height: 100,
    } as DOMRect);
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
      ],
    });
    try {
      await import('../src/webview/video');
      const video = document.getElementById('mc-video') as HTMLVideoElement;
      let paused = true;
      Object.defineProperty(video, 'paused', { get: () => paused, configurable: true });
      const data = btoa(String.fromCharCode(...Array.from({ length: 400 }, () => 200)));
      fromHost({ type: 'meters', channels: 2, rate: 50, data });
      paused = false;
      video.dispatchEvent(new Event('play'));
      redraws = 0;
      const styles = vi.spyOn(window, 'getComputedStyle');
      vi.advanceTimersByTime(1000);
      expect(redraws).toBeGreaterThanOrEqual(10);
      expect(redraws).toBeLessThanOrEqual(20);
      expect(styles).not.toHaveBeenCalled();
      // Once paused, the bars fall to the floor and the loop ends.
      paused = true;
      vi.advanceTimersByTime(10_000);
      redraws = 0;
      vi.advanceTimersByTime(1000);
      expect(redraws).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  // Playing to 1.03 s, then whatever happens between two redraws; the only full-scale
  // window is 1.04 to 1.06 s.
  const clipAfter = async (
    act: (media: {
      video: HTMLVideoElement;
      set: (
        state: Partial<Record<'paused' | 'ended' | 'seeking', boolean>> & { time?: number },
      ) => void;
    }) => void,
  ): Promise<string | null> => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
      ],
    });
    try {
      await import('../src/webview/video');
      const video = document.getElementById('mc-video') as HTMLVideoElement;
      const state = { time: 1, paused: true, ended: false, seeking: false };
      Object.defineProperty(video, 'currentTime', { get: () => state.time, configurable: true });
      Object.defineProperty(video, 'paused', { get: () => state.paused, configurable: true });
      Object.defineProperty(video, 'ended', { get: () => state.ended, configurable: true });
      Object.defineProperty(video, 'seeking', { get: () => state.seeking, configurable: true });
      const bytes = Array.from({ length: 108 }, (_, i) => (i === 52 ? 255 : 100));
      const data = btoa(String.fromCharCode(...bytes));
      fromHost({ type: 'meters', channels: 1, rate: 50, data });
      state.paused = false;
      video.dispatchEvent(new Event('play'));
      vi.advanceTimersByTime(200);
      state.time = 1.03;
      vi.advanceTimersByTime(200);
      const status = document.querySelector('#mc-meters [role="status"]') as HTMLElement;
      expect(status.textContent).toBe('');
      act({ video, set: (next) => Object.assign(state, next) });
      vi.advanceTimersByTime(200);
      return status.textContent;
    } finally {
      vi.useRealTimers();
    }
  };

  it('latches a clip heard between the last redraw and the end', async () => {
    expect(
      await clipAfter(({ video, set }) => {
        set({ time: 1.07, paused: true, ended: true });
        video.dispatchEvent(new Event('pause'));
        video.dispatchEvent(new Event('ended'));
      }),
    ).toBe('Clipping on 1');
  });

  it('latches a clip heard between the last redraw and a pause', async () => {
    expect(
      await clipAfter(({ video, set }) => {
        set({ time: 1.07, paused: true });
        video.dispatchEvent(new Event('pause'));
      }),
    ).toBe('Clipping on 1');
  });

  it('latches a clip played between a seek and the next redraw', async () => {
    expect(
      await clipAfter(({ video, set }) => {
        set({ time: 1.035 });
        video.dispatchEvent(new Event('seeking'));
        video.dispatchEvent(new Event('seeked'));
        set({ time: 1.07 });
      }),
    ).toBe('Clipping on 1');
  });

  it('does not latch a clip where a seek lands if playback pauses before it does', async () => {
    // With the pause between two redraws, and with a redraw while the seek is under way.
    for (const wait of [0, 200]) {
      vi.resetModules();
      document.body.innerHTML = BODY;
      expect(
        await clipAfter(({ video, set }) => {
          set({ time: 1.05, seeking: true });
          video.dispatchEvent(new Event('seeking'));
          vi.advanceTimersByTime(wait);
          set({ paused: true });
          video.dispatchEvent(new Event('pause'));
          set({ seeking: false });
          video.dispatchEvent(new Event('seeked'));
        }),
      ).toBe('');
    }
  });

  it('does not latch a clip that a pause and a seek land on or skip', async () => {
    for (const time of [1.05, 1.07]) {
      vi.resetModules();
      document.body.innerHTML = BODY;
      expect(
        await clipAfter(({ video, set }) => {
          set({ paused: true });
          video.dispatchEvent(new Event('pause'));
          set({ time });
          video.dispatchEvent(new Event('seeking'));
          video.dispatchEvent(new Event('seeked'));
        }),
      ).toBe('');
    }
  });
});

describe('video webview channel meters menu', () => {
  const data = btoa(String.fromCharCode(200, 150, 20, 5));
  const levels = { type: 'meters', channels: 1, rate: 50, data };
  const strip = () => document.getElementById('mc-meters') as HTMLElement;
  const row = () => {
    document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    return [...document.querySelectorAll<HTMLElement>('#mc-menu [role^="menuitem"]')].find((r) =>
      r.textContent?.includes('Channel Meters'),
    );
  };

  it('turns the strip off and on, and saves the setting', async () => {
    await import('../src/webview/video');
    fromHost(load('file', { meters: true }));
    fromHost(levels);
    expect(strip().hidden).toBe(false);

    const on = row();
    expect(on?.getAttribute('aria-checked')).toBe('true');
    on?.click();
    expect(strip().hidden).toBe(true);
    expect(document.body.style.getPropertyValue('--mc-meters-h')).toBe('0px');
    expect(posted).toHaveBeenCalledWith({
      type: 'updateSetting',
      key: 'video.meters',
      value: false,
    });
    // Levels, or the Restricted Mode note, that were already on their way do not bring it back.
    fromHost(levels);
    fromHost({ type: 'metersUntrusted' });
    expect(strip().hidden).toBe(true);

    const off = row();
    expect(off?.getAttribute('aria-checked')).toBe('false');
    off?.click();
    expect(posted).toHaveBeenCalledWith({
      type: 'updateSetting',
      key: 'video.meters',
      value: true,
    });
    fromHost(levels);
    expect(strip().hidden).toBe(false);
  });

  it('follows the setting when it is off at the start or changed elsewhere', async () => {
    await import('../src/webview/video');
    fromHost(load('file', { meters: false }));
    expect(row()?.getAttribute('aria-checked')).toBe('false');
    fromHost({ type: 'setMeters', value: true });
    fromHost(levels);
    expect(strip().hidden).toBe(false);
    fromHost({ type: 'setMeters', value: false });
    expect(strip().hidden).toBe(true);
  });

  it('is left out in review mode, which has no strip', async () => {
    await import('../src/webview/video');
    document.body.classList.add('mc-review');
    expect(row()).toBeUndefined();
  });
});

describe('video webview meter strip layout and labels', () => {
  const bytesFor = (channels: number) =>
    btoa(String.fromCharCode(...Array.from({ length: channels * 2 }, () => 100)));
  const resizeTo = (height: number, barHeight: number) => {
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
    document.body.style.setProperty('--mc-status-h', '30px');
    document.body.style.setProperty('--mc-bar-h', `${barHeight}px`);
    window.dispatchEvent(new Event('resize'));
  };
  const metersH = () => parseFloat(document.body.style.getPropertyValue('--mc-meters-h'));

  it('collapses the strip in a short pane rather than take the picture', async () => {
    await import('../src/webview/video');
    resizeTo(240, 76);
    fromHost({ type: 'meters', channels: 6, rate: 50, data: bytesFor(6) });
    const meters = document.getElementById('mc-meters') as HTMLElement;
    expect(meters.classList.contains('mc-meters-collapsed')).toBe(true);
    expect(metersH()).toBe(0);
    // The picture keeps everything above the status line and control bar.
    expect(240 - 30 - 76 - metersH()).toBeGreaterThanOrEqual(120);
  });

  it('caps the strip so the picture keeps its height, and scrolls the lanes', async () => {
    await import('../src/webview/video');
    resizeTo(400, 44);
    fromHost({ type: 'meters', channels: 8, rate: 50, data: bytesFor(8) });
    const meters = document.getElementById('mc-meters') as HTMLElement;
    const lanes = meters.querySelector('.mc-meters-lanes') as HTMLElement;
    expect(meters.classList.contains('mc-meters-collapsed')).toBe(false);
    expect(metersH()).toBeGreaterThan(0);
    expect(400 - 30 - 44 - metersH()).toBeGreaterThanOrEqual(120);
    // Eight lanes want more than that, so the lanes box is capped (and scrolls).
    expect(parseFloat(lanes.style.maxHeight)).toBeGreaterThan(0);
    // A taller pane gives it back, uncapped.
    resizeTo(900, 44);
    expect(parseFloat(lanes.style.maxHeight)).toBe(170);
  });

  it('names lanes from the probed layout and numbers them without one', async () => {
    const drawn: string[] = [];
    const ctx = new Proxy({ measureText: () => ({ width: 10 }) } as Record<string, unknown>, {
      get: (t, k: string) =>
        k === 'fillText' ? (s: string) => drawn.push(s) : k in t ? t[k] : () => undefined,
      set: () => true,
    });
    HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 500,
      height: 100,
    } as DOMRect);
    await import('../src/webview/video');
    resizeTo(1200, 44);
    fromHost({ type: 'meters', channels: 4, rate: 50, data: bytesFor(4), layout: '3.1' });
    expect(drawn).toContain('LFE');
    expect(drawn).not.toContain('SR');
    drawn.length = 0;
    fromHost({ type: 'meters', channels: 4, rate: 50, data: bytesFor(4), layout: 'quad' });
    expect(drawn).toContain('BR');
    expect(drawn).not.toContain('LFE');
    drawn.length = 0;
    fromHost({ type: 'meters', channels: 4, rate: 50, data: bytesFor(4) });
    expect(drawn).toContain('4');
    expect(drawn).not.toContain('SR');
  });

  it('drops the restricted-mode note when trust is granted and there are no levels', async () => {
    await import('../src/webview/video');
    resizeTo(900, 44);
    const meters = document.getElementById('mc-meters') as HTMLElement;
    fromHost({ type: 'metersUntrusted' });
    expect(meters.hidden).toBe(false);
    expect(metersH()).toBeGreaterThan(0);
    fromHost({ type: 'metersTrusted' });
    expect(meters.hidden).toBe(true);
    expect(document.getElementById('mc-meters-note')?.hidden).toBe(true);
    expect(metersH()).toBe(0);
  });

  it('re-caps the strip when a sound notice appears after the meters', async () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    await import('../src/webview/video');
    resizeTo(250, 44);
    fromHost({ type: 'meters', channels: 6, rate: 50, data: bytesFor(6) });
    expect(250 - 30 - 44 - metersH()).toBeGreaterThanOrEqual(120);
    const notice = document.getElementById('mc-notice') as HTMLElement;
    notice.hidden = false;
    Object.defineProperty(notice, 'offsetHeight', { value: 64, configurable: true });
    // Only the observers fire, as in a real pane: no window resize.
    for (const cb of [...callbacks]) {
      cb();
    }
    const noticeH = parseFloat(document.body.style.getPropertyValue('--mc-notice-h'));
    expect(noticeH).toBe(64);
    // The notice alone leaves 112 px, so the strip gives way entirely.
    expect(metersH()).toBe(0);
    expect(250 - 30 - 44 - noticeH - metersH()).toBe(112);
  });

  it('keeps the Clear button out of the page until there are levels to clear', async () => {
    await import('../src/webview/video');
    resizeTo(900, 44);
    const reset = document.querySelector('.mc-meters-reset') as HTMLButtonElement;
    fromHost({ type: 'metersUntrusted' });
    expect(document.getElementById('mc-meters-note')?.hidden).toBe(false);
    expect(reset.hidden).toBe(true);
    fromHost({ type: 'meters', channels: 1, rate: 50, data: bytesFor(1) });
    expect(reset.hidden).toBe(false);
  });
});

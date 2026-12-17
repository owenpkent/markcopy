// The channel meters of the audio and video previews: one horizontal bar per channel under the
// waveform, a solid RMS bar inside a lighter peak bar, a peak-hold tick, a clip
// light, and a dBFS scale. The levels come from meterEnvelopes() over the same
// decode as the waveform, read at the element's currentTime, so playback itself
// never passes through Web Audio. A clip light stays lit until the meters are
// clicked, the Clear clip button is pressed (a real button, so the keyboard reaches
// it) or another file loads. The canvas is decorative (aria-hidden): the details
// panel states the levels in text, and a polite live region names the channels that clip.
import {
  CLIP_THRESHOLD,
  METER_FLOOR_DB,
  METER_HOLD_S,
  METER_TICKS,
  channelLabels,
  meterDb,
  meterFall,
  meterFraction,
  meterIndex,
  meterReadout,
  windowLevels,
  type MeterEnvelope,
} from './audioInfo';

const LANE = 12;
const GAP = 6;
const PAD = 8;
const SCALE = 16;
const LABEL_W = 34;
const VALUE_W = 46;
const CLIP_W = 8;

interface ChannelState {
  peak: number;
  rms: number;
  hold: number;
  holdUntil: number;
  clip: boolean;
}

export interface Meters {
  /** Show meters for a fresh decode, or hide them with `undefined`. */
  setEnvelopes(envelopes: MeterEnvelope[] | undefined, laneLabels?: string[]): void;
  /** Start the frame loop (playback started, or the playhead moved). */
  wake(): void;
  /** Redraw at the current state, for a resize or a theme change. */
  draw(): void;
  /** The canvas's CSS height for the current channels, 0 with no meters. */
  heightPx(): number;
}

interface Palette {
  fg: string;
  muted: string;
  accent: string;
  border: string;
  error: string;
}

/**
 * `minFrameMs` is the least time between redraws while playing. The audio preview leaves it
 * at 0 (every screen frame). The video preview sets it: a canvas redrawn on every screen
 * frame beside a playing video made the picture stutter in VS Code. Each redraw reads every
 * window played since the last, including the first one after a pause or the end. A seek
 * drops what played between the last redraw and the jump, since where it left is not known.
 */
export function createMeters(host: HTMLElement, media: HTMLMediaElement, minFrameMs = 0): Meters {
  const canvas = document.createElement('canvas');
  canvas.id = 'mc-meters-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  // A real button, so the clip lights can be cleared from the keyboard; the live region
  // says when a clip latches (and when it clears), not on every meter frame.
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'mc-meters-reset';
  reset.textContent = 'Clear';
  reset.title = 'Clear clip lights';
  reset.setAttribute('aria-label', 'Clear clip lights');
  const status = document.createElement('span');
  status.className = 'mc-meters-status';
  status.setAttribute('role', 'status');
  // The canvas sits in its own scroller, so a capped strip scrolls its lanes while the
  // clear button stays put.
  const lanes = document.createElement('div');
  lanes.className = 'mc-meters-lanes';
  lanes.append(canvas);
  host.append(lanes, reset, status);
  host.hidden = true;

  let envelopes: MeterEnvelope[] | undefined;
  let states: ChannelState[] = [];
  let labels: string[] = [];
  let lastTime = 0;
  // Whether the media has played since the last step, so the first step after a pause or
  // the end still reads the stretch that was heard.
  let played = false;
  let lastFrame = 0;
  let raf = 0;
  let timer = 0;
  // Read once and kept: the frame loop must not ask for computed styles. A theme change
  // calls draw(), which drops it.
  let palette: Palette | undefined;

  function readPalette(): Palette {
    const style = getComputedStyle(document.body);
    const color = (name: string): string => style.getPropertyValue(name).trim();
    return {
      fg: color('--mc-fg'),
      muted: color('--mc-quote-fg'),
      accent: color('--mc-accent'),
      border: color('--mc-border'),
      error: color('--mc-error-fg'),
    };
  }
  const height = (): number => PAD * 2 + states.length * LANE + (states.length - 1) * GAP + SCALE;
  const anyClip = (): boolean => states.some((s) => s.clip);
  const resting = (): boolean =>
    states.every(
      (s) => s.peak <= METER_FLOOR_DB && s.rms <= METER_FLOOR_DB && s.hold <= METER_FLOOR_DB,
    );
  const isPlaying = (): boolean => !media.paused && !media.ended;
  const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function refreshTitle(): void {
    const clipped = states.flatMap((s, i) => (s.clip ? [labels[i]] : []));
    host.title = clipped.length > 0 ? 'Clipping: click to clear the clip lights' : '';
    reset.classList.toggle('mc-meters-reset-armed', clipped.length > 0);
    status.textContent = clipped.length > 0 ? `Clipping on ${clipped.join(', ')}` : '';
  }

  function step(): void {
    if (!envelopes) {
      return;
    }
    const t = media.currentTime;
    const frame = now();
    const dt = lastFrame > 0 ? Math.min(0.1, (frame - lastFrame) / 1000) : 0;
    lastFrame = frame;
    const playing = isPlaying();
    let from = meterIndex(lastTime);
    const to = meterIndex(t);
    // A jump reads only the window it lands on, once it has landed and is playing: nothing is
    // heard while a seek is under way, even though the media does not count as paused.
    const jumped = media.seeking || t < lastTime || from < 0;
    if (jumped) {
      from = to;
    }
    const heard = !media.seeking && (playing || (played && t > lastTime));
    played = playing && !media.seeking;
    lastTime = t;
    for (let c = 0; c < states.length; c++) {
      const s = states[c];
      const level = heard && to >= 0 ? windowLevels(envelopes[c], from, to) : { peak: 0, rms: 0 };
      const peakDb = meterDb(level.peak);
      s.peak = meterFall(s.peak, peakDb, dt);
      s.rms = meterFall(s.rms, meterDb(level.rms), dt);
      if (peakDb >= s.hold) {
        s.hold = peakDb;
        s.holdUntil = frame + METER_HOLD_S * 1000;
      } else if (frame > s.holdUntil) {
        s.hold = meterFall(s.hold, s.peak, dt);
      }
      if (level.peak >= CLIP_THRESHOLD && !s.clip) {
        s.clip = true;
        refreshTitle();
      }
    }
  }

  function paint(): void {
    if (!envelopes || host.hidden) {
      return;
    }
    const ctx = canvas.getContext('2d');
    const width = Math.floor(
      lanes.clientWidth || host.getBoundingClientRect().width || host.clientWidth,
    );
    if (!ctx || width <= 0) {
      return;
    }
    const h = height();
    const dpr = window.devicePixelRatio || 1;
    canvas.style.height = `${h}px`;
    const pxW = Math.round(width * dpr);
    const pxH = Math.round(h * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);

    palette ??= readPalette();
    const { fg, muted, accent, border, error } = palette;
    const x0 = PAD + LABEL_W;
    const barW = Math.max(1, width - x0 - CLIP_W - 4 - VALUE_W - PAD);
    const xOf = (db: number): number => x0 + meterFraction(db) * barW;

    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let c = 0; c < states.length; c++) {
      const s = states[c];
      const y = PAD + c * (LANE + GAP);
      ctx.globalAlpha = 1;
      ctx.fillStyle = muted;
      ctx.textAlign = 'right';
      ctx.fillText(labels[c], x0 - 8, y + LANE / 2);

      ctx.fillStyle = border;
      ctx.globalAlpha = 0.45;
      ctx.fillRect(x0, y, barW, LANE);
      ctx.fillStyle = accent;
      ctx.fillRect(x0, y, xOf(s.peak) - x0, LANE);
      ctx.globalAlpha = 1;
      ctx.fillRect(x0, y + 2, xOf(s.rms) - x0, LANE - 4);
      if (s.hold > METER_FLOOR_DB) {
        ctx.fillStyle = s.hold >= 0 ? error : fg;
        ctx.fillRect(Math.min(x0 + barW - 2, xOf(s.hold) - 1), y, 2, LANE);
      }

      const clipX = x0 + barW + 4;
      ctx.fillStyle = s.clip ? error : border;
      ctx.globalAlpha = s.clip ? 1 : 0.45;
      ctx.fillRect(clipX, y, CLIP_W, LANE);
      ctx.globalAlpha = 1;
      ctx.fillStyle = s.clip ? error : fg;
      ctx.textAlign = 'right';
      ctx.fillText(meterReadout(s.hold), width - PAD, y + LANE / 2);
    }

    // The dBFS scale: a tick for every mark, a number wherever it fits.
    const scaleY = PAD + states.length * LANE + (states.length - 1) * GAP + 3;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    let right = Infinity;
    for (let i = METER_TICKS.length - 1; i >= 0; i--) {
      const db = METER_TICKS[i];
      const x = db <= METER_FLOOR_DB ? x0 : xOf(db);
      ctx.fillRect(Math.round(x) - 0.5, scaleY, 1, 3);
      const text = String(db);
      const half = ctx.measureText(text).width / 2 + 3;
      if (x + half <= right) {
        ctx.fillText(text, Math.min(x0 + barW - half + 3, Math.max(x0 + half - 3, x)), scaleY + 4);
        right = x - half;
      }
    }
    ctx.globalAlpha = 1;
  }

  function draw(): void {
    palette = undefined;
    paint();
  }

  function stop(): void {
    window.clearTimeout(timer);
    timer = 0;
    if (raf) {
      window.cancelAnimationFrame?.(raf);
      raf = 0;
    }
  }

  function nextFrame(): void {
    raf = window.requestAnimationFrame(() => {
      raf = 0;
      loop();
    });
  }

  function loop(): void {
    step();
    paint();
    if (!(isPlaying() || !resting()) || !window.requestAnimationFrame) {
      lastFrame = 0;
    } else if (minFrameMs > 0) {
      // A timer, not skipped animation frames: asking for a frame makes the page produce one.
      timer = window.setTimeout(() => {
        timer = 0;
        nextFrame();
      }, minFrameMs);
    } else {
      nextFrame();
    }
  }

  function wake(): void {
    if (!envelopes || raf || timer) {
      return;
    }
    loop();
  }

  function clearClip(): void {
    if (!anyClip()) {
      return;
    }
    for (const s of states) {
      s.clip = false;
    }
    refreshTitle();
    paint();
  }
  host.addEventListener('click', clearClip);
  media.addEventListener('play', () => {
    played = !media.seeking;
  });
  // A seek starts the next stretch where it lands, so what it skipped is never scanned, and
  // a pause before it lands means nothing there was heard.
  media.addEventListener('seeking', () => {
    lastTime = media.currentTime;
    played = false;
  });
  media.addEventListener('seeked', () => {
    played = isPlaying();
  });

  return {
    setEnvelopes(next, laneLabels) {
      stop();
      envelopes = next && next.length > 0 ? next : undefined;
      const count = envelopes?.length ?? 0;
      labels = laneLabels?.length === count ? laneLabels : channelLabels(count);
      states = (envelopes ?? []).map(() => ({
        peak: METER_FLOOR_DB,
        rms: METER_FLOOR_DB,
        hold: METER_FLOOR_DB,
        holdUntil: 0,
        clip: false,
      }));
      lastTime = media.currentTime;
      played = false;
      lastFrame = 0;
      host.hidden = envelopes === undefined;
      refreshTitle();
      draw();
      wake();
    },
    wake,
    draw,
    heightPx: () => (envelopes ? height() : 0),
  };
}

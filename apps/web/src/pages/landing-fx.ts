// Landing page canvases: the hero strip (24 frames develop out of noise), "pay for one frame", the payment path You → Hub → W.
// Port of the "FrameMesh: hero" mockup (Main.dc.html) with unchanged logic; numbers are samples, not live data.

export type DemoPhase = 'idle' | 'paying' | 'reveal' | 'verified' | 'rejected';
export interface DemoCheck { text: string; value: string; bad: boolean }
export interface DemoState { phase: DemoPhase; checks: DemoCheck[]; bad: boolean }
export interface PathState { paid: number; hub: number; w: number[] }
export interface FxState { done: boolean[]; dom: string[]; demo: DemoState; path: PathState }

export const N = 24;

type View =
  | { mode: 'locked' }
  | { mode: 'mosaic'; src: HTMLCanvasElement; size: number }
  | { mode: 'sharp' | 'bad'; src: HTMLCanvasElement };
interface Ring { x: number; y: number; rx: number; ry: number; a: number; dir: number; k: number; p: number; c: string }
interface Pt { x: number; y: number }
interface Dot { k: number; t0: number; color: string; fee: boolean }

const lcg = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
};
const dprNow = () => Math.min(window.devicePixelRatio || 1, 2);
const ctx2d = (c: HTMLCanvasElement, opts?: CanvasRenderingContext2DSettings) => c.getContext('2d', opts) as CanvasRenderingContext2D;

const C1: DemoCheck = { text: 'Opened with the payment key', value: 'AES-256-GCM', bad: false };
const C2: DemoCheck = { text: 'Whole frame matches your reference', value: 'SSIM 0.98', bad: false };
const C3: DemoCheck = { text: 'Secret tile matches at full quality', value: 'SSIM 0.99', bad: false };
const C2_BAD: DemoCheck = { text: 'Whole frame does not match your reference', value: 'SSIM 0.31, needs 0.85', bad: true };
const SIZES = [40, 20, 10, 5];

export class LandingFx {
  private readonly set: (s: Partial<FxState>) => void;
  private readonly mq: MediaQueryList | null = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  private readonly tiny = document.createElement('canvas');
  private readonly tctx = ctx2d(this.tiny, { willReadFrequently: true });
  private timers: ReturnType<typeof setTimeout>[] = [];
  private observers: ResizeObserver[] = [];
  private raf = 0;
  private rings: Ring[] | null = null;
  private dom: string[] = [];

  // hero strip
  private cv: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly sharp = document.createElement('canvas');
  private readonly sctx = ctx2d(this.sharp);
  private dpr = 0;
  private gap = 0;
  private bw = 0;
  private keys: string[] = [];
  private t0: number | null = null;
  private off = 0;
  private idleFrom = 0;
  private lastIdle = 0;
  private startAt: number[] = [];
  private dur: number[] = [];
  private reduce = false;
  private count = 0;

  // footer word: the same render through the letters
  private wcv: HTMLCanvasElement | null = null;
  private wctx: CanvasRenderingContext2D | null = null;
  private readonly wsharp = document.createElement('canvas');
  private readonly wsctx = ctx2d(this.wsharp);
  private wdpr = 1;
  private wdirty = false;

  // pay for one frame
  private dcv: HTMLCanvasElement | null = null;
  private dctx: CanvasRenderingContext2D | null = null;
  private readonly dsharp = document.createElement('canvas');
  private readonly dgarb = document.createElement('canvas');
  private dview: View = { mode: 'locked' };
  private dst: DemoState = { phase: 'idle', checks: [], bad: false };
  private ddpr = 1;

  // payment path
  private pbox: HTMLElement | null = null;
  private pcv: HTMLCanvasElement | null = null;
  private pctx: CanvasRenderingContext2D | null = null;
  private pdpr = 1;
  private geo: { a: Pt; b: Pt; c: Pt; w: Pt[]; jx: number } | null = null;
  private pst: PathState = { paid: 0, hub: 0, w: [0, 0, 0] };
  private dots: Dot[] = [];
  private pn = 0;
  private pnext = 0;
  private pwait = 0;
  private pfit = 0;

  private readonly onMq = () => {
    if (this.cv) this.begin();
    if (this.dcv) this.reset();
    if (this.pcv) this.pathReset();
  };

  constructor(els: { hero: HTMLCanvasElement; word: HTMLCanvasElement; demo: HTMLCanvasElement; path: HTMLElement }, set: (s: Partial<FxState>) => void) {
    this.set = set;
    this.mq?.addEventListener?.('change', this.onMq);
    this.heroInit(els.hero);
    this.wordInit(els.word);
    this.demoInit(els.demo);
    this.pathInit(els.path);
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (this.cv) this.tick(now);
      if (this.pcv) this.pathTick(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.demoStop();
    for (const o of this.observers) o.disconnect();
    this.mq?.removeEventListener?.('change', this.onMq);
  }

  replay(): void {
    if (this.cv) this.begin();
  }
  pay(): void {
    this.demoRun(false);
  }
  garbage(): void {
    this.demoRun(true);
  }
  reset(): void {
    if (!this.dcv) return;
    this.demoStop();
    this.dview = { mode: 'locked' };
    this.demoPaint();
    this.demoSet({ phase: 'idle', checks: [], bad: false });
  }

  private reduced(): boolean {
    return !!this.mq?.matches;
  }
  private inView(el: Element): boolean {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  }
  private observe(el: Element, fn: () => void): void {
    if (!window.ResizeObserver) return;
    const o = new ResizeObserver(fn);
    o.observe(el);
    this.observers.push(o);
  }

  // ---------- shared drawing ----------

  // grey noise: what an encrypted or unfinished frame looks like
  private noise(c: CanvasRenderingContext2D, x0: number, w: number, H: number, s: number): void {
    for (let y = 0; y < H; y += s) {
      for (let x = 0; x < w; x += s) {
        const v = 16 + Math.floor(Math.random() * 72);
        c.fillStyle = `rgb(${v},${v},${v})`;
        c.fillRect(x0 + x, y, Math.min(s, w - x), s);
      }
    }
  }

  // the src strip redrawn as grey blocks of p pixels
  private mosaic(c: CanvasRenderingContext2D, src: HTMLCanvasElement, sx: number, sw: number, sh: number, p: number): void {
    const tw = Math.max(1, Math.round(sw / p));
    const th = Math.max(1, Math.round(sh / p));
    const t = this.tiny;
    const tc = this.tctx;
    t.width = tw;
    t.height = th;
    tc.imageSmoothingEnabled = true;
    tc.drawImage(src, sx, 0, sw, sh, 0, 0, tw, th);
    const im = tc.getImageData(0, 0, tw, th);
    const d = im.data;
    for (let j = 0; j < d.length; j += 4) {
      const l = Math.min(255, (0.2126 * d[j]! + 0.7152 * d[j + 1]! + 0.0722 * d[j + 2]!) * 1.6 + 14);
      d[j] = l;
      d[j + 1] = l;
      d[j + 2] = l;
    }
    tc.putImageData(im, 0, 0);
    c.imageSmoothingEnabled = false;
    c.drawImage(t, 0, 0, tw, th, sx, 0, sw, sh);
    c.imageSmoothingEnabled = true;
  }

  private makeRings(): Ring[] {
    const cols = ['#ff4fd0', '#35e0ff', '#e6ff5a', '#8f6bff'];
    const centers = [0.12, 0.34, 0.5, 0.67, 0.89];
    const out: Ring[] = [];
    const rnd = lcg(11);
    for (let i = 0; i < 13; i++) {
      out.push({
        x: centers[i % 5]! + (rnd() - 0.5) * 0.08,
        y: 0.5 + (rnd() - 0.5) * 0.16,
        rx: 0.55 + rnd() * 0.75,
        ry: 0.16 + rnd() * 0.26,
        a: rnd() * Math.PI,
        dir: rnd() < 0.5 ? 1 : -1,
        k: 1 + Math.floor(rnd() * 2),
        p: rnd(),
        c: cols[i % 4]!,
      });
    }
    return out;
  }

  // sample render: neon rings over a dark floor; t loops 0..1; k is the line width
  private scene(c: CanvasRenderingContext2D, W: number, H: number, t: number, k = 1): void {
    const TAU = Math.PI * 2;
    const u = Math.min(H, W / 3.6);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#05050b');
    g.addColorStop(0.62, '#0a0a1a');
    g.addColorStop(1, '#14112c');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    const rings = (this.rings ??= this.makeRings());
    for (const r of rings) {
      const cx = W * r.x + Math.sin(TAU * (t + r.p)) * u * 0.06;
      const cy = H * r.y + Math.cos(TAU * (t * r.k + r.p)) * u * 0.05;
      const rot = r.a + Math.PI * r.dir * t + Math.sin(TAU * (t + r.p)) * 0.25;
      c.beginPath();
      c.ellipse(cx, cy, u * r.rx, u * r.ry, rot, 0, TAU);
      c.strokeStyle = r.c;
      c.globalAlpha = 0.22;
      c.lineWidth = u * 0.05 * k;
      c.stroke();
      c.globalAlpha = 1;
      c.lineWidth = u * 0.014 * k;
      c.stroke();
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }

  // ---------- hero strip ----------

  private heroInit(cv: HTMLCanvasElement): void {
    this.cv = cv;
    this.ctx = ctx2d(cv);
    this.fit();
    this.begin();
    this.observe(cv, () => this.fit());
  }

  private fit(): void {
    const cv = this.cv!;
    const dpr = dprNow();
    const w = Math.max(1, Math.round(cv.clientWidth * dpr));
    const h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (w === cv.width && h === cv.height && this.dpr === dpr) return;
    cv.width = w;
    cv.height = h;
    this.sharp.width = w;
    this.sharp.height = h;
    this.dpr = dpr;
    this.gap = Math.round(2 * dpr);
    this.bw = (w - this.gap * (N - 1)) / N;
    this.paintSharp(this.off);
    this.keys = new Array<string>(N).fill('');
  }

  // start: three workers take frames in order, each frame has its own time
  private begin(): void {
    this.reduce = this.reduced();
    this.t0 = null;
    this.off = 0;
    this.idleFrom = 0;
    this.lastIdle = 0;
    this.startAt = [];
    this.dur = [];
    const rnd = lcg(7);
    const free = [0, 0, 0];
    for (let i = 0; i < N; i++) {
      let w = 0;
      if (free[1]! < free[w]!) w = 1;
      if (free[2]! < free[w]!) w = 2;
      const d = 350 + rnd() * 550;
      this.startAt[i] = free[w]!;
      this.dur[i] = d;
      free[w] = free[w]! + d + 380;
    }
    this.keys = new Array<string>(N).fill('');
    const cv = this.cv!;
    if (cv.width && this.bw) {
      this.ctx!.clearRect(0, 0, cv.width, cv.height);
      this.paintSharp(0);
      this.pickColors();
    }
    if (this.wcv?.width) this.wordSharp(0);
    this.count = this.reduce ? N : 0;
    this.set({ done: new Array<boolean>(N).fill(this.reduce), dom: this.dom });
  }

  private barX(i: number): number {
    return Math.round(i * (this.bw + this.gap));
  }
  private barW(i: number): number {
    return Math.round(i * (this.bw + this.gap) + this.bw) - this.barX(i);
  }

  private tick(now: number): void {
    const cv = this.cv!;
    if (!cv.width || !this.bw) return;
    if (this.t0 === null) this.t0 = now + 500;
    const STEP = 80;
    const e0 = now - this.t0;
    const done: boolean[] = [];
    let n = 0;
    for (let i = 0; i < N; i++) {
      let key = 'v';
      if (!this.reduce) {
        const e = e0 - this.startAt[i]!;
        const dur = this.dur[i]!;
        if (e < 0) key = 'q';
        else if (e < dur) key = 'n' + Math.floor(e / 80);
        else if (e < dur + STEP * SIZES.length) key = 'p' + Math.floor((e - dur) / STEP);
      }
      done[i] = key === 'v';
      if (done[i]) n++;
      if (key !== this.keys[i]) {
        this.keys[i] = key;
        this.paintBar(i, key);
      }
    }
    if (this.wdirty) {
      this.wdirty = false;
      for (let i = 0; i < N; i++) this.wordBar(i, this.keys[i] || 'q');
    }
    if (n !== this.count) {
      this.count = n;
      this.set({ done });
    }
    // once all frames are in place the film plays: each column keeps advancing through frames
    if (n === N && !this.reduce) {
      if (!this.idleFrom) this.idleFrom = now;
      if (now - this.lastIdle > 66) {
        this.lastIdle = now;
        this.off = (now - this.idleFrom) / 1000;
        if (this.inView(cv)) {
          this.paintSharp(this.off);
          for (let i = 0; i < N; i++) this.blit(i);
        }
        if (this.wcv?.width && this.inView(this.wcv)) {
          this.wordSharp(this.off);
          for (let i = 0; i < N; i++) this.wordBar(i, 'v');
        }
      }
    }
  }

  private blit(i: number): void {
    const x = this.barX(i);
    const w = this.barW(i);
    const H = this.cv!.height;
    this.ctx!.drawImage(this.sharp, x, 0, w, H, x, 0, w, H);
  }

  private paintBar(i: number, key: string): void {
    this.wordBar(i, key);
    const c = this.ctx!;
    const H = this.cv!.height;
    const x0 = this.barX(i);
    const bw = this.barW(i);
    const k = key.charAt(0);
    if (k === 'q') {
      c.fillStyle = '#0c0c0c';
      c.fillRect(x0, 0, bw, H);
      return;
    }
    if (k === 'n') {
      this.noise(c, x0, bw, H, Math.max(2, Math.round(5 * this.dpr)));
      return;
    }
    if (k === 'p') {
      this.mosaic(c, this.sharp, x0, bw, H, SIZES[Number(key.slice(1))]! * this.dpr);
      return;
    }
    this.blit(i);
  }

  // each column shows its own loop frame, cut to its own strip of the image
  private paintSharp(off: number): void {
    const c = this.sctx;
    const W = this.sharp.width;
    const H = this.sharp.height;
    for (let i = 0; i < N; i++) {
      c.save();
      c.beginPath();
      c.rect(this.barX(i), 0, this.barW(i), H);
      c.clip();
      this.scene(c, W, H, ((i + off) / N) % 1);
      c.restore();
    }
  }

  // one colour per frame, taken from the frame itself: the hue covering most of its column
  private pickColors(): void {
    const t = this.tiny;
    const tc = this.tctx;
    const H = this.sharp.height;
    const out: string[] = [];
    for (let i = 0; i < N; i++) {
      t.width = 4;
      t.height = 48;
      tc.imageSmoothingEnabled = true;
      tc.drawImage(this.sharp, this.barX(i), 0, this.barW(i), H, 0, 0, 4, 48);
      const d = tc.getImageData(0, 0, 4, 48).data;
      const bins: [number, number, number, number][] = [];
      for (let b = 0; b < 12; b++) bins.push([0, 0, 0, 0]);
      for (let j = 0; j < d.length; j += 4) {
        const r = d[j]!;
        const g = d[j + 1]!;
        const bl = d[j + 2]!;
        const mx = Math.max(r, g, bl);
        const ch = mx - Math.min(r, g, bl);
        if (ch < 48) continue;
        let h = mx === r ? ((g - bl) / ch) % 6 : mx === g ? (bl - r) / ch + 2 : (r - g) / ch + 4;
        if (h < 0) h += 6;
        const bin = bins[Math.floor(h * 2) % 12]!;
        bin[0] += r * ch;
        bin[1] += g * ch;
        bin[2] += bl * ch;
        bin[3] += ch;
      }
      let top = bins[0]!;
      for (const b of bins) if (b[3] > top[3]) top = b;
      if (!top[3]) {
        out.push('#EDEDED');
        continue;
      }
      const r = top[0] / top[3];
      const g = top[1] / top[3];
      const bl = top[2] / top[3];
      const f = 235 / Math.max(r, g, bl, 1);
      out.push(`rgb(${Math.round(r * f)},${Math.round(g * f)},${Math.round(bl * f)})`);
    }
    this.dom = out;
  }

  // ---------- footer word: the same render through the letters ----------
  // The canvas sits under the word. The word is white on the footer colour and blends with darken, so the canvas shows only
  // inside the letters. Each of the 24 columns follows its own hero frame: dim, noise, grey blocks, picture.

  private wordInit(cv: HTMLCanvasElement): void {
    this.wcv = cv;
    this.wctx = ctx2d(cv);
    this.wordFit();
    this.observe(cv, () => this.wordFit());
  }

  private wordFit(): void {
    const cv = this.wcv!;
    const dpr = dprNow();
    const w = Math.max(1, Math.round(cv.clientWidth * dpr));
    const h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (w === cv.width && h === cv.height) return;
    cv.width = w;
    cv.height = h;
    this.wsharp.width = w;
    this.wsharp.height = h;
    this.wdpr = dpr;
    this.wordSharp(this.off);
    this.wdirty = true;
  }

  private wordSharp(off: number): void {
    const c = this.wsctx;
    const W = this.wsharp.width;
    const H = this.wsharp.height;
    for (let i = 0; i < N; i++) {
      const x0 = Math.round((i * W) / N);
      const w = Math.round(((i + 1) * W) / N) - x0;
      c.save();
      c.beginPath();
      c.rect(x0, 0, w, H);
      c.clip();
      this.scene(c, W, H, ((i + off) / N) % 1, 3.2);
      c.restore();
    }
    // dark lifts to the dim grey of the undeveloped word so the letters keep their shape
    c.globalCompositeOperation = 'lighten';
    c.fillStyle = '#1E1E1E';
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'source-over';
  }

  private wordBar(i: number, key: string): void {
    const cv = this.wcv;
    if (!cv?.width) return;
    const c = this.wctx!;
    const W = cv.width;
    const H = cv.height;
    const x0 = Math.round((i * W) / N);
    const w = Math.round(((i + 1) * W) / N) - x0;
    const k = key.charAt(0);
    if (k === 'q') {
      c.fillStyle = '#1E1E1E';
      c.fillRect(x0, 0, w, H);
      return;
    }
    if (k === 'n') {
      this.noise(c, x0, w, H, Math.max(2, Math.round(5 * this.wdpr)));
      return;
    }
    if (k === 'p') {
      this.mosaic(c, this.wsharp, x0, w, H, SIZES[Number(key.slice(1))]! * this.wdpr);
      return;
    }
    c.drawImage(this.wsharp, x0, 0, w, H, x0, 0, w, H);
  }

  // ---------- pay for one frame ----------

  private demoInit(cv: HTMLCanvasElement): void {
    this.dcv = cv;
    this.dctx = ctx2d(cv);
    this.demoFit();
    this.observe(cv, () => this.demoFit());
  }

  private demoFit(): void {
    const cv = this.dcv!;
    const dpr = dprNow();
    const w = Math.max(1, Math.round(cv.clientWidth * dpr));
    const h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (w === cv.width && h === cv.height) return;
    cv.width = w;
    cv.height = h;
    this.ddpr = dpr;
    this.dsharp.width = w;
    this.dsharp.height = h;
    this.scene(ctx2d(this.dsharp), w, h, 0.46);
    // what a dishonest worker sends instead of a render
    this.dgarb.width = w;
    this.dgarb.height = h;
    const g = ctx2d(this.dgarb);
    const s = Math.max(4, Math.round(10 * dpr));
    const rnd = lcg(23);
    for (let y = 0; y < h; y += s) {
      for (let x = 0; x < w; x += s) {
        g.fillStyle = `hsl(${Math.floor(rnd() * 360)},55%,${6 + Math.floor(rnd() * 30)}%)`;
        g.fillRect(x, y, s, s);
      }
    }
    this.demoPaint();
  }

  private demoPaint(): void {
    const c = this.dctx!;
    const W = this.dcv!.width;
    const H = this.dcv!.height;
    const v = this.dview;
    const dpr = this.ddpr;
    if (!W || !H) return;
    if (v.mode === 'locked') {
      this.noise(c, 0, W, H, Math.max(3, Math.round(8 * dpr)));
      return;
    }
    if (v.mode === 'mosaic') {
      this.mosaic(c, v.src, 0, W, H, v.size * dpr);
      return;
    }
    c.drawImage(v.src, 0, 0);
    if (v.mode === 'bad') {
      c.fillStyle = 'rgba(0,0,0,0.45)';
      c.fillRect(0, 0, W, H);
      c.strokeStyle = 'rgba(0,0,0,0.6)';
      c.lineWidth = 2 * dpr;
      c.beginPath();
      for (let x = -H; x < W; x += 16 * dpr) {
        c.moveTo(x, H);
        c.lineTo(x + H, 0);
      }
      c.stroke();
      const m = Math.min(W, H) * 0.16;
      c.strokeStyle = '#F2453A';
      c.lineWidth = 5 * dpr;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(W / 2 - m, H / 2 - m);
      c.lineTo(W / 2 + m, H / 2 + m);
      c.moveTo(W / 2 + m, H / 2 - m);
      c.lineTo(W / 2 - m, H / 2 + m);
      c.stroke();
      c.lineCap = 'butt';
    }
  }

  private demoSet(o: Partial<DemoState>): void {
    this.dst = { ...this.dst, ...o };
    this.set({ demo: this.dst });
  }

  private demoStop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private demoRun(bad: boolean): void {
    if (!this.dcv) return;
    const ph = this.dst.phase;
    if (ph === 'paying' || ph === 'reveal') return;
    this.demoStop();
    const src = bad ? this.dgarb : this.dsharp;
    const live = !this.reduced();
    const at = (ms: number, fn: () => void) => {
      this.timers.push(setTimeout(fn, live ? ms : 0));
    };
    this.dview = { mode: 'locked' };
    this.demoPaint();
    this.demoSet({ phase: 'paying', bad, checks: [] });
    at(700, () => this.demoSet({ phase: 'reveal' }));
    [48, 24, 12, 6].forEach((p, j) =>
      at(700 + j * 90, () => {
        this.dview = { mode: 'mosaic', src, size: p };
        this.demoPaint();
      }),
    );
    at(1060, () => {
      this.dview = { mode: 'sharp', src };
      this.demoPaint();
    });
    at(1250, () => this.demoSet({ checks: [C1] }));
    if (!bad) {
      at(1550, () => this.demoSet({ checks: [C1, C2] }));
      at(1850, () => this.demoSet({ checks: [C1, C2, C3] }));
      at(2100, () => this.demoSet({ phase: 'verified' }));
    } else {
      at(1550, () => this.demoSet({ checks: [C1, C2_BAD] }));
      at(1800, () => {
        this.dview = { mode: 'bad', src };
        this.demoPaint();
        this.demoSet({ phase: 'rejected' });
      });
    }
  }

  // ---------- payments: you, the hub, three workers ----------

  private pathInit(box: HTMLElement): void {
    const cv = box.querySelector('canvas');
    if (!cv) return;
    this.pbox = box;
    this.pcv = cv;
    this.pctx = ctx2d(cv);
    this.pathFit();
    this.observe(box, () => this.pathFit());
    this.pathReset();
  }

  // where the lines run: from the block edges as they are laid out now
  private pathFit(): void {
    const box = this.pbox!;
    const cv = this.pcv!;
    const dpr = dprNow();
    const r = box.getBoundingClientRect();
    const sc = box.offsetWidth ? r.width / box.offsetWidth : 1;
    const w = Math.max(1, Math.round(box.clientWidth * dpr));
    const h = Math.max(1, Math.round(box.clientHeight * dpr));
    if (w !== cv.width || h !== cv.height) {
      cv.width = w;
      cv.height = h;
    }
    this.pdpr = dpr;
    const pt = (el: Element, side: 'l' | 'r'): Pt => {
      const b = el.getBoundingClientRect();
      return { x: (((side === 'r' ? b.right : b.left) - r.left) / sc) * dpr, y: ((b.top + b.height / 2 - r.top) / sc) * dpr };
    };
    const you = box.querySelector('[data-node="you"]');
    const hub = box.querySelector('[data-node="hub"]');
    const ws = box.querySelectorAll('[data-node="w"]');
    if (!you || !hub || !ws.length) {
      this.geo = null;
      return;
    }
    const w2 = Array.from(ws, (el) => pt(el, 'l'));
    const c = pt(hub, 'r');
    this.geo = { a: pt(you, 'r'), b: pt(hub, 'l'), c, w: w2, jx: c.x + (w2[0]!.x - c.x) / 2 };
  }

  private pathReset(): void {
    const done = this.reduced();
    this.pst = done ? { paid: 3.6, hub: 0.18, w: [1.14, 1.14, 1.14] } : { paid: 0, hub: 0, w: [0, 0, 0] };
    this.dots = [];
    this.pn = 0;
    this.pnext = 0;
    this.pwait = 0;
    this.pathPush();
  }

  private pathPush(): void {
    this.set({ path: { paid: this.pst.paid, hub: this.pst.hub, w: this.pst.w.slice() } });
  }

  private pathTick(now: number): void {
    if (now - this.pfit > 700) {
      this.pfit = now;
      this.pathFit();
    }
    const g = this.geo;
    if (!g) return;
    const c = this.pctx!;
    const dpr = this.pdpr;
    c.clearRect(0, 0, this.pcv!.width, this.pcv!.height);
    c.strokeStyle = '#333333';
    c.lineWidth = Math.max(1, dpr);
    c.beginPath();
    c.moveTo(g.a.x, g.a.y);
    c.lineTo(g.b.x, g.b.y);
    c.moveTo(g.c.x, g.c.y);
    c.lineTo(g.jx, g.c.y);
    c.moveTo(g.jx, g.w[0]!.y);
    c.lineTo(g.jx, g.w[g.w.length - 1]!.y);
    for (const w of g.w) {
      c.moveTo(g.jx, w.y);
      c.lineTo(w.x, w.y);
    }
    c.stroke();
    if (this.reduced()) return;
    let changed = false;
    // one payment per frame, each in its frame's colour
    if (this.pn < N && now >= this.pnext) {
      this.dots.push({ k: this.pn % g.w.length, t0: now, color: this.dom[this.pn] ?? '#EDEDED', fee: false });
      this.pn++;
      this.pnext = now + 800;
      this.pst.paid += 0.15;
      changed = true;
    }
    const DUR = 1500;
    const ease = (q: number) => (q < 0.5 ? 2 * q * q : 1 - Math.pow(-2 * q + 2, 2) / 2);
    const keep: Dot[] = [];
    for (const d of this.dots) {
      const u = (now - d.t0) / DUR;
      if (u >= 1) {
        this.pst.w[d.k] = this.pst.w[d.k]! + 0.1425;
        changed = true;
        continue;
      }
      keep.push(d);
      if (u >= 0.45 && !d.fee) {
        d.fee = true;
        this.pst.hub += 0.0075;
        changed = true;
      }
      let x: number;
      let y: number;
      if (u < 0.4) {
        const q = ease(u / 0.4);
        x = g.a.x + (g.b.x - g.a.x) * q;
        y = g.a.y;
      } else if (u < 0.5) {
        continue;
      } else {
        const w = g.w[d.k]!;
        const l1 = g.jx - g.c.x;
        const l2 = Math.abs(w.y - g.c.y);
        const l3 = w.x - g.jx;
        const s = ease((u - 0.5) / 0.5) * (l1 + l2 + l3);
        if (s <= l1) {
          x = g.c.x + s;
          y = g.c.y;
        } else if (s <= l1 + l2) {
          x = g.jx;
          y = g.c.y + Math.sign(w.y - g.c.y) * (s - l1);
        } else {
          x = g.jx + (s - l1 - l2);
          y = w.y;
        }
      }
      c.fillStyle = d.color;
      c.beginPath();
      c.arc(x, y, 4.5 * dpr, 0, Math.PI * 2);
      c.fill();
    }
    this.dots = keep;
    if (changed) this.pathPush();
    // after the 24th payment, a pause, then the render starts over
    if (this.pn >= N && this.dots.length === 0) {
      if (!this.pwait) this.pwait = now + 2600;
      else if (now > this.pwait) this.pathReset();
    }
  }
}

/** Reveal received chunks quickly without changing provider output or scheduling an idle animation. */
export class StreamReveal {
  private readonly node: Text;
  private readonly win: Window;
  private readonly reducedMotion: MediaQueryList;
  private target = "";
  private frame?: number;
  private deadline?: number;
  private painted?: () => void;

  constructor(host: HTMLElement) {
    this.win = host.win;
    this.reducedMotion = this.win.matchMedia("(prefers-reduced-motion: reduce)");
    this.node = host.doc.createTextNode("");
    host.replaceChildren(this.node);
  }

  write(text: string, painted?: () => void) {
    this.painted = painted;
    if (text === this.target) return;
    this.target = text;
    if (!text.startsWith(this.node.data) || this.reducedMotion.matches) {
      this.dispose();
      this.node.data = text;
      this.painted?.();
    } else if (this.frame === undefined && this.node.length < text.length) {
      this.frame = this.win.requestAnimationFrame(this.paint);
    }
  }

  private paint = (now: number) => {
    this.frame = undefined;
    this.deadline ??= now + 100;
    const remaining = this.target.length - this.node.length;
    const frames = Math.max(1, Math.ceil((this.deadline - now) / 16));
    let end = this.node.length + Math.max(1, Math.ceil(remaining / frames));
    const next = this.target.charCodeAt(end);
    if (next >= 0xdc00 && next <= 0xdfff) end++;
    this.node.appendData(this.target.slice(this.node.length, end));
    this.painted?.();
    if (this.node.length < this.target.length) this.frame = this.win.requestAnimationFrame(this.paint);
    else this.deadline = undefined;
  };

  dispose() {
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.deadline = undefined;
  }
}

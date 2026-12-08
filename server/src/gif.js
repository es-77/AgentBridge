// Turns recorded PNG frames into an animated GIF with click circles, drag lines and a progress bar.
import gifenc from 'gifenc';

const { GIFEncoder, quantize, applyPalette } = gifenc;
import { PNG } from 'pngjs';

const ORANGE = [217, 119, 6];
const RED = [220, 38, 38];

function setPx(d, W, H, x, y, c) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
}

function ring(d, W, H, cx, cy, r, thick, c) {
  for (let y = -r - thick; y <= r + thick; y++) {
    for (let x = -r - thick; x <= r + thick; x++) {
      const dist = Math.sqrt(x * x + y * y);
      if (dist >= r - thick / 2 && dist <= r + thick / 2) setPx(d, W, H, cx + x, cy + y, c);
    }
  }
}

function line(d, W, H, x0, y0, x1, y1, thick, c) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    for (let a = -thick; a <= thick; a++) for (let b = -thick; b <= thick; b++) setPx(d, W, H, x + a, y + b, c);
  }
}

function rect(d, W, H, x0, y0, w, h, c) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) setPx(d, W, H, x, y, c);
}

function resizeNearest(src, sw, sh, dw, dh) {
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.floor((y * sh) / dh);
    for (let x = 0; x < dw; x++) {
      const sx = Math.floor((x * sw) / dw);
      const si = (sy * sw + sx) * 4;
      const di = (y * dw + x) * 4;
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = 255;
    }
  }
  return out;
}

/**
 * frames: [{ png: Buffer, scale: number (image px per CSS px), action?: { type, coordinate?, start? } }]
 */
export function encodeGif(frames, opts = {}) {
  const { showClickIndicators = true, showDragPaths = true, showProgressBar = true, quality = 10 } = opts;
  const colors = quality <= 5 ? 256 : quality <= 15 ? 128 : 64;
  const decoded = frames.map((f) => ({ ...f, img: PNG.sync.read(f.png) }));
  const W = decoded[0].img.width;
  const H = decoded[0].img.height;
  const gif = GIFEncoder();
  decoded.forEach((f, i) => {
    const { width, height, data } = f.img;
    const px = width === W && height === H ? new Uint8Array(data) : resizeNearest(data, width, height, W, H);
    const k = (f.scale || 1) * (W / width);
    const a = f.action;
    if (a?.coordinate && showClickIndicators && /click|hover|scroll/.test(a.type)) {
      const [x, y] = a.coordinate.map((v) => v * k);
      ring(px, W, H, x, y, Math.max(8, 14 * k), 3, ORANGE);
      ring(px, W, H, x, y, 2, 2, ORANGE);
    }
    if (a?.type === 'left_click_drag' && a.start && a.coordinate && showDragPaths) {
      const [x0, y0] = a.start.map((v) => v * k);
      const [x1, y1] = a.coordinate.map((v) => v * k);
      line(px, W, H, x0, y0, x1, y1, 1, RED);
      ring(px, W, H, x1, y1, Math.max(6, 10 * k), 3, RED);
    }
    if (showProgressBar) {
      rect(px, W, H, 0, H - 5, W, 5, [40, 40, 40]);
      rect(px, W, H, 0, H - 5, Math.round((W * (i + 1)) / decoded.length), 5, ORANGE);
    }
    const palette = quantize(px, colors);
    const index = applyPalette(px, palette);
    gif.writeFrame(index, W, H, { palette, delay: i === decoded.length - 1 ? 2000 : 900 });
  });
  gif.finish();
  return Buffer.from(gif.bytes());
}

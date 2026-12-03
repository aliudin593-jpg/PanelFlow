// Renders one still video frame per panel (blurred background + panel +
// subtitle), matching the look of the browser export. Used by the desktop
// exporter, which hands the frames to ffmpeg.

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar panel'));
    img.src = url;
  });
}

function drawSubtitle(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number, fontPx: number) {
  ctx.save();
  ctx.font = `bold ${fontPx}px "Inter", "Arial", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = Math.round(fontPx * 0.27);
  ctx.lineJoin = 'round';
  ctx.fillStyle = '#FFFFFF';
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  const startY = y - (lines.length - 1) * lineHeight;
  lines.forEach((l, i) => { ctx.strokeText(l, x, startY + i * lineHeight); ctx.fillText(l, x, startY + i * lineHeight); });
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function hashString(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function seeded(seed: number) { let t = seed || 1; return () => { t = (t + 0x6D2B79F5) | 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; }

export async function renderPanelFrame(
  imageUrl: string,
  opts: { width: number; height: number; subtitle?: string }
): Promise<ArrayBuffer> {
  const { width, height } = opts;
  const img = await loadImage(imageUrl);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const k = Math.min(width, height) / 1080;
  const rand = seeded(hashString(imageUrl.slice(-2000)));

  // 1. background: the panel itself, enlarged, blurred and colour-graded
  const bg = document.createElement('canvas');
  bg.width = width > height ? 480 : 270;
  bg.height = width > height ? 270 : 480;
  const bctx = bg.getContext('2d')!;
  try { bctx.filter = 'blur(6px) saturate(1.35) brightness(0.8)'; } catch {}
  const bs = Math.max(bg.width / img.width, bg.height / img.height) * 1.25;
  bctx.drawImage(img, (bg.width - img.width * bs) / 2, (bg.height - img.height * bs) / 2, img.width * bs, img.height * bs);
  try { bctx.filter = 'none'; } catch {}
  ctx.fillStyle = '#0d0e14';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bg, 0, 0, width, height);

  // 2. cinematic grade: cool shadows / warm light, then a vignette
  const grade = ctx.createLinearGradient(0, 0, width, height);
  grade.addColorStop(0, 'rgba(40, 70, 160, 0.18)');
  grade.addColorStop(1, 'rgba(200, 90, 40, 0.14)');
  ctx.fillStyle = grade;
  ctx.fillRect(0, 0, width, height);
  const vig = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.3, width / 2, height / 2, Math.hypot(width, height) * 0.6);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.65)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  // 3. soft bokeh lights drifting in the background (same layout for the same panel)
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < 18; i++) {
    const cx = rand() * width, cy = rand() * height, r = (20 + rand() * 90) * k;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const hue = 30 + rand() * 200;
    g.addColorStop(0, `hsla(${hue}, 80%, 75%, ${0.08 + rand() * 0.12})`);
    g.addColorStop(1, `hsla(${hue}, 80%, 75%, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  // 4. the panel: centred with a margin (room for the camera move), rounded corners,
  //    a thin light border and a deep shadow
  const scale = Math.min(width / img.width, height / img.height) * 0.88;
  const dw = img.width * scale, dh = img.height * scale;
  const x = (width - dw) / 2, y = (height - dh) / 2;
  const radius = 14 * k;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
  ctx.shadowBlur = 40 * k;
  ctx.shadowOffsetY = 12 * k;
  roundRect(ctx, x, y, dw, dh, radius);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, x, y, dw, dh, radius);
  ctx.clip();
  ctx.drawImage(img, x, y, dw, dh);
  ctx.restore();
  ctx.save();
  roundRect(ctx, x, y, dw, dh, radius);
  ctx.lineWidth = Math.max(2, 3 * k);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.stroke();
  ctx.restore();

  if (opts.subtitle?.trim()) {
    const fontPx = Math.round(44 * k);
    const maxWidth = Math.max(width * 0.75, dw - 60 * k);
    const subY = Math.min(height - 120 * k, y + dh - 45 * k);
    drawSubtitle(ctx, opts.subtitle.trim(), width / 2, subY, maxWidth, Math.round(55 * k), fontPx);
  }

  const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob gagal'))), 'image/png'));
  return blob.arrayBuffer();
}

/** A short card shown before each chapter when several chapters are merged into one video. */
export async function renderTitleCard(title: string, subtitle: string, opts: { width: number; height: number; backgroundUrl?: string }): Promise<ArrayBuffer> {
  const { width, height } = opts;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b0c12';
  ctx.fillRect(0, 0, width, height);
  if (opts.backgroundUrl) {
    try {
      const img = await loadImage(opts.backgroundUrl);
      const bg = document.createElement('canvas');
      bg.width = width > height ? 400 : 225; bg.height = width > height ? 225 : 400;
      const b = bg.getContext('2d')!;
      try { b.filter = 'blur(4px)'; } catch {}
      const s = Math.max(bg.width / img.width, bg.height / img.height) * 1.15;
      b.drawImage(img, (bg.width - img.width * s) / 2, (bg.height - img.height * s) / 2, img.width * s, img.height * s);
      ctx.drawImage(bg, 0, 0, width, height);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(0, 0, width, height);
    } catch { /* plain background */ }
  }
  const k = Math.min(width, height) / 1080;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${Math.round(96 * k)}px "Inter", "Arial", sans-serif`;
  ctx.fillText(title, width / 2, height / 2 - 30 * k, width * 0.9);
  if (subtitle) {
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = `600 ${Math.round(44 * k)}px "Inter", "Arial", sans-serif`;
    ctx.fillText(subtitle, width / 2, height / 2 + 70 * k, width * 0.9);
  }
  const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob gagal'))), 'image/png'));
  return blob.arrayBuffer();
}

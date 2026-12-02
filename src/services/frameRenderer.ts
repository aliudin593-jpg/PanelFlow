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

  // blurred background, rendered small then stretched (cheap and soft)
  const bg = document.createElement('canvas');
  bg.width = width > height ? 400 : 225;
  bg.height = width > height ? 225 : 400;
  const bctx = bg.getContext('2d')!;
  try { bctx.filter = 'blur(3.5px)'; } catch {}
  const bs = Math.max(bg.width / img.width, bg.height / img.height) * 1.15;
  bctx.drawImage(img, (bg.width - img.width * bs) / 2, (bg.height - img.height * bs) / 2, img.width * bs, img.height * bs);
  try { bctx.filter = 'none'; } catch {}
  bctx.fillStyle = 'rgba(0, 0, 0, 0.23)';
  bctx.fillRect(0, 0, bg.width, bg.height);
  ctx.fillStyle = '#12131a';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bg, 0, 0, width, height);

  // panel, centred with a soft shadow
  const scale = Math.min(width / img.width, height / img.height);
  const dw = img.width * scale, dh = img.height * scale;
  const x = (width - dw) / 2, y = (height - dh) / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 15;
  ctx.shadowOffsetY = 6;
  ctx.drawImage(img, x, y, dw, dh);
  ctx.restore();

  if (opts.subtitle?.trim()) {
    const k = Math.min(width, height) / 1080; // scale text with resolution
    const fontPx = Math.round(44 * k);
    const maxWidth = Math.max(width * 0.75, dw - 60 * k);
    const subY = Math.min(height - 120 * k, y + dh - 45 * k);
    drawSubtitle(ctx, opts.subtitle.trim(), width / 2, subY, maxWidth, Math.round(55 * k), fontPx);
  }

  const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob gagal'))), 'image/png'));
  return blob.arrayBuffer();
}

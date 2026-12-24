
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Scissors, Check, X, Plus, ZoomIn, ZoomOut, Maximize, Move, ArrowsUpFromLine, Wand2, Sparkles, Loader2 } from 'lucide-react';
import type { SuggestionSource } from '../services/cutLearning';
import { pageBoxToStrip, joinAcrossPages, type StripLayout } from '../services/stitch';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  id?: string; // Preserve panel ID
}

interface ManualPanelSelectorProps {
  /** labelled lines across the strip (0-1000), e.g. where each chapter of a batch starts */
  marks?: { y: number; label: string }[];
  images: string[];
  initialPageIndex?: number;
  initialRects?: { pageIndex: number; rects: Rect[] }[];
  onComplete: (
    rectsByPage: { pageIndex: number; rects: Rect[] }[],
    meta: { suggestions: Record<number, { source: SuggestionSource; rects: Rect[] }> }
  ) => void;
  onCancel: () => void;
  /** Pre-cut the page: 'local-style' = learned offline cutter, 'gemini-style' = AI with my examples */
  onSuggest?: (pageIndex: number, source: 'local-style' | 'gemini-style') => Promise<Rect[]>;
  /** hide the AI (Gemini) suggestion button */
  localOnly?: boolean;
  /** label of the button on the last page (default "Finish") */
  finishLabel?: string;
  /** what is being cut, e.g. "Barbarian · Chapter 4" (shown in the header) */
  title?: string;
  /** all pages as one long strip with no gap (boxes are in 0-1000 of the whole strip, returned as page 0) */
  strip?: StripLayout;
  /** the boxes after every change (for autosave) */
  onChange?: (rects: Rect[]) => void;
}


/**
 * Panel numbers always follow the position on the page, top to bottom: a box drawn between
 * panel 1 and 2 becomes 2 and the lower one becomes 3. Boxes side by side (same row) keep the
 * order they had, so a right-to-left manga row is not flipped. Returns the new order as old indexes.
 */
export function topDownOrder(rects: { y: number; height: number }[]): number[] {
  const top = (i: number) => Math.min(rects[i].y, rects[i].y + rects[i].height);
  const h = (i: number) => Math.abs(rects[i].height);
  const byTop = rects.map((_, i) => i).sort((a, b) => top(a) - top(b) || a - b);
  const rows: number[][] = [];
  for (const i of byTop) {
    const row = rows[rows.length - 1];
    // same row: overlaps the row's first box by more than half of the smaller height
    const f = row?.[0];
    if (row && Math.min(top(f) + h(f), top(i) + h(i)) - top(i) > Math.min(h(f), h(i)) / 2) row.push(i);
    else rows.push([i]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a - b));
}

export function ManualPanelSelector({ images, initialPageIndex = 0, initialRects = [], onComplete, onCancel, onSuggest, localOnly, finishLabel, strip, title, marks, onChange }: ManualPanelSelectorProps) {
  const pageCount = strip ? 1 : images.length;
  const [suggestions, setSuggestions] = useState<Record<number, { source: SuggestionSource; rects: Rect[] }>>({});
  const [suggesting, setSuggesting] = useState<null | 'local-style' | 'gemini-style'>(null);
  const [currentPageIndex, setCurrentPageIndex] = useState(initialPageIndex);
  const [allRects, setAllRects] = useState<{ pageIndex: number; rects: Rect[] }[]>(initialRects);
  const [currentPageRects, setCurrentPageRects] = useState<Rect[]>([]);
  const [currentRect, setCurrentRect] = useState<Rect | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [resizingIndex, setResizingIndex] = useState<number | null>(null);
  const [resizeHandle, setResizeHandle] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  // a chapter opens at 30% (Dicky's preference): the whole long strip is in view
  const START_ZOOM = 0.2;
  const [zoom, setZoom] = useState(START_ZOOM);
  const [fitMode, setFitMode] = useState<'screen' | 'width' | 'height'>('width');
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(strip ? { w: strip.width, h: strip.height } : null);
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [spaceHeld, setSpaceHeld] = useState(false);

  // undo / redo for the boxes of the current page
  const undoStack = useRef<Rect[][]>([]);
  const redoStack = useRef<Rect[][]>([]);
  const rectsRef = useRef<Rect[]>([]);
  rectsRef.current = currentPageRects;
  const selectedRef = useRef<number | null>(null);
  selectedRef.current = selectedIndex;
  const snapshot = () => { undoStack.current.push(rectsRef.current.map(r => ({ ...r }))); if (undoStack.current.length > 100) undoStack.current.shift(); redoStack.current = []; };
  const undo = () => { const prev = undoStack.current.pop(); if (!prev) return; redoStack.current.push(rectsRef.current); setCurrentPageRects(prev); setSelectedIndex(null); };
  /** set boxes in top-to-bottom order; `follow` = old index whose new index is returned (for the selection) */
  const setSorted = (rects: Rect[], follow: number | null = null) => {
    const order = topDownOrder(rects);
    setCurrentPageRects(order.map((i) => rects[i]));
    return follow === null ? null : order.indexOf(follow);
  };
  const redo = () => { const next = redoStack.current.pop(); if (!next) return; undoStack.current.push(rectsRef.current); setCurrentPageRects(next); setSelectedIndex(null); };

  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLElement | null>(null);
  const lastClient = useRef<{ x: number; y: number } | null>(null);
  const panStart = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const zoomAnchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);

  // space for the header (top) and the floating bottom bar, so the image is never hidden under them
  const PAD_TOP = 112;
  const PAD_BOTTOM = 150;
  const PAD_SIDE = 32;

  useEffect(() => {
    const existing = allRects.find(r => r.pageIndex === currentPageIndex);
    setCurrentPageRects(existing ? existing.rects : []);
    undoStack.current = []; redoStack.current = [];
    setSelectedIndex(null);
    setZoom(START_ZOOM);
    if (containerRef.current) { containerRef.current.scrollTop = 0; containerRef.current.scrollLeft = 0; }
  }, [currentPageIndex, allRects]);

  useEffect(() => { if (!strip) setNatural(null); }, [currentPageIndex]);

  // a text field of the previous screen may still have focus: then Delete / arrows would not reach us
  useEffect(() => { (document.activeElement as HTMLElement | null)?.blur?.(); }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewport({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // displayed size of the page (real layout size, so the area can scroll)
  const ratio = natural ? natural.h / natural.w : 1.4;
  const availW = Math.max(200, viewport.w - PAD_SIDE * 2);
  const availH = Math.max(200, viewport.h - PAD_TOP - PAD_BOTTOM);
  const baseW = fitMode === 'width' ? Math.min(availW, 1200)
    : fitMode === 'height' ? availH / ratio
    : Math.min(availW, availH / ratio);
  const dispW = Math.round(baseW * zoom);
  const dispH = Math.round(dispW * ratio);

  // a batch has hundreds of long pages: only those near the screen get an image
  const [near, setNear] = useState<[number, number]>([0, 0]);
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !strip) return;
    const look = () => {
      const k = dispH / strip.height, from = el.scrollTop - PAD_TOP - el.clientHeight * 1.5, to = el.scrollTop - PAD_TOP + el.clientHeight * 2.5;
      let a = strip.pages.findIndex((p) => (p.top + p.height) * k > from), b = a;
      if (a < 0) a = b = strip.pages.length - 1;
      while (b + 1 < strip.pages.length && strip.pages[b + 1].top * k < to) b++;
      setNear((n) => (n[0] === a && n[1] === b ? n : [a, b]));
    };
    look();
    el.addEventListener('scroll', look, { passive: true });
    return () => el.removeEventListener('scroll', look);
  }, [strip, dispH, viewport]);

  // the first run still has the empty list from before the boxes were filled in
  const changes = useRef(0);
  useEffect(() => { if (changes.current++) onChange?.(currentPageRects); }, [currentPageRects]);

  // keep the point under the mouse fixed when zooming with Ctrl + wheel
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = containerRef.current;
    const img = imgRef.current;
    if (!a || !el || !img) return;
    zoomAnchor.current = null;
    const r = img.getBoundingClientRect();
    el.scrollLeft += r.left + a.fx * r.width - a.cx;
    el.scrollTop += r.top + a.fy * r.height - a.cy;
  }, [dispW]);

  const saveCurrentPageRects = () => {
    setAllRects(prev => {
      const filtered = prev.filter(r => r.pageIndex !== currentPageIndex);
      return [...filtered, { pageIndex: currentPageIndex, rects: currentPageRects }];
    });
  };

  const handleNext = () => {
    // on the last page nothing is stored first: if the caller keeps the cutter open, the view stays where it is
    if (currentPageIndex < pageCount - 1) {
      saveCurrentPageRects();
      setCurrentPageIndex(currentPageIndex + 1);
    } else {
      const finalRects = allRects.filter(r => r.pageIndex !== currentPageIndex);
      onComplete([...finalRects, { pageIndex: currentPageIndex, rects: currentPageRects }], { suggestions });
    }
  };

  const handlePrev = () => {
    saveCurrentPageRects();
    if (currentPageIndex > 0) {
      setCurrentPageIndex(currentPageIndex - 1);
    }
  };

  const getNormalizedCoords = (p: { clientX: number; clientY: number }) => {
    if (!imgRef.current) return null;
    const rect = imgRef.current.getBoundingClientRect();
    const x = ((p.clientX - rect.left) / rect.width) * 1000;
    const y = ((p.clientY - rect.top) / rect.height) * 1000;
    return { x: Math.max(0, Math.min(1000, x)), y: Math.max(0, Math.min(1000, y)) };
  };

  const startPan = (e: React.MouseEvent) => {
    const el = containerRef.current;
    if (!el) return;
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 2) return;
    if (e.button === 1 || e.altKey || spaceHeld) {
      e.preventDefault(); // stop the browser's own middle-click autoscroll
      startPan(e);
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest('[data-remove]')) return; // the ✕ button handles itself

    const coords = getNormalizedCoords(e);
    if (!coords) return;
    lastClient.current = { x: e.clientX, y: e.clientY };

    if (target.dataset.handle && target.dataset.index !== undefined) {
      snapshot();
      setSelectedIndex(parseInt(target.dataset.index));
      setResizingIndex(parseInt(target.dataset.index));
      setResizeHandle(target.dataset.handle);
      return;
    }

    // clicking inside a box selects it (a drag still draws a new box)
    const box = target.closest('[data-box]') as HTMLElement | null;
    setSelectedIndex(box ? parseInt(box.dataset.box!) : null);

    setIsDrawing(true);
    setCurrentRect({ x: coords.x, y: coords.y, width: 0, height: 0 });
  };

  const applyMove = (p: { clientX: number; clientY: number }) => {
    if (isPanning && panStart.current && containerRef.current) {
      containerRef.current.scrollLeft = panStart.current.sl - (p.clientX - panStart.current.x);
      containerRef.current.scrollTop = panStart.current.st - (p.clientY - panStart.current.y);
      return;
    }

    const coords = getNormalizedCoords(p);
    if (!coords) return;

    if (resizingIndex !== null && resizeHandle) {
      setCurrentPageRects(prev => {
        const next = [...prev];
        const rect = { ...next[resizingIndex] };
        
        if (resizeHandle.includes('e')) rect.width = coords.x - rect.x;
        if (resizeHandle.includes('s')) rect.height = coords.y - rect.y;
        if (resizeHandle.includes('w')) {
          const right = rect.x + rect.width;
          rect.x = coords.x;
          rect.width = right - coords.x;
        }
        if (resizeHandle.includes('n')) {
          const bottom = rect.y + rect.height;
          rect.y = coords.y;
          rect.height = bottom - coords.y;
        }
        
        next[resizingIndex] = rect;
        return next;
      });
      return;
    }

    if (!isDrawing || !currentRect) return;
    setCurrentRect(prev => prev ? ({
      ...prev,
      width: coords.x - prev.x,
      height: coords.y - prev.y
    }) : null);
  };

  const handleMouseUp = () => {
    setIsPanning(false);
    panStart.current = null;
    lastClient.current = null;
    if (resizingIndex !== null) {
      // keep boxes with positive size after dragging a corner past the opposite one
      const fixed = rectsRef.current.map(r => ({
        x: r.width < 0 ? r.x + r.width : r.x,
        y: r.height < 0 ? r.y + r.height : r.y,
        width: Math.abs(r.width), height: Math.abs(r.height), ...(r.id ? { id: r.id } : {})
      }));
      setSelectedIndex(setSorted(fixed, resizingIndex));
    }
    setResizingIndex(null);
    setResizeHandle(null);

    if (!isDrawing || !currentRect) return;
    setIsDrawing(false);
    
    // minimum size in screen pixels (in 0-1000 units a tiny box on a long strip of many pages would be huge)
    const surf = imgRef.current?.getBoundingClientRect();
    const pxW = surf ? (Math.abs(currentRect.width) / 1000) * surf.width : Math.abs(currentRect.width);
    const pxH = surf ? (Math.abs(currentRect.height) / 1000) * surf.height : Math.abs(currentRect.height);
    if (pxW > 8 && pxH > 8) {
      const normalized = {
        x: currentRect.width < 0 ? currentRect.x + currentRect.width : currentRect.x,
        y: currentRect.height < 0 ? currentRect.y + currentRect.height : currentRect.y,
        width: Math.abs(currentRect.width),
        height: Math.abs(currentRect.height)
      };
      snapshot();
      setSelectedIndex(setSorted([...currentPageRects, normalized], currentPageRects.length));
    }
    setCurrentRect(null);
  };

  // listen on the window while dragging, so moving over the bars or outside the window does not break the drag
  const moveRef = useRef(applyMove); moveRef.current = applyMove;
  const upRef = useRef(handleMouseUp); upRef.current = handleMouseUp;
  const dragging = isPanning || isDrawing || resizingIndex !== null;
  useEffect(() => {
    if (!dragging) return;
    const mv = (e: MouseEvent) => { lastClient.current = { x: e.clientX, y: e.clientY }; moveRef.current(e); };
    const up = () => upRef.current();
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); };
  }, [dragging]);

  // auto-scroll while drawing / resizing a box near the top or bottom (or sides) of the work area
  const boxDrag = isDrawing || resizingIndex !== null;
  useEffect(() => {
    if (!boxDrag) return;
    let raf = 0;
    const tick = () => {
      const el = containerRef.current;
      const p = lastClient.current;
      if (el && p) {
        const r = el.getBoundingClientRect();
        const zoneTop = r.top + PAD_TOP;
        const zoneBottom = r.bottom - PAD_BOTTOM + 30;
        let dy = 0, dx = 0;
        if (p.y < zoneTop) dy = -Math.min(30, 4 + (zoneTop - p.y) / 4);
        else if (p.y > zoneBottom) dy = Math.min(30, 4 + (p.y - zoneBottom) / 4);
        if (p.x < r.left + 40) dx = -12; else if (p.x > r.right - 40) dx = 12;
        if (dy || dx) {
          const before = { t: el.scrollTop, l: el.scrollLeft };
          el.scrollTop += dy; el.scrollLeft += dx;
          if (el.scrollTop !== before.t || el.scrollLeft !== before.l) moveRef.current({ clientX: p.x, clientY: p.y });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [boxDrag]);

  // Ctrl + wheel zooms around the mouse; a plain wheel scrolls normally (Shift + wheel = sideways)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheelNative = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const img = imgRef.current;
      if (img) {
        const r = img.getBoundingClientRect();
        zoomAnchor.current = { fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height, cx: e.clientX, cy: e.clientY };
      }
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      setZoom(z => Math.max(0.1, Math.min(6, z * factor)));
    };
    container.addEventListener('wheel', handleWheelNative, { passive: false });
    return () => container.removeEventListener('wheel', handleWheelNative);
  }, []);

  const handleZoom = (delta: number) => {
    setZoom(prev => Math.max(0.1, Math.min(6, prev + delta)));
  };

  const resetZoom = () => {
    setZoom(1);
    setFitMode('screen');
  };

  const toggleFitMode = (mode: 'screen' | 'width' | 'height') => {
    setFitMode(mode);
    setZoom(1);
  };

  const runSuggest = async (source: 'local-style' | 'gemini-style') => {
    if (!onSuggest || suggesting) return;
    setSuggesting(source);
    try {
      // strip: ask per page and place the boxes on the strip
      const rects = strip
        ? joinAcrossPages(strip, (await Promise.all(strip.pages.map(async (_, i) => (await onSuggest(i, source)).map((r) => pageBoxToStrip(strip, i, r))))).flat())
        : await onSuggest(currentPageIndex, source);
      if (rects.length) {
        // keep ids of existing panels that the suggestion overlaps most, so script/audio survive
        const iou = (a: Rect, b: Rect) => {
          const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
          const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
          const inter = ix * iy;
          return inter / (a.width * a.height + b.width * b.height - inter || 1);
        };
        const free = currentPageRects.filter(r => r.id);
        snapshot();
        setSorted(rects.map(r => {
          let best = -1, bestIou = 0.5;
          free.forEach((o, i) => { const v = iou(r, o); if (v > bestIou) { bestIou = v; best = i; } });
          if (best < 0) return { ...r };
          const id = free[best].id;
          free.splice(best, 1);
          return { ...r, id };
        }));
        setSuggestions(prev => ({ ...prev, [currentPageIndex]: { source, rects } }));
      }
    } finally {
      setSuggesting(null);
    }
  };

  // keyboard: Ctrl+Z / Ctrl+Y undo-redo, Enter or -> next page, <- previous page,
  // Delete / Backspace removes the selected box (or the last one), Esc deselects,
  // G = "Gaya Saya", +/- zoom, 0 = fit, Home/End = top/bottom of the page, hold Space + drag = move the view
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === ' ') { e.preventDefault(); setSpaceHeld(true); return; }
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      // one long strip: PageUp/PageDown/arrows scroll it, finishing is only the Selesai button
      else if (!strip && (k === 'enter' || k === 'arrowright' || k === 'pagedown')) { e.preventDefault(); handleNextRef.current(); }
      else if (!strip && (k === 'arrowleft' || k === 'pageup')) { e.preventDefault(); handlePrevRef.current(); }
      else if ((k === 'delete' || k === 'backspace') && rectsRef.current.length) {
        e.preventDefault();
        const sel = selectedRef.current;
        const idx = sel !== null && sel < rectsRef.current.length ? sel : rectsRef.current.length - 1;
        removeRectRef.current(idx);
      }
      else if (k === 'escape') setSelectedIndex(null);
      else if (k === 'home') { e.preventDefault(); containerRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); }
      else if (k === 'end') { e.preventDefault(); const c = containerRef.current; c?.scrollTo({ top: c.scrollHeight, behavior: 'smooth' }); }
      else if (k === 'g' && onSuggest) { e.preventDefault(); runSuggestRef.current('local-style'); }
      else if (k === '+' || k === '=') setZoom(z => Math.min(6, z * 1.2));
      else if (k === '-') setZoom(z => Math.max(0.2, z / 1.2));
      else if (k === '0') setZoom(1);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === ' ') setSpaceHeld(false); };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKeyUp); window.removeEventListener('blur', onBlur); };
  }, []);
  const handleNextRef = useRef(handleNext); handleNextRef.current = handleNext;
  const handlePrevRef = useRef(handlePrev); handlePrevRef.current = handlePrev;
  const runSuggestRef = useRef(runSuggest); runSuggestRef.current = runSuggest;

  const removeRect = (index: number) => {
    snapshot();
    setCurrentPageRects(rectsRef.current.filter((_, i) => i !== index));
    setSelectedIndex(null);
  };
  const removeRectRef = useRef(removeRect); removeRectRef.current = removeRect;

  return (
    <div className="relative h-screen w-screen bg-[#020617] overflow-hidden group/workspace">
      <style>{`
        .pf-scroll::-webkit-scrollbar { width: 14px; height: 14px; }
        .pf-scroll::-webkit-scrollbar-track { background: rgba(255,255,255,0.04); }
        .pf-scroll::-webkit-scrollbar-thumb { background: rgba(96,165,250,0.45); border-radius: 8px; border: 3px solid transparent; background-clip: padding-box; }
        .pf-scroll::-webkit-scrollbar-thumb:hover { background: rgba(96,165,250,0.75); background-clip: padding-box; border: 3px solid transparent; }
        .pf-scroll::-webkit-scrollbar-corner { background: transparent; }
      `}</style>
      {/* Main Workspace - scrollable */}
      <main 
        ref={containerRef}
        className="pf-scroll absolute inset-0 bg-black/40 select-none z-0 overflow-auto"
        onMouseDown={handleMouseDown}
        onContextMenu={(e) => e.preventDefault()}
        style={{ cursor: isPanning ? 'grabbing' : spaceHeld ? 'grab' : (resizingIndex !== null ? 'nwse-resize' : 'crosshair') }}
      >
        <div
          className="flex justify-center items-start"
          style={{ minWidth: '100%', width: dispW + PAD_SIDE * 2, padding: `${PAD_TOP}px ${PAD_SIDE}px ${PAD_BOTTOM}px` }}
        >
          <div
            className="relative shadow-[0_0_100px_rgba(0,0,0,0.5)] bg-white/5 shrink-0"
            style={{ width: dispW, height: natural ? dispH : undefined }}
          >
            {strip ? (
              <div ref={(el) => { imgRef.current = el; }} className="pointer-events-none w-full h-full flex flex-col">
                {strip.pages.map((p, i) => i < near[0] || i > near[1] ? <div key={i} className="shrink-0" style={{ height: `${(p.height / strip.height) * 100}%` }} /> : (
                  <img key={i} decoding="async" src={p.url} draggable={false} className="block w-full shrink-0" style={{ height: `${(p.height / strip.height) * 100}%` }} alt="" />
                ))}
              </div>
            ) : (
            <img 
              ref={(el) => { imgRef.current = el; }}
              src={images[currentPageIndex]} 
              onLoad={(e) => { const t = e.currentTarget; if (t.naturalWidth) setNatural({ w: t.naturalWidth, h: t.naturalHeight }); }}
              draggable={false}
              className="pointer-events-none block w-full h-auto"
              alt="Comic Page"
            />
            )}
            
            {marks?.map((m) => (
              <div key={m.label} className="absolute inset-x-0 border-t-4 border-amber-400 pointer-events-none z-20" style={{ top: `${m.y / 10}%` }}>
                <span className="absolute left-0 top-0 max-w-full truncate bg-amber-400 text-black text-[11px] font-extrabold px-2 py-0.5">{m.label}</span>
              </div>
            ))}

            {currentPageRects.map((rect, i) => {
              const sel = selectedIndex === i;
              return (
              <div 
                key={i}
                data-box={i}
                className={`absolute border-2 group z-10 ${sel ? 'border-amber-400 bg-amber-400/20' : 'border-blue-500 bg-blue-500/20'}`}
                style={{
                  left: `${rect.x / 10}%`,
                  top: `${rect.y / 10}%`,
                  width: `${rect.width / 10}%`,
                  height: `${rect.height / 10}%`
                }}
              >
                {/* panel number: inside the box, clear of the corner handle, always on top */}
                <div className={`absolute top-3 left-4 min-w-8 h-8 px-1.5 rounded-full flex items-center justify-center text-base font-extrabold text-white ring-2 ring-white shadow-[0_2px_10px_rgba(0,0,0,0.7)] pointer-events-none select-none z-30 ${sel ? 'bg-amber-500' : 'bg-blue-600'}`}>
                  {i + 1}
                </div>
                
                <div data-index={i} data-handle="nw" className="absolute -top-1.5 -left-1.5 w-4 h-4 bg-white border-2 border-blue-500 rounded-sm cursor-nw-resize z-20" />
                <div data-index={i} data-handle="ne" className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-white border-2 border-blue-500 rounded-sm cursor-ne-resize z-20" />
                <div data-index={i} data-handle="sw" className="absolute -bottom-1.5 -left-1.5 w-4 h-4 bg-white border-2 border-blue-500 rounded-sm cursor-sw-resize z-20" />
                <div data-index={i} data-handle="se" className="absolute -bottom-1.5 -right-1.5 w-4 h-4 bg-white border-2 border-blue-500 rounded-sm cursor-se-resize z-20" />
                
                <button 
                  type="button"
                  data-remove={i}
                  title="Hapus kotak ini (atau pilih kotak lalu tekan Delete)"
                  onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); if (e.button === 0) removeRect(i); }}
                  className="absolute top-1 right-1 w-7 h-7 bg-red-500 rounded-full flex items-center justify-center text-white opacity-80 group-hover:opacity-100 transition-opacity shadow-lg hover:bg-red-600 hover:scale-110 z-30 cursor-pointer"
                >
                  <X className="w-4 h-4 pointer-events-none" />
                </button>
              </div>
            );})}

            {currentRect && (
              <div 
                className="absolute border-2 border-white border-dashed bg-white/10 z-10 pointer-events-none"
                style={{
                  left: `${(currentRect.width < 0 ? currentRect.x + currentRect.width : currentRect.x) / 10}%`,
                  top: `${(currentRect.height < 0 ? currentRect.y + currentRect.height : currentRect.y) / 10}%`,
                  width: `${Math.abs(currentRect.width) / 10}%`,
                  height: `${Math.abs(currentRect.height) / 10}%`
                }}
              />
            )}
          </div>
        </div>
      </main>

      {/* Floating Header */}
      <div className="absolute top-4 left-0 right-0 flex justify-center pointer-events-none z-50 px-4">
        <header className="flex flex-wrap items-center justify-between px-4 py-3 rounded-2xl border border-white/10 bg-black/90 backdrop-blur-2xl gap-3 shadow-[0_0_50px_rgba(0,0,0,0.5)] pointer-events-auto max-w-full">
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center shadow-xl shadow-blue-500/40 shrink-0">
              <Scissors className="text-white w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-white truncate tracking-tight max-w-[30rem]" title={title || undefined}>{title || 'Judul / chapter belum dipilih'}</h3>
              <span className="text-[9px] font-mono font-bold text-blue-400/70 uppercase tracking-[0.15em]">{strip ? `${strip.pages.length} halaman tersambung` : `Page ${currentPageIndex + 1}/${images.length}`} · Manual Snap</span>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-white/[0.05] p-1 rounded-xl border border-white/5 backdrop-blur-md overflow-x-auto no-scrollbar">
            <div className="flex gap-0.5">
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={() => toggleFitMode('screen')} 
                className={`h-8 px-3 rounded-lg text-[9px] font-bold uppercase tracking-widest transition-all ${fitMode === 'screen' ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'text-white/40 hover:bg-white/5 hover:text-white'}`}
              >
                Screen
              </Button>
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={() => toggleFitMode('width')} 
                className={`h-8 px-3 rounded-lg text-[9px] font-bold uppercase tracking-widest transition-all ${fitMode === 'width' ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'text-white/40 hover:bg-white/5 hover:text-white'}`}
              >
                Width
              </Button>
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={() => toggleFitMode('height')} 
                className={`h-8 px-3 rounded-lg text-[9px] font-bold uppercase tracking-widest transition-all ${fitMode === 'height' ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'text-white/40 hover:bg-white/5 hover:text-white'}`}
              >
                Height
              </Button>
            </div>
            <Separator orientation="vertical" className="h-4 bg-white/10 mx-0.5" />
            <div className="flex gap-0.5">
              <Button variant="ghost" size="icon" onClick={() => handleZoom(0.2)} className="h-8 w-8 text-white/40 hover:text-white hover:bg-white/5 rounded-lg">
                <ZoomIn className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => handleZoom(-0.2)} className="h-8 w-8 text-white/40 hover:text-white hover:bg-white/5 rounded-lg">
                <ZoomOut className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" onClick={resetZoom} className="h-8 w-8 text-white/40 hover:text-white hover:bg-white/5 rounded-lg">
                <Maximize className="w-3.5 h-3.5" />
              </Button>
            </div>
            <div className="px-2 text-[9px] font-mono font-bold text-blue-400/80 min-w-[40px] text-center">
              {Math.round(zoom * 100)}%
            </div>
            {onSuggest && (
              <>
                <Separator orientation="vertical" className="h-4 bg-white/10 mx-0.5" />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!!suggesting}
                  onClick={() => runSuggest('local-style')}
                  title="Potong otomatis meniru gaya potong kamu (offline)"
                  className="h-8 px-3 rounded-lg text-[9px] font-bold uppercase tracking-widest text-emerald-300/80 hover:bg-emerald-500/10 hover:text-emerald-200"
                >
                  {suggesting === 'local-style' ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5 mr-1.5" />}
                  Gaya Saya
                </Button>
                {!localOnly && <Button
                  variant="ghost"
                  size="sm"
                  disabled={!!suggesting}
                  onClick={() => runSuggest('gemini-style')}
                  title="Gemini memotong dengan contoh potongan kamu sebelumnya"
                  className="h-8 px-3 rounded-lg text-[9px] font-bold uppercase tracking-widest text-violet-300/80 hover:bg-violet-500/10 hover:text-violet-200"
                >
                  {suggesting === 'gemini-style' ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 mr-1.5" />}
                  AI + Contoh Saya
                </Button>}
              </>
            )}
          </div>
        </header>
      </div>

      {/* Floating Footer */}
      <div className="absolute bottom-6 left-0 right-0 flex justify-center pointer-events-none z-50 px-4">
        <footer className="px-6 py-4 rounded-2xl border border-white/10 bg-black/90 backdrop-blur-2xl flex flex-wrap items-center justify-between gap-4 shadow-[0_0_50px_rgba(0,0,0,0.5)] pointer-events-auto w-full max-w-4xl">
          <Button 
            variant="ghost" 
            onClick={onCancel} 
            className="text-white/40 hover:text-white hover:bg-white/5 h-10 px-6 font-black uppercase tracking-[0.2em] text-[9px] rounded-xl transition-all"
          >
            Cancel
          </Button>
          
          <div className="flex items-center gap-4">
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-blue-600/5 rounded-xl border border-blue-500/10">
              <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse" />
              <span className="text-[9px] font-mono font-bold text-blue-400/80 uppercase tracking-[0.2em]">
                {currentPageRects.length} Panels
              </span>
            </div>

            <div className="flex bg-white/[0.05] rounded-xl border border-white/5 p-1 gap-1 backdrop-blur-md">
              {!strip && <Button 
                variant="ghost" 
                disabled={currentPageIndex === 0}
                onClick={handlePrev}
                className="text-white/60 hover:text-white hover:bg-white/5 h-10 px-6 font-black uppercase tracking-[0.15em] text-[9px] rounded-lg transition-all disabled:opacity-20"
              >
                Prev
              </Button>}
              <Button 
                onClick={handleNext}
                className="bg-blue-600 hover:bg-blue-700 text-white h-10 px-8 font-black uppercase tracking-[0.2em] text-[9px] rounded-lg shadow-xl shadow-blue-500/40 transition-all hover:scale-[1.02] active:scale-[0.98]"
              >
                {currentPageIndex === pageCount - 1 ? (finishLabel || 'Finish') : 'Next'}
              </Button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

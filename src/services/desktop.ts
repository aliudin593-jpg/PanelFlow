// Typed access to the Electron bridge (electron/preload.cjs).
// `desktop` is null when PanelFlow runs as a plain website.
import type { Project } from '../types';
import type { CutRecord, StyleProfile } from './cutLearning';

/** A batch that is not saved yet. Boxes are 0-1000 of their own chapter. */
export interface DraftBox { x: number; y: number; width: number; height: number }
export interface BatchDraft { v: 1; at: string; chapters: { dir: string; name: string; suggested: DraftBox[]; boxes: DraftBox[] }[] }
export interface DesktopPaths {
  dataDir: string;
  projectDir: string;
  panelsDir: string;
  textDir: string;
  audioDir: string;
  datasetDir: string;
  exportsDir: string;
}

export interface VideoJob {
  name: string;
  width: number;
  height: number;
  fps?: number;
  speed?: number;
  quality?: 'Low' | 'Medium' | 'High';
  transition?: number;
  music?: ArrayBuffer;
  musicVolume?: number;
  segments: { frame: ArrayBuffer; audio?: ArrayBuffer; audioDuration?: number | null; minDuration?: number }[];
}

export interface CutterTarget { panels: string; pages: string; existing: number }
export interface ExplorerFolder { name: string; path: string; isChapter: boolean; panels: number; pages: number; sub: number; cut?: number; done?: number; rel?: string; texts?: number; audio?: number; video?: string | null; scriptDone?: boolean }
export interface ExplorerListing { dir: string; root: string; atRoot: boolean; crumbs: { name: string; path: string }[]; folders: ExplorerFolder[]; here: { panels: number; pages: number; isChapter: boolean } }
export interface SuwayomiChapter { kategori: string; judul: string; chapter: string; pages: number; dir: string }
export interface SuwayomiRun { imported: SuwayomiChapter[]; waiting: number; errors: string[]; at: number }
export interface SuwayomiStatus { dir: string | null; from: 'pilihan' | 'server.conf' | 'tebakan' | null; picked: string | null; enabled: boolean; kategori: string; exists: boolean; pending: number; busy: boolean; last: SuwayomiRun | null }
export interface DesktopApi {
  isDesktop: true;
  platform: string;
  // cutting tool
  cutterInfo(): Promise<{ root: string; panelsRoot: string; lastSaveDir: string | null; last: { panelsDir: string; kategori?: string; judul?: string; chapter?: string } | null; tree: Record<string, Record<string, string[]>> }>;
  chooseRoot(): Promise<string | null>;
  chooseFolder(suggested?: string): Promise<string | null>;
  targetFor(q: { kategori: string; judul: string; chapter: string }): Promise<CutterTarget>;
  explorerList(dir?: string | null): Promise<ExplorerListing>;
  explorerMkdir(q: { dir: string; name: string }): Promise<string>;
  explorerRename(q: { dir: string; name: string }): Promise<string>;
  explorerTrash(dir: string): Promise<boolean>;
  explorerTrashMany(dirs: string[]): Promise<number>;
  explorerMove(q: { dirs: string[]; to: string }): Promise<{ moved: { from: string; to: string }[]; skipped: string[] }>;
  explorerSearch(q: string): Promise<ExplorerFolder[]>;
  explorerOpen(dir: string): Promise<string>;
  libraryThumb(dir: string): Promise<string | null>;
  libraryEnsureDefaults(): Promise<boolean>;
  voicesGet(q: { titleDir: string; start?: boolean }): Promise<{ voices: { id: string; name: string }[]; online: boolean; error: string | null; titleKey: string; current: string | null; fallback: string | null }>;
  voicesSet(q: { titleDir: string; voice: string | null }): Promise<boolean>;
  agentStatus(): Promise<{ claude: string | null; running: boolean }>;
  agentRun(q: { chapters: string[]; merge: boolean; outName?: string; scriptOnly?: boolean }): Promise<{ id: number; chapters: string[] }>;
  scriptGet(dir: string, opts?: { thumbs?: boolean }): Promise<{ dir: string; label: string; items: { name: string; thumb: string | null; text: string }[] }>;
  scriptSave(q: { dir: string; texts: Record<string, string> }): Promise<number>;
  renderRun(q: { chapters: string[]; merge: boolean; outName?: string }): Promise<{ id: number; chapters: string[] }>;
  videosList(): Promise<{ name: string; path: string; folder?: string; size: number; mtime: number }[]>;
  videoPlay(p: string): Promise<string>;
  videoReveal(p: string): Promise<boolean>;
  videoTrash(p: string): Promise<boolean>;
  agentStop(): Promise<boolean>;
  beep3(): Promise<boolean>;
  onAgentEvent(cb: (ev: { id: number; type: 'start' | 'text' | 'tool' | 'result' | 'error' | 'end'; text?: string; ok?: boolean; code?: number; chapters?: string[]; logFile?: string; kind?: 'script' | 'full' | 'render' }) => void): () => void;
  inspectFolder(dir: string): Promise<{ chapterDir: string; panels: string; pages: string; existing: number; pagesExisting: number; meta: { kategori: string; judul: string; chapter: string } }>;
  /** use loadPages / saveCuts of bigFiles.ts: these two must not carry a whole chapter in one message */
  loadPages(dir: string, from?: number, count?: number): Promise<string[]>;
  stageImage(url: string): Promise<string>;
  /** copy the panels that are about to be replaced to _Arsip */
  archivePanels(q: { from: string; to: string }): Promise<number>;
  suwayomiGet(): Promise<SuwayomiStatus>;
  suwayomiSet(patch: { enabled?: boolean; kategori?: string }): Promise<boolean>;
  suwayomiChooseDir(): Promise<string | null>;
  suwayomiAutoDir(): Promise<string | null>;
  suwayomiRun(): Promise<SuwayomiRun | null>;
  suwayomiSkipExisting(): Promise<number>;
  onSuwayomiImported(cb: (ev: { imported: SuwayomiChapter[]; done: boolean }) => void): () => void;
  saveCuts(job: { panelsDir: string; pagesDir: string | null; panels: string[]; pages: string[]; mode: 'replace' | 'append'; meta: Record<string, string> }): Promise<{ written: number; panelsDir: string }>;
  /** boxes of an unfinished batch, kept on disk; null = finished. `fresh` keeps a copy of the one before it */
  draftSave?(draft: BatchDraft | null, fresh?: boolean): Promise<boolean>;
  draftGet?(): Promise<BatchDraft | null>;
  openDir(dir: string): Promise<string>;
  getPaths(): Promise<DesktopPaths>;
  openFolder(which: keyof DesktopPaths): Promise<string>;
  chooseDataDir(): Promise<DesktopPaths | null>;
  getAiSettings(): Promise<Partial<import('./ai').AiSettings>>;
  setAiSettings(ai: import('./ai').AiSettings): Promise<boolean>;
  loadProject(): Promise<Project | null>;
  saveProject(project: Project): Promise<{ chapters: number; assets: number }>;
  openChapterFolder(chapterId: string, tree: 'Panels' | 'Text' | 'Audio' | 'Pages'): Promise<string | false>;
  voiceStudioDiscover(cfg: { baseUrl: string; exePath: string }): Promise<{ specUrl: string | null; speech: string[]; voices: string[]; models: string[] }>;
  voiceStudioVoices(cfg: { baseUrl: string; exePath: string }): Promise<{ id: string; name: string }[]>;
  voiceStudioSpeak(req: { baseUrl: string; exePath: string; model?: string; voice?: string; text: string; speed?: number }): Promise<ArrayBuffer>;
  getAudio(q: { chapterId: string; index: number; script: string; voice: string }): Promise<ArrayBuffer | null>;
  putAudio(q: { chapterId: string; index: number; script: string; voice: string; data: ArrayBuffer }): Promise<boolean>;
  pruneAudio(q: { chapterId: string; count: number }): Promise<void>;
  recordCuts(records: (CutRecord & { pageDataUrl?: string })[]): Promise<number>;
  listCuts(): Promise<CutRecord[]>;
  cutStats(): Promise<any>;
  cutPageImage(file: string): Promise<string | null>;
  getStyleProfile(): Promise<StyleProfile | null>;
  saveStyleProfile(profile: StyleProfile): Promise<void>;
  exportYolo(): Promise<{ out: string; count: number } | null>;
  scanCutFolder(which?: 'data' | 'choose'): Promise<FolderScan | null>;
  readImportImage(file: string): Promise<string | null>;
  recordImportedCuts(records: unknown[]): Promise<number>;
  renderVideo(job: VideoJob): Promise<{ outPath: string; duration: number } | null>;
  videoBegin(name: string): Promise<string | null>;
  videoPart(jobId: string, job: Omit<VideoJob, 'music' | 'musicVolume' | 'name'>): Promise<{ duration: number }>;
  videoFinish(jobId: string, music?: ArrayBuffer, musicVolume?: number): Promise<{ outPath: string; duration: number }>;
  videoCancel(jobId: string): Promise<void>;
  onVideoProgress(cb: (p: number) => void): () => void;
}

export const desktop: DesktopApi | null = (globalThis as any).panelflow?.isDesktop ? (globalThis as any).panelflow : null;
export const isDesktop = !!desktop;

export interface FolderChapter {
  dir: string;
  category?: string;
  titleName?: string;
  chapterName?: string;
  panels: string[];
  pages: string[];
}
export interface FolderScan { root: string; chapters: FolderChapter[]; orphans: { dir: string; panels: number }[] }

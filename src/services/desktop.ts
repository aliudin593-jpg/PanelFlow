// Typed access to the Electron bridge (electron/preload.cjs).
// `desktop` is null when PanelFlow runs as a plain website.
import type { Project } from '../types';
import type { CutRecord, StyleProfile } from './cutLearning';

export interface DesktopPaths {
  dataDir: string;
  projectDir: string;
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

export interface DesktopApi {
  isDesktop: true;
  platform: string;
  getPaths(): Promise<DesktopPaths>;
  openFolder(which: keyof DesktopPaths): Promise<string>;
  chooseDataDir(): Promise<DesktopPaths | null>;
  getAiSettings(): Promise<Partial<import('./ai').AiSettings>>;
  setAiSettings(ai: import('./ai').AiSettings): Promise<boolean>;
  loadProject(): Promise<Project | null>;
  saveProject(project: Project): Promise<{ assets: number }>;
  recordCuts(records: (CutRecord & { pageDataUrl?: string })[]): Promise<number>;
  listCuts(): Promise<CutRecord[]>;
  cutStats(): Promise<any>;
  cutPageImage(file: string): Promise<string | null>;
  getStyleProfile(): Promise<StyleProfile | null>;
  saveStyleProfile(profile: StyleProfile): Promise<void>;
  exportYolo(): Promise<{ out: string; count: number } | null>;
  renderVideo(job: VideoJob): Promise<{ outPath: string; duration: number } | null>;
  onVideoProgress(cb: (p: number) => void): () => void;
}

export const desktop: DesktopApi | null = (globalThis as any).panelflow?.isDesktop ? (globalThis as any).panelflow : null;
export const isDesktop = !!desktop;

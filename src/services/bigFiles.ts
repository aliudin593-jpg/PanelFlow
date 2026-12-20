// One message between the window and the main process must stay small. A chapter with a wide page
// gives 600 MB of panels; sending those in one message killed the window (blank screen, nothing
// saved). So images cross one at a time: each is put in a temp file first, the save only names them.
import { desktop } from './desktop';

type Job = Parameters<NonNullable<typeof desktop>['saveCuts']>[0];

/** Hand one image over; returns the short name saveCuts understands. */
export const stageImage = (url: string): Promise<string> => (url.startsWith('data:') ? desktop!.stageImage(url) : Promise.resolve(url));

export async function saveCuts(job: Job) {
  const panels: string[] = [], pages: string[] = [];
  for (const u of job.panels) panels.push(await stageImage(u));
  for (const u of job.pages) pages.push(await stageImage(u));
  return desktop!.saveCuts({ ...job, panels, pages });
}

/** All images of a folder, a few at a time. */
export async function loadPages(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    const part = await desktop!.loadPages(dir, out.length, 4);
    out.push(...part);
    if (part.length < 4) return out;
  }
}

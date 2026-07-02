import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CronJob } from '@nexus-ai/shared';

interface CronJobInternal {
  job: CronJob;
  timer?: ReturnType<typeof setTimeout>;
  onFire: () => void;
}

function parseField(field: string, min: number, max: number): number[] {
  const values: number[] = [];

  const parts = field.split(',');

  for (const part of parts) {
    if (part === '*') {
      for (let i = min; i <= max; i++) {
        values.push(i);
      }
    } else if (part.startsWith('*/')) {
      const step = parseInt(part.slice(2), 10);
      if (!isNaN(step) && step > 0) {
        for (let i = min; i <= max; i += step) {
          values.push(i);
        }
      }
    } else if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = Math.max(start, min); i <= Math.min(end, max); i++) {
          values.push(i);
        }
      }
    } else {
      const val = parseInt(part, 10);
      if (!isNaN(val) && val >= min && val <= max) {
        values.push(val);
      }
    }
  }

  return [...new Set(values)].sort((a, b) => a - b);
}

function parseCron(schedule: string): Int32Array {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error('Cron schedule must have exactly 5 fields: minute hour dom month dow');
  }

  return new Int32Array([
    ...parseField(fields[0], 0, 59),   // minute
    ...parseField(fields[1], 0, 23),   // hour
    ...parseField(fields[2], 1, 31),   // day of month
    ...parseField(fields[3], 1, 12),   // month
    ...parseField(fields[4], 0, 6),    // day of week
  ]);
}

export class CronScheduler {
  private jobs = new Map<string, CronJobInternal>();
  private running = false;

  addJob(
    name: string,
    schedule: string,
    prompt: string,
    recurring: boolean,
    durable: boolean,
    onFire: () => void,
  ): CronJob {
    const now = new Date().toISOString();

    parseCron(schedule); // validates the schedule

    const nextRun = this.computeNextRun(schedule);

    const job: CronJob = {
      id: randomUUID(),
      name,
      schedule,
      prompt,
      recurring,
      durable,
      lastRun: undefined,
      nextRun: nextRun ? nextRun.toISOString() : undefined,
      createdAt: now,
    };

    const internal: CronJobInternal = {
      job,
      onFire,
    };

    this.jobs.set(job.id, internal);

    if (this.running && nextRun) {
      this.scheduleTimer(job.id, nextRun);
    }

    void this.persistIfNeeded();

    return job;
  }

  removeJob(id: string): boolean {
    const internal = this.jobs.get(id);
    if (!internal) return false;

    if (internal.timer) {
      clearTimeout(internal.timer);
    }

    this.jobs.delete(id);
    void this.persistIfNeeded();
    return true;
  }

  listJobs(): CronJob[] {
    return Array.from(this.jobs.values()).map((i) => i.job);
  }

  getJob(id: string): CronJob | undefined {
    return this.jobs.get(id)?.job;
  }

  start(): void {
    this.running = true;

    for (const [id, internal] of this.jobs) {
      const nextRun = this.computeNextRun(internal.job.schedule);
      if (nextRun) {
        internal.job.nextRun = nextRun.toISOString();
        this.scheduleTimer(id, nextRun);
      }
    }
  }

  stop(): void {
    this.running = false;

    for (const internal of this.jobs.values()) {
      if (internal.timer) {
        clearTimeout(internal.timer);
        internal.timer = undefined;
      }
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private scheduleTimer(id: string, target: Date): void {
    const internal = this.jobs.get(id);
    if (!internal) return;

    if (internal.timer) {
      clearTimeout(internal.timer);
    }

    const delay = Math.max(0, target.getTime() - Date.now());

    internal.timer = setTimeout(() => {
      internal.job.lastRun = new Date().toISOString();

      if (internal.job.recurring) {
        const nextRun = this.computeNextRun(internal.job.schedule);
        if (nextRun) {
          internal.job.nextRun = nextRun.toISOString();
          this.scheduleTimer(id, nextRun);
        } else {
          internal.job.nextRun = undefined;
        }
      } else {
        internal.job.nextRun = undefined;
        this.jobs.delete(id);
      }

      void this.persistIfNeeded();
      internal.onFire();
    }, delay);
  }

  private computeNextRun(schedule: string): Date | null {
    const fields = schedule.trim().split(/\s+/);
    if (fields.length !== 5) return null;

    const minutes = parseField(fields[0], 0, 59);
    const hours = parseField(fields[1], 0, 23);
    const dom = parseField(fields[2], 1, 31);
    const months = parseField(fields[3], 1, 12);
    const dow = parseField(fields[4], 0, 6);

    if (minutes.length === 0 || hours.length === 0 || dom.length === 0 || months.length === 0 || dow.length === 0) {
      return null;
    }

    const now = new Date();
    // Start from the next minute forward
    const from = new Date(now.getTime() + 60_000);
    from.setSeconds(0, 0);

    // Look ahead up to 2 years (for yearly schedules)
    const maxIterations = 2 * 366;
    const cursor = new Date(from);

    for (let i = 0; i < maxIterations; i++) {
      const m = cursor.getMinutes();
      const h = cursor.getHours();
      const d = cursor.getDate();
      const mo = cursor.getMonth() + 1;
      const w = cursor.getDay();

      if (
        minutes.includes(m) &&
        hours.includes(h) &&
        dom.includes(d) &&
        months.includes(mo) &&
        dow.includes(w)
      ) {
        return new Date(cursor);
      }

      cursor.setMinutes(cursor.getMinutes() + 1);
    }

    return null;
  }

  private async persistIfNeeded(): Promise<void> {
    const durableJobs = Array.from(this.jobs.values())
      .filter((i) => i.job.durable)
      .map((i) => i.job);

    if (durableJobs.length === 0) return;

    const dir = resolve(process.cwd(), '.nexus', 'cron');
    await mkdir(dir, { recursive: true });
    await writeFile(
      resolve(dir, 'jobs.json'),
      JSON.stringify(durableJobs, null, 2),
      'utf-8',
    );
  }

  async loadDurableJobs(onFire: (job: CronJob) => void): Promise<void> {
    try {
      const dir = resolve(process.cwd(), '.nexus', 'cron');
      const filePath = resolve(dir, 'jobs.json');
      const data = await readFile(filePath, 'utf-8');
      const durableJobs: CronJob[] = JSON.parse(data);

      for (const jobData of durableJobs) {
        const internal: CronJobInternal = {
          job: { ...jobData },
          onFire: () => onFire(jobData),
        };

        this.jobs.set(jobData.id, internal);

        if (this.running && jobData.nextRun) {
          const nextRunDate = new Date(jobData.nextRun);
          if (nextRunDate.getTime() > Date.now()) {
            this.scheduleTimer(jobData.id, nextRunDate);
          }
        }
      }
    } catch {
      // No durable jobs file yet, that's fine
    }
  }
}

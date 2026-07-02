export interface CronJob {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  recurring: boolean;
  durable: boolean;
  lastRun?: string;
  nextRun?: string;
  createdAt: string;
}

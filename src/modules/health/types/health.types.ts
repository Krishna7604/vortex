export interface HealthReport {
  status: 'ok';
  db: 'up';
  version: string;
  uptimeSec: number;
}

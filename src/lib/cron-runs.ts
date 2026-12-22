export const CRON_RUNS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS cron_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  summary_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

export const CRON_RUNS_INDEX_SQL =
  `CREATE INDEX IF NOT EXISTS idx_cron_runs_job_started ON cron_runs(job_name, started_at)`;

export type CronRunStatus = "ok" | "error" | "skipped";

export interface CronRunRecord {
  job_name: string;
  status: CronRunStatus | string;
  summary_json?: string;
  error_message?: string;
}

export function sanitizeCronError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "unknown error");
  return message.replace(/\s+/g, " ").trim().slice(0, 500);
}

export function formatCronDigestLines(runs: CronRunRecord[]): string[] {
  if (runs.length === 0) {
    return ["   • No cron_runs rows were recorded for this nightly window."];
  }
  return runs.map((run) => {
    let summary = "";
    try {
      const parsed = JSON.parse(run.summary_json || "{}") as Record<string, unknown>;
      const parts = Object.entries(parsed)
        .slice(0, 6)
        .map(([key, value]) => `${key}=${String(value)}`);
      if (parts.length > 0) summary = ` (${parts.join(", ")})`;
    } catch {
      summary = "";
    }
    const error = run.status === "error" && run.error_message ? ` — ${run.error_message}` : "";
    return `   • ${run.job_name}: ${run.status}${summary}${error}`;
  });
}

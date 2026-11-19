import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reportValidator, type PreviewReport } from '@fsa/contracts';

export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS previews (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, report TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO previews (id, created_at, report) VALUES (?, ?, ?)');
  const latest = db.prepare('SELECT report FROM previews ORDER BY created_at DESC, id DESC LIMIT 100');
  // 0.3.0 之前的预览记录含代码质量字段，已不符合当前协议：列表跳过它们，而不是让整个列表失败。
  const decode = (value: unknown): PreviewReport[] => {
    if (typeof value !== 'string') return [];
    try {
      const parsed: unknown = JSON.parse(value);
      return reportValidator.Check(parsed) ? [parsed] : [];
    } catch { return []; }
  };
  return {
    add(report: PreviewReport) { insert.run(report.id, report.createdAt, JSON.stringify(report)); },
    list() { return latest.all().flatMap(row => decode(row.report)); },
    close() { db.close(); },
  };
}

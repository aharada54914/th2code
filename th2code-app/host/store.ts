import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "node:crypto";
import type { Session, Event } from "../contract.ts";

// Bound retained history independently of the complete reply sent to the renderer.
const MAX_CACHED_EVENTS = 16_384;
const MAX_CACHED_CHARS = 4 * 1024 * 1024;
function cacheSize(rows: Event[]) {
  let chars = 0;
  if (rows.length > MAX_CACHED_EVENTS) return;
  for (const row of rows) {
    if (
      typeof row.sessionId !== "string" ||
      typeof row.kind !== "string" ||
      typeof row.text !== "string" ||
      typeof row.agent !== "number" ||
      typeof row.seq !== "number"
    )
      return;
    chars += row.sessionId.length + row.kind.length + row.text.length;
    if (chars > MAX_CACHED_CHARS) return;
  }
  return chars;
}

// SQLite returns mutable, null-prototype rows. Keep both properties on cache hits.
function copyEvents(rows: Event[]): Event[] {
  return rows.map(({ sessionId, agent, seq, kind, text }) => ({
    __proto__: null,
    sessionId,
    agent,
    seq,
    kind,
    text,
  }));
}

export class Store {
  private readonly eventVersion;
  private readonly eventRows;
  private readonly eventTail;
  private eventCache?: {
    writes: number;
    version: number;
    appended: number;
    last: string;
    chars: number;
    // Undefined until a repeated read, null when history exceeds the cache budget.
    rows?: Event[] | null;
  };
  db: NodeSqlite.DatabaseSync;
  constructor(path: string) {
    const db = (this.db = new NodeSqlite.DatabaseSync(path));
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version) > 1)
      throw Error("新しい形式のDBです");
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
 BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS projects(path TEXT PRIMARY KEY);
 INSERT OR IGNORE INTO projects SELECT project FROM sessions WHERE project <> '' GROUP BY project ORDER BY MAX(rowid);
 CREATE TABLE IF NOT EXISTS events(eventId TEXT PRIMARY KEY, sessionId TEXT,agent INTEGER,seq INTEGER,kind TEXT,text TEXT, UNIQUE(sessionId,seq));
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,sessionId TEXT,agent INTEGER,attempt INTEGER,status TEXT,result TEXT);
 CREATE TABLE IF NOT EXISTS outbox(run TEXT PRIMARY KEY, sessionId TEXT, message TEXT, delivered INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,run TEXT,native TEXT,expires INTEGER,state TEXT);
 UPDATE sessions SET status='interrupted' WHERE status IN ('running','cancelling','waiting_children');
 UPDATE runs SET status='interrupted' WHERE status IN ('running','waiting_approval','cancelling');
 UPDATE approvals SET state='expired' WHERE state='pending';
 PRAGMA user_version=1; COMMIT;`);
    this.eventVersion = db.prepare(
      `SELECT total_changes() AS writes, data_version AS version,
        (SELECT CAST(COALESCE(MAX(rowid),0) AS TEXT) FROM events) AS last
        FROM pragma_data_version`,
    );
    const query = "SELECT sessionId,agent,seq,kind,text FROM events";
    this.eventRows = db.prepare(query + " ORDER BY rowid");
    this.eventTail = db.prepare(
      query +
        " WHERE rowid > ? AND (SELECT data_version FROM pragma_data_version) = ? ORDER BY rowid",
    );
  }
  projects() {
    return this.db
      .prepare("SELECT path FROM projects ORDER BY rowid DESC")
      .all()
      .map((row) => String(row.path));
  }
  selectProject(path: string, picked = false) {
    if (!path || (!picked && !this.db.prepare("SELECT 1 FROM projects WHERE path=?").get(path)))
      throw Error("未登録のプロジェクトです");
    this.db.prepare("INSERT OR REPLACE INTO projects(path) VALUES(?)").run(path);
  }
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const v = fn();
      this.db.exec("COMMIT");
      return v;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  open(s: Session) {
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?)")
      .run(s.id, s.project, s.task, JSON.stringify(s.members), s.status);
  }
  sessions(): Session[] {
    return this.db
      .prepare("SELECT * FROM sessions ORDER BY rowid DESC")
      .all()
      .map((r) => ({ ...r, members: JSON.parse(String(r.members)) }) as Session);
  }
  events(): Event[] {
    // Do not cache transaction reads: a rollback does not undo total_changes().
    if (this.db.isTransaction) return this.eventRows.all() as Event[];
    // Any other local write or another connection's commit requires a fresh read.
    const { writes, version, last } = this.eventVersion.get()!;
    const cache = this.eventCache;
    const reusable = cache && cache.version === version && cache.writes + cache.appended === writes;
    if (reusable && cache.rows === null) return this.eventRows.all() as Event[];
    if (reusable && cache.rows) {
      if (!cache.appended) return copyEvents(cache.rows);
      // Check the external revision again in the same query that reads the tail.
      const tail = this.eventTail.all(cache.last, cache.version) as Event[];
      if (tail.length === cache.appended) {
        cache.rows.push(...tail);
        cache.last = String(last);
        cache.writes = writes;
        cache.appended = 0;
        return copyEvents(cache.rows);
      }
    }

    const rows = this.eventRows.all() as Event[];
    this.eventCache = {
      writes: Number(writes),
      version: Number(version),
      last: String(last),
      appended: 0,
      chars: 0,
    };
    // Avoid rebuilding a cache after every edit during a burst of unrelated writes.
    if (reusable) {
      const chars = cacheSize(rows);
      this.eventCache.chars = chars ?? 0;
      this.eventCache.rows = chars === undefined ? null : copyEvents(rows);
    }
    return rows;
  }
  event(s: string, i: number, k: string, t: string) {
    const text = t.slice(0, 64000);
    const inserted = this.db
      .prepare(
        "INSERT INTO events SELECT ?,?,?,COALESCE(MAX(seq),0)+1,?,? FROM events WHERE sessionId=?",
      )
      .run(NodeCrypto.randomUUID(), s, i, k, text, s);
    // Count only successful autocommit inserts. Rolled-back rows must never reappear.
    const cache = this.eventCache;
    if (!cache || inserted.changes !== 1 || this.db.isTransaction) return;
    cache.appended++;
    if (cache.rows) {
      // Drop the cache before reading a large burst twice (tail and full history).
      cache.chars += s.length + k.length + text.length;
      if (cache.rows.length + cache.appended > MAX_CACHED_EVENTS || cache.chars > MAX_CACHED_CHARS)
        cache.rows = null;
    }
  }
  status(s: string, value: string) {
    this.db
      .prepare(
        "UPDATE sessions SET status=? WHERE id=? AND status IN ('running','waiting_children','cancelling')",
      )
      .run(value, s);
  }
  beginFollow(session: string, run: string, agent: number) {
    const result = this.db
      .prepare(
        "INSERT INTO runs SELECT ?,id,?,1,'running',NULL FROM sessions WHERE id=? AND status IN ('succeeded','failed','cancelled','interrupted')",
      )
      .run(run, agent, session);
    if (!result.changes) throw Error("追加質問の宛先が無効です");
  }
  begin(s: string, r: string, i: number, n: number) {
    this.tx(() => {
      if (n !== 1) {
        if (!i || n !== 2) throw Error("無効な試行");
        const prev = this.db
          .prepare(`UPDATE outbox SET delivered=2 WHERE sessionId=? AND delivered=0 AND run IN (
 SELECT runs.id FROM runs JOIN sessions ON sessions.id=runs.sessionId WHERE sessions.id=? AND sessions.status='waiting_children' AND runs.agent=? AND runs.status='failed' AND runs.attempt=1
 AND NOT EXISTS (SELECT 1 FROM runs newer WHERE newer.sessionId=? AND newer.agent=? AND newer.attempt>=2)
)`)
          .run(s, s, i, s, i);
        if (prev.changes !== 1) throw Error("再試行対象なし");
      }
      const result = this.db
        .prepare(
          "INSERT INTO runs SELECT ?,id,?,?,'running',NULL FROM sessions WHERE id=? AND status IN ('running','waiting_children')",
        )
        .run(r, i, n, s);
      if (!result.changes) throw Error("終了済み");
    });
  }
  finish(r: string, state: string, message: string) {
    this.tx(() => {
      const v = this.db
        .prepare(
          "UPDATE runs SET status=?,result=? WHERE id=? AND status IN ('running','waiting_approval','cancelling') RETURNING sessionId,agent",
        )
        .get(state, message, r);
      if (!v) return;
      this.event(String(v.sessionId), Number(v.agent), state, message);
      if (v.agent)
        this.db
          .prepare(
            "INSERT INTO outbox(run,sessionId,message) SELECT ?,id,? FROM sessions WHERE id=? AND status IN ('running','waiting_children')",
          )
          .run(r, JSON.stringify([v.agent, state, message]), v.sessionId);
    });
  }
  deliver(s: string) {
    return this.tx(() =>
      this.db
        .prepare(
          "UPDATE outbox SET delivered=1 WHERE sessionId=? AND delivered=0 AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND status IN ('running','waiting_children')) RETURNING message",
        )
        .all(s, s)
        .map((r) => String(r.message)),
    );
  }
}

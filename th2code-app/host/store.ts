import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { Session, Event } from "../contract.ts";
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    const db = (this.db = new DatabaseSync(path));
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
  events() {
    return this.db
      .prepare("SELECT sessionId,agent,seq,kind,text FROM events ORDER BY rowid")
      .all() as Event[];
  }
  event(s: string, i: number, k: string, t: string) {
    this.db
      .prepare(
        "INSERT INTO events SELECT ?,?,?,COALESCE(MAX(seq),0)+1,?,? FROM events WHERE sessionId=?",
      )
      .run(randomUUID(), s, i, k, t.slice(0, 64000), s);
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

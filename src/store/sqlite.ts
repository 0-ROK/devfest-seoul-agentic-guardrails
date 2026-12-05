import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { NEW_TITLE, newSessionId, parseSessionId, type ChatStore, type Message, type Session } from '../domain.js';

// MIGRATIONS[n]은 user_version n을 n + 1로 올립니다. phase 2는 이 배열 끝에 v2를 더합니다.
const SCHEMA_V1 = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'model')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_by_session ON messages(session_id, id);
  CREATE INDEX sessions_by_updated_at ON sessions(updated_at);
`;

const MIGRATIONS = [SCHEMA_V1];
export const SCHEMA_VERSION = MIGRATIONS.length;

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new Error('INVALID_ROW');
  return value;
}

function toSession(row: Row): Session {
  const id = parseSessionId(text(row, 'id'));
  if (!id) throw new Error('INVALID_ROW');
  return { id, title: text(row, 'title'), createdAt: text(row, 'created_at'), updatedAt: text(row, 'updated_at') };
}

function toMessage(row: Row): Message {
  const role = text(row, 'role');
  if (role !== 'user' && role !== 'model') throw new Error('INVALID_ROW');
  return { role, text: text(row, 'text'), createdAt: text(row, 'created_at') };
}

function migrate(db: DatabaseSync) {
  const current = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function createSqliteStore(path: string): ChatStore {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);

  const insertSession = db.prepare('INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)');
  const selectSession = db.prepare('SELECT id, title, created_at, updated_at FROM sessions WHERE id = ?');
  const selectMessages = db.prepare('SELECT role, text, created_at FROM messages WHERE session_id = ? ORDER BY id');
  const selectSummaries = db.prepare(`
    SELECT s.id, s.title, s.created_at, s.updated_at, COUNT(m.id) AS message_count
    FROM sessions s LEFT JOIN messages m ON m.session_id = s.id
    GROUP BY s.id
    ORDER BY s.updated_at DESC, s.created_at DESC
    LIMIT ?
  `);
  const insertMessage = db.prepare('INSERT INTO messages (session_id, role, text, created_at) VALUES (?, ?, ?, ?)');
  const touchSession = db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?');
  const updateTitle = db.prepare('UPDATE sessions SET title = ? WHERE id = ?');

  return {
    createSession() {
      const now = new Date().toISOString();
      const session: Session = { id: newSessionId(), title: NEW_TITLE, createdAt: now, updatedAt: now };
      insertSession.run(session.id, session.title, session.createdAt, session.updatedAt);
      return session;
    },
    listSessions(limit = 50) {
      return selectSummaries.all(limit).map((row) => ({ ...toSession(row), messageCount: Number(row.message_count) }));
    },
    getSession(id) {
      const row = selectSession.get(id);
      return row ? { ...toSession(row), messages: selectMessages.all(id).map(toMessage) } : null;
    },
    addMessage(id, message) {
      insertMessage.run(id, message.role, message.text, message.createdAt);
      touchSession.run(message.createdAt, id);
    },
    setTitle(id, title) {
      updateTitle.run(title, id);
    },
    close() {
      db.close();
    },
  };
}

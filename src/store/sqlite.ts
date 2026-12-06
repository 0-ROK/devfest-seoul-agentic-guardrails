import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { NEW_TITLE, STOPS, newSessionId, parseSessionId, type ChatStore, type Message, type Session, type Step, type Stop, type Turn } from '../domain.js';

// MIGRATIONS[n]은 user_version n을 n + 1로 올립니다.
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

// 실행 기록은 과정만 남깁니다. 질문과 답 본문, 도구 결과 본문은 넣지 않습니다.
const SCHEMA_V2 = `
  CREATE TABLE turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL,
    ms INTEGER NOT NULL,
    stop TEXT NOT NULL CHECK (stop IN ('answer', 'ask_user', 'limit', 'error'))
  );
  CREATE TABLE steps (
    turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    i INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('model', 'tool')),
    name TEXT,
    args TEXT,
    ms INTEGER NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    count INTEGER,
    tokens_in INTEGER,
    tokens_out INTEGER,
    error TEXT,
    PRIMARY KEY (turn_id, i)
  );
  CREATE INDEX turns_by_session ON turns(session_id, id);
`;

const MIGRATIONS = [SCHEMA_V1, SCHEMA_V2];
export const SCHEMA_VERSION = MIGRATIONS.length;

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new Error('INVALID_ROW');
  return value;
}

function int(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error('INVALID_ROW');
  return value;
}

function orNull<T>(row: Row, column: string, read: (row: Row, column: string) => T): T | null {
  return row[column] === null ? null : read(row, column);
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

function toStop(value: string): Stop {
  const stop = STOPS.find((known) => known === value);
  if (!stop) throw new Error('INVALID_ROW');
  return stop;
}

function toStep(row: Row): Step {
  const kind = text(row, 'kind');
  const common = { ms: int(row, 'ms'), ok: int(row, 'ok') === 1, error: orNull(row, 'error', text) };
  if (kind === 'model') {
    return { kind, name: orNull(row, 'name', text), tokensIn: orNull(row, 'tokens_in', int), tokensOut: orNull(row, 'tokens_out', int), ...common };
  }
  if (kind === 'tool') {
    return { kind, name: text(row, 'name'), args: JSON.parse(text(row, 'args')), count: orNull(row, 'count', int), ...common };
  }
  throw new Error('INVALID_ROW');
}

function toTurn(row: Row, steps: Step[]): Turn {
  return { id: int(row, 'id'), startedAt: text(row, 'started_at'), ms: int(row, 'ms'), stop: toStop(text(row, 'stop')), steps };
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
  // 턴은 끝날 때 저장되므로 id는 끝난 순서입니다. 화면은 시작한 순서로 턴을 보여 주고 답을 턴에 잇습니다.
  const selectTurns = db.prepare('SELECT id, started_at, ms, stop FROM turns WHERE session_id = ? ORDER BY started_at, id');
  const selectSteps = db.prepare(`
    SELECT st.turn_id, st.kind, st.name, st.args, st.ms, st.ok, st.count, st.tokens_in, st.tokens_out, st.error
    FROM steps st JOIN turns t ON t.id = st.turn_id
    WHERE t.session_id = ?
    ORDER BY st.turn_id, st.i
  `);
  const insertTurn = db.prepare('INSERT INTO turns (session_id, started_at, ms, stop) VALUES (?, ?, ?, ?)');
  const insertStep = db.prepare(`
    INSERT INTO steps (turn_id, i, kind, name, args, ms, ok, count, tokens_in, tokens_out, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function turnsOf(id: string): Turn[] {
    const steps = new Map<number, Step[]>();
    for (const row of selectSteps.all(id)) {
      const turnId = int(row, 'turn_id');
      const list = steps.get(turnId) ?? [];
      list.push(toStep(row));
      steps.set(turnId, list);
    }
    return selectTurns.all(id).map((row) => toTurn(row, steps.get(int(row, 'id')) ?? []));
  }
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
      return row ? { ...toSession(row), messages: selectMessages.all(id).map(toMessage), turns: turnsOf(id) } : null;
    },
    addMessage(id, message) {
      insertMessage.run(id, message.role, message.text, message.createdAt);
      touchSession.run(message.createdAt, id);
    },
    addTurn(id, turn) {
      db.exec('BEGIN');
      try {
        const turnId = insertTurn.run(id, turn.startedAt, turn.ms, turn.stop).lastInsertRowid;
        turn.steps.forEach((step, i) => insertStep.run(
          turnId, i, step.kind, step.name,
          step.kind === 'tool' ? JSON.stringify(step.args ?? null) : null,
          step.ms, step.ok ? 1 : 0,
          step.kind === 'tool' ? step.count : null,
          step.kind === 'model' ? step.tokensIn : null,
          step.kind === 'model' ? step.tokensOut : null,
          step.error,
        ));
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    setTitle(id, title) {
      updateTitle.run(title, id);
    },
    close() {
      db.close();
    },
  };
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);

test('스키마 v1은 sessions와 messages 두 테이블이고 user_version은 1이다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-v1-'));
  const path = join(dir, 'chat.sqlite');
  try {
    createSqliteStore(path).close();
    const db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    assert.deepEqual(tables.map((row) => row.name), ['messages', 'sessions']);
    assert.deepEqual(columns(db, 'sessions'), ['id', 'title', 'created_at', 'updated_at']);
    assert.deepEqual(columns(db, 'messages'), ['id', 'session_id', 'role', 'text', 'created_at']);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('서버를 다시 열어도 대화가 남아 있다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-v1-'));
  const path = join(dir, 'chat.sqlite');
  try {
    const first = createSqliteStore(path);
    const session = first.createSession();
    first.addMessage(session.id, { role: 'user', text: '안녕하세요', createdAt: '2026-12-06T06:00:00.000Z' });
    first.addMessage(session.id, { role: 'model', text: '반가워요', createdAt: '2026-12-06T06:00:01.000Z' });
    first.close();

    const second = createSqliteStore(path);
    const reopened = second.getSession(session.id);
    assert.deepEqual(reopened.messages.map(({ role, text }) => [role, text]), [['user', '안녕하세요'], ['model', '반가워요']]);
    assert.equal(reopened.updatedAt, '2026-12-06T06:00:01.000Z');
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('없는 세션이나 user, model이 아닌 role의 메시지는 넣을 수 없다', () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  assert.throws(() => store.addMessage('00000000-0000-4000-8000-000000000000', { role: 'user', text: 'x', createdAt: 'now' }));
  assert.throws(() => store.addMessage(session.id, { role: 'system', text: 'x', createdAt: 'now' }));
  assert.deepEqual(store.getSession(session.id).messages, []);
  store.close();
});

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { Message, SessionSummary, SessionWithMessages } from '../domain.js';
import { api, type Config } from './api.js';
import mugUrl from './assets/mug.svg';
import starUrl from './assets/star.svg';
import './style.css';

type Connection = { status: 'loading' } | { status: 'failed' } | ({ status: 'ready' } & Config);
type Chat =
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; session: SessionWithMessages; pending: string | null; error: string | null };

const HASH = /^#\/s\/([0-9a-f-]{36})$/;
const readHash = () => HASH.exec(location.hash)?.[1] ?? null;
const openSession = (id: string) => { location.hash = '#/s/' + id; };
const subscribeHash = (onChange: () => void) => {
  addEventListener('hashchange', onChange);
  return () => removeEventListener('hashchange', onChange);
};

function modelLabel(name: string) {
  const match = /^gemini-([\d.]+)-(.+)$/.exec(name);
  if (!match) return name;
  return match[1] + ' ' + match[2].split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('-');
}

// Gemini 답의 **굵게**와 * 목록만 그립니다. 문자열을 React 요소로 나누므로 HTML은 해석하지 않습니다.
function formatAnswer(text: string) {
  return text
    .replace(/^(\s*)[*-] /gm, '$1• ')
    .split(/\*\*(.+?)\*\*/g)
    .map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part));
}

const Icon = ({ d, size = 20 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const MENU = 'M4 7h16M4 12h16M4 17h16';
const EDIT = 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4';
const SEND = 'M12 19V5M6 11l6-6 6 6';
const COPY = 'M9 9h11v11H9zM5 15V4h11';
const CHECK = 'M5 12.5l4.5 4.5L19 7';

function App() {
  const hashId = useSyncExternalStore(subscribeHash, readHash);
  const [connection, setConnection] = useState<Connection>({ status: 'loading' });
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [chat, setChat] = useState<Chat>({ status: 'loading' });
  const [draft, setDraft] = useState('');
  const [navOpen, setNavOpen] = useState(() => matchMedia('(min-width: 900px)').matches);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const refreshSessions = () => api.sessions().then(setSessions, () => undefined);

  useEffect(() => {
    const controller = new AbortController();
    api.config(controller.signal).then(
      (config) => setConnection({ status: 'ready', ...config }),
      () => {
        if (!controller.signal.aborted) setConnection({ status: 'failed' });
      },
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      try {
        const list = await api.sessions(signal);
        setSessions(list);
        const session = hashId ? await api.session(hashId, signal) : null;
        if (session) {
          setChat({ status: 'ready', session, pending: null, error: null });
          return;
        }
        const target = list.find((summary) => summary.messageCount === 0) ?? list[0] ?? await api.create(signal);
        if (!signal.aborted) location.replace('#/s/' + target.id);
      } catch (err) {
        if (!signal.aborted) setChat({ status: 'failed', error: err instanceof Error ? err.message : '대화를 불러오지 못했어요.' });
      }
    })();
    return () => controller.abort();
  }, [hashId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [chat]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 200) + 'px';
  }, [draft]);

  const ready = chat.status === 'ready' ? chat : null;
  const canSend = connection.status === 'ready' && ready !== null && ready.pending === null && draft.trim() !== '';

  async function newChat() {
    const empty = sessions.find((summary) => summary.messageCount === 0);
    if (empty) {
      if (empty.id === hashId) inputRef.current?.focus();
      else openSession(empty.id);
      return;
    }
    try {
      openSession((await api.create()).id);
    } catch (err) {
      if (ready) setChat({ ...ready, error: err instanceof Error ? err.message : '새 대화를 만들지 못했어요.' });
    }
  }

  async function send() {
    if (!canSend || !ready) return;
    const id = ready.session.id;
    const message = draft.trim();
    setDraft('');
    setChat({ ...ready, pending: message, error: null });
    const settle = (next: Partial<Extract<Chat, { status: 'ready' }>>) => setChat((current) =>
      current.status === 'ready' && current.session.id === id ? { ...current, pending: null, ...next } : current);
    try {
      settle({ session: await api.send(id, message) });
    } catch (err) {
      const reloaded = await api.session(id).catch(() => null);
      if (!reloaded) setDraft((current) => current || message);
      settle({ ...(reloaded ? { session: reloaded } : {}), error: err instanceof Error ? err.message : '답을 받지 못했어요.' });
    }
    void refreshSessions();
    inputRef.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  const messages: Message[] = ready ? ready.session.messages : [];
  const title = ready ? ready.session.title : 'DevFest 안내';

  return (
    <div className="app" data-nav={navOpen ? 'open' : 'closed'}>
      <nav className="nav" aria-label="대화 목록">
        <div className="nav-top">
          <a className="brand" href="#" onClick={(event) => { event.preventDefault(); void newChat(); }}>
            <img src={starUrl} alt="" width="26" height="26" />
            <span>DevFest 안내</span>
          </a>
          <button type="button" className="icon-button" aria-label={navOpen ? '사이드바 닫기' : '사이드바 열기'} aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>
            <Icon d={MENU} />
          </button>
        </div>
        <button type="button" className="nav-item new-chat" aria-label="새 채팅" onClick={() => void newChat()}>
          <Icon d={EDIT} />
          <span>새 채팅</span>
        </button>
        <p className="nav-heading">최근</p>
        <ul className="nav-list">
          {sessions.filter((summary) => summary.messageCount > 0 || summary.id === hashId).map((summary) => (
            <li key={summary.id}>
              <button type="button" className="nav-item" aria-current={summary.id === hashId ? 'page' : undefined} onClick={() => openSession(summary.id)}>
                <span>{summary.title}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="event-card">
          <img src={mugUrl} alt="" width="36" height="32" />
          <p><strong>DevFest Seoul 2026</strong><br />12월 6일 (일) · 역삼</p>
        </div>
      </nav>

      <main className="main">
        <header className="topbar">
          <h1>{title}</h1>
        </header>

        <section className="conversation" aria-label="대화" aria-live="polite" aria-busy={ready?.pending != null}>
          <div className="thread">
            <div className="greeting">
              <p className="greeting-title">안녕하세요. DevFest Seoul<br />안내 챗봇입니다.</p>
              <p className="greeting-sub">질문 하나에 모델을 한 번 불러 답합니다.</p>
            </div>
            {chat.status === 'loading' && <p className="status-line">대화를 불러오는 중이에요.</p>}
            {connection.status === 'failed' && <p className="notice" role="alert">서버에 연결하지 못했어요. 터미널에서 npm start가 실행 중인지 확인해 주세요.</p>}
            {chat.status === 'failed' && <p className="notice" role="alert">{chat.error}</p>}
            {messages.map((message, index) => message.role === 'user'
              ? <UserMessage key={index} text={message.text} />
              : <ModelMessage key={index} text={message.text} />)}
            {ready?.pending && <UserMessage text={ready.pending} />}
            {ready?.pending && (
              <div className="model-row thinking">
                <img className="avatar" src={starUrl} alt="" width="30" height="30" />
                <p>답을 만드는 중이에요</p>
              </div>
            )}
            {ready?.error && <p className="notice" role="alert">{ready.error}</p>}
            <div ref={endRef} />
          </div>
        </section>

        <form className="composer" onSubmit={submit}>
          <div className="composer-box">
            <label htmlFor="question" className="sr-only">질문</label>
            <textarea
              id="question"
              ref={inputRef}
              rows={1}
              value={draft}
              placeholder="DevFest 안내 챗봇에게 물어보기"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              autoFocus
            />
            {connection.status === 'ready' && <span className="model-name">{modelLabel(connection.model)}</span>}
            <button type="submit" className="send" aria-label="보내기" disabled={!canSend}>
              <Icon d={SEND} />
            </button>
          </div>
          <p className="disclaimer">질문과 앞의 대화가 Gemini API로 전송됩니다. 챗봇은 실수할 수 있습니다.</p>
        </form>
      </main>
    </div>
  );
}

function UserMessage({ text }: { text: string }) {
  return <div className="user-row"><p className="user-bubble"><span className="sr-only">나: </span>{text}</p></div>;
}

function ModelMessage({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="model-row">
      <img className="avatar" src={starUrl} alt="" width="30" height="30" />
      <div className="model-body">
        <p className="model-text"><span className="sr-only">챗봇: </span>{formatAnswer(text)}</p>
        <div className="actions">
          <button type="button" className="icon-button small" aria-label={copied ? '복사했어요' : '답 복사'} onClick={() => void copy()}>
            <Icon d={copied ? CHECK : COPY} size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { Message, SessionSummary, SessionWithMessages, Step, Turn } from '../domain.js';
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

type ToolStep = Extract<Step, { kind: 'tool' }>;

const MAX_MODEL_CALLS = 5;
const SNAPSHOT_NOTE = '식당 정보는 미리 모은 스냅샷입니다. 방문 전 영업시간을 확인해 주세요.';

// 모델 답은 그 답보다 먼저 시작한 마지막 턴에 속합니다. ISO 시각 문자열은 글자 순서가 곧 시간 순서입니다.
function turnOf(turns: Turn[], message: Message): Turn | undefined {
  return turns.filter((turn) => turn.startedAt <= message.createdAt).at(-1);
}

const TOOL_SUMMARIES: Record<string, (count: number) => string> = {
  search_tools: (count) => `도구 ${count}개 찾음`,
  get_schedule: () => '일정 확인',
  search_places: (count) => `${count}곳 찾음`,
  find_session: (count) => `세션 ${count}개`,
  get_place: (count) => `${count}곳`,
  list_categories: (count) => `종류 ${count}개`,
  ask_user: (count) => `선택지 ${count}개`,
};

function toolSummary(step: ToolStep) {
  if (!step.ok || step.count === null) return '실패';
  return (TOOL_SUMMARIES[step.name] ?? ((count: number) => `${count}건`))(step.count);
}

function askedOptions(turn: Turn | undefined): string[] {
  const step = turn?.stop === 'ask_user' ? turn.steps.at(-1) : undefined;
  const args = step?.kind === 'tool' ? step.args : null;
  const options = typeof args === 'object' && args !== null && 'options' in args ? args.options : null;
  return Array.isArray(options) ? options.filter((option): option is string => typeof option === 'string') : [];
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
const LOG = 'M4 6h10M4 12h16M4 18h7';
const CLOSE = 'M6 6l12 12M18 6L6 18';
const TOOL = 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z';
const CHEVRON = 'M7 10l5 5 5-5';
const LOCK = 'M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3';

function App() {
  const hashId = useSyncExternalStore(subscribeHash, readHash);
  const [connection, setConnection] = useState<Connection>({ status: 'loading' });
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [chat, setChat] = useState<Chat>({ status: 'loading' });
  const [draft, setDraft] = useState('');
  const [navOpen, setNavOpen] = useState(() => matchMedia('(min-width: 900px)').matches);
  const [logOpen, setLogOpen] = useState(() => matchMedia('(min-width: 1200px)').matches);
  const [logTurnId, setLogTurnId] = useState<number | null>(null);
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
    setLogTurnId(null);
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
  const idle = connection.status === 'ready' && ready !== null && ready.pending === null;
  const canSend = idle && draft.trim() !== '';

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

  async function send(message: string) {
    if (!idle || !ready) return;
    const id = ready.session.id;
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
    setLogTurnId(null);
    void refreshSessions();
    inputRef.current?.focus();
  }

  function sendDraft() {
    if (!canSend) return;
    setDraft('');
    void send(draft.trim());
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    sendDraft();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      sendDraft();
    }
  }

  function openLog(turnId: number) {
    setLogTurnId(turnId);
    setLogOpen(true);
  }

  const messages: Message[] = ready ? ready.session.messages : [];
  const turns: Turn[] = ready ? ready.session.turns : [];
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
          <button type="button" className="log-toggle" aria-pressed={logOpen} onClick={() => setLogOpen(!logOpen)}>
            <Icon d={LOG} size={18} />
            실행 기록
          </button>
        </header>

        <section className="conversation" aria-label="대화" aria-live="polite" aria-busy={ready?.pending != null}>
          <div className="thread">
            <div className="greeting">
              <p className="greeting-title">안녕하세요. DevFest Seoul<br />안내 챗봇입니다.</p>
              <p className="greeting-sub">도구로 일정과 식당을 찾아 답합니다.</p>
            </div>
            {chat.status === 'loading' && <p className="status-line">대화를 불러오는 중이에요.</p>}
            {connection.status === 'failed' && <p className="notice" role="alert">서버에 연결하지 못했어요. 터미널에서 npm start가 실행 중인지 확인해 주세요.</p>}
            {chat.status === 'failed' && <p className="notice" role="alert">{chat.error}</p>}
            {messages.map((message, index) => {
              if (message.role === 'user') return <UserMessage key={index} text={message.text} />;
              const isLast = index === messages.length - 1;
              return (
                <ModelMessage
                  key={index}
                  text={message.text}
                  turn={turnOf(turns, message)}
                  chosen={isLast ? ready?.pending ?? null : messages[index + 1].text}
                  canChoose={isLast && idle}
                  onChoose={(option) => void send(option)}
                  onOpenTurn={openLog}
                />
              );
            })}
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
          <p className="disclaimer">질문과 앞의 대화가 Gemini API로 전송됩니다. 한 턴에 모델을 최대 5번 부르고, 과정은 실행 기록에 남습니다.</p>
        </form>
      </main>

      {logOpen && <RunLog turns={turns} selectedId={logTurnId} onSelect={setLogTurnId} onClose={() => setLogOpen(false)} />}
    </div>
  );
}

function UserMessage({ text }: { text: string }) {
  return <div className="user-row"><p className="user-bubble"><span className="sr-only">나: </span>{text}</p></div>;
}

type ModelMessageProps = {
  text: string;
  turn: Turn | undefined;
  chosen: string | null;
  canChoose: boolean;
  onChoose: (option: string) => void;
  onOpenTurn: (turnId: number) => void;
};

function ModelMessage({ text, turn, chosen, canChoose, onChoose, onOpenTurn }: ModelMessageProps) {
  const [copied, setCopied] = useState(false);
  const toolSteps = turn ? turn.steps.filter((step): step is ToolStep => step.kind === 'tool') : [];
  const options = askedOptions(turn);
  const foundPlaces = toolSteps.some((step) => step.name === 'search_places' && step.ok && (step.count ?? 0) > 0);
  async function copy() {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="model-row">
      <img className="avatar" src={starUrl} alt="" width="30" height="30" />
      <div className="model-body">
        {turn && toolSteps.length > 0 && (
          <div className="chips">
            {toolSteps.map((step, index) => (
              <button key={index} type="button" className="chip" data-ok={step.ok} onClick={() => onOpenTurn(turn.id)}>
                <Icon d={TOOL} size={16} />
                <span className="chip-name">{step.name}</span>{' '}
                <span className="chip-summary">{toolSummary(step)}</span>
                <Icon d={CHEVRON} size={16} />
              </button>
            ))}
          </div>
        )}
        <p className="model-text"><span className="sr-only">챗봇: </span>{formatAnswer(text)}</p>
        {options.length > 0 && (
          <div role="group" aria-label="선택지" className="options">
            {options.map((option, i) => (
              <button key={i} type="button" className="option" aria-pressed={option === chosen} disabled={!canChoose} onClick={() => onChoose(option)}>
                {option}
              </button>
            ))}
          </div>
        )}
        {foundPlaces && <p className="caption">{SNAPSHOT_NOTE}</p>}
        <div className="actions">
          <button type="button" className="icon-button small" aria-label={copied ? '복사했어요' : '답 복사'} onClick={() => void copy()}>
            <Icon d={copied ? CHECK : COPY} size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

type RunLogProps = { turns: Turn[]; selectedId: number | null; onSelect: (turnId: number) => void; onClose: () => void };

function RunLog({ turns, selectedId, onSelect, onClose }: RunLogProps) {
  const turn = turns.find((candidate) => candidate.id === selectedId) ?? turns.at(-1);

  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const move = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (move === 0 || !turn) return;
    event.preventDefault();
    const next = turns[(turns.indexOf(turn) + move + turns.length) % turns.length];
    onSelect(next.id);
    document.getElementById('turn-tab-' + next.id)?.focus();
  }

  return (
    <aside className="log" aria-label="실행 기록">
      <div className="log-card">
        <div className="log-head">
          <h2>실행 기록</h2>
          <button type="button" className="icon-button" aria-label="실행 기록 닫기" onClick={onClose}>
            <Icon d={CLOSE} />
          </button>
        </div>
        {turn ? (
          <>
            <div role="tablist" aria-label="턴 선택" className="turn-tabs" onKeyDown={onTabKey}>
              {turns.map((candidate, index) => (
                <button
                  key={candidate.id}
                  id={'turn-tab-' + candidate.id}
                  type="button"
                  role="tab"
                  aria-selected={candidate.id === turn.id}
                  aria-controls="turn-panel"
                  tabIndex={candidate.id === turn.id ? 0 : -1}
                  onClick={() => onSelect(candidate.id)}
                >
                  턴 {index + 1}
                </button>
              ))}
            </div>
            <div role="tabpanel" id="turn-panel" aria-labelledby={'turn-tab-' + turn.id} className="turn-panel">
              <TurnDetail turn={turn} />
            </div>
          </>
        ) : (
          <p className="log-empty">아직 기록이 없습니다. 질문을 보내면 턴마다 모델 호출과 도구 실행이 여기에 남습니다.</p>
        )}
        <p className="privacy">
          <Icon d={LOCK} size={16} />
          <span>호출 종류와 순서, 도구 이름과 인자, 시간, 토큰, 건수만 남깁니다. ask_user는 질문을 빼고 선택지만 남깁니다. 질문과 답변 본문, 도구 결과 본문, 키는 저장하지 않습니다.</span>
        </p>
      </div>
    </aside>
  );
}

const percent = (value: number) => Math.max(0, Math.min(100, value * 100)).toFixed(2) + '%';
const tokenCount = (value: number | null) => (value === null ? '?' : value.toLocaleString('ko-KR'));

function stepLabel(step: Step) {
  if (step.kind === 'tool') return `${step.name} · ${toolSummary(step)}`;
  if (!step.ok) return '호출 실패';
  return step.name ? `${step.name} 요청` : '답변';
}

function stepDetail(step: Step) {
  if (!step.ok) return step.error ?? '실패';
  if (step.kind === 'tool') return JSON.stringify(step.args);
  return `토큰 ${tokenCount(step.tokensIn)} 입력 · ${tokenCount(step.tokensOut)} 출력`;
}

function TurnDetail({ turn }: { turn: Turn }) {
  const modelCalls = turn.steps.filter((step) => step.kind === 'model').length;
  const scale = Math.max(turn.ms, 1);
  const starts = turn.steps.map((_, i) => turn.steps.slice(0, i).reduce((sum, step) => sum + step.ms, 0));
  return (
    <>
      <div className="tiles">
        <div><p className="tile-value">{(turn.ms / 1000).toFixed(2)} s</p><p className="tile-label">턴 전체</p></div>
        <div><p className="tile-value">{modelCalls}<small> / {MAX_MODEL_CALLS}</small></p><p className="tile-label">모델 호출</p></div>
        <div><p className="tile-value">{turn.steps.length - modelCalls}</p><p className="tile-label">도구 호출</p></div>
        <div><p className="tile-value"><span className="stop" data-stop={turn.stop}>{turn.stop}</span></p><p className="tile-label">멈춘 이유</p></div>
      </div>
      <ol className="steps">
        {turn.steps.map((step, i) => (
          <li key={i} className="step" data-kind={step.kind} data-ok={step.ok}>
            <div className="step-head">
              <span className="step-badge">{i + 1} · {step.kind === 'model' ? '모델' : '도구'}</span>
              <span className="step-label">{stepLabel(step)}</span>
              <span className="step-ms">{step.ms.toLocaleString('ko-KR')} ms</span>
            </div>
            <div className="bar" aria-hidden="true">
              <span style={{ left: percent(starts[i] / scale), width: percent(Math.min(step.ms, scale - starts[i]) / scale) }} />
            </div>
            <p className="step-detail">{stepDetail(step)}</p>
          </li>
        ))}
      </ol>
      <p className="legend">
        <span className="model">모델 호출</span>
        <span className="tool">도구 실행</span>
        <span className="fail">실패</span>
      </p>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

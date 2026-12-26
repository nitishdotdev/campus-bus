import { Icon } from '../../components/student/Icons';
import { useIsDemo } from '../../lib/rolePath';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { api } from '../../lib/api';
import { useChatUpdates } from '../../lib/live';
import { useApiData } from '../../lib/useApiData';

interface TripRoom {
  tripId: number;
  busCode: string;
  routeName: string;
  driverName: string;
  status: 'active' | 'ended';
  live: boolean;
  unread: number;
}
interface Message {
  id: number;
  body: string;
  senderName: string;
  role: string;
  createdAt: string;
  own: boolean;
}
interface History {
  messages: Message[];
  nextBefore: number | null;
}

export function BusChat() {
  const demo = useIsDemo();
  const [params, setParams] = useSearchParams();
  const listed = useApiData<{ rooms: TripRoom[] }>('/api/chat');
  const tripId = Number(params.get('trip')) || null;
  const rooms = listed.data?.rooms ?? [];
  const selected = rooms.find((room) => room.tripId === tripId);
  const { reload: reloadRooms } = listed;
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reloadRooms();
    }, 10_000);
    return () => clearInterval(timer);
  }, [reloadRooms]);

  return (
    <section className="nb-page">
      <h1 className="nb-page-title">Bus Chat</h1>
      {!demo && <p>Get trip updates and important messages from your bus.</p>}
      {selected && <button type="button" className="nb-link-btn nb-chat-back" onClick={() => setParams({})}>
        ← All trip chats
      </button>}
      {listed.loading && !listed.data && <p role="status">Loading trips…</p>}
      {listed.error && <p role="alert">{listed.error} <button className="nb-btn" type="button" onClick={listed.reload}>Retry</button></p>}
      {listed.data && !rooms.length && <p className="nb-empty">No live chats are available.</p>}
      {tripId && selected && <JoinRoom key={tripId} room={selected} roomsChanged={listed.reload} />}
      {!selected && <ul className="nb-card-grid nb-room-list" aria-label="Trip chats">
        {rooms.map((room) => (
          <li className="nb-card" key={room.tripId}>
            <h2 className="nb-card-title">{room.busCode}</h2>
            <p>{room.routeName} · {room.driverName}</p>
            <p>{room.status === 'ended' ? 'Ended' : room.live ? 'Live' : 'Location unavailable'}{room.unread ? ` · ${room.unread} unread` : ''}</p>
            <button className="nb-btn" type="button" onClick={() => setParams({ trip: String(room.tripId) })}>
              Open chat for {room.busCode}
            </button>
          </li>
        ))}
      </ul>}
      {tripId && listed.data && !selected && <p role="status">This trip is unavailable for chat.</p>}
    </section>
  );
}

function JoinRoom({ room, roomsChanged }: { room: TripRoom; roomsChanged: () => void }) {
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    api('PUT', `/api/chat/${room.tripId}/membership`)
      .then(() => { if (active) setJoined(true); })
      .catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [room.tripId, retry]);
  if (error) return <div><p role="alert">{error}</p><button type="button" onClick={() => { setError(''); setRetry(retry + 1); }}>Retry</button></div>;
  return joined ? <TripChat room={room} roomsChanged={roomsChanged} /> : <p role="status">Opening chat…</p>;
}

function TripChat({ room, roomsChanged }: { room: TripRoom; roomsChanged: () => void }) {
  const path = `/api/chat/${room.tripId}/messages`;
  const history = useApiData<History>(path);
  const connected = useChatUpdates(room.tripId, history.reload);
  const [older, setOlder] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<number | null>();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [readError, setReadError] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [report, setReport] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const newest = history.data?.messages[0]?.id;
  const list = useRef<HTMLOListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const atLatest = useRef(true);
  useEffect(() => { heading.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (list.current && atLatest.current) list.current.scrollTop = list.current.scrollHeight;
  }, [newest]);
  const nextBefore = cursor === undefined ? history.data?.nextBefore : cursor;
  const messages = new Map([...older, ...(history.data?.messages ?? [])].map((m) => [m.id, m]));
  const handleRead = useCallback((through: number) =>
    api('PUT', `/api/chat/${room.tripId}/read`, { through })
      .then(() => { setReadError(false); roomsChanged(); })
      .catch(() => { setReadError(true); }),
  [room.tripId, roomsChanged]);
  useEffect(() => {
    if (newest && !document.hidden) void handleRead(newest);
    const onVisible = () => { if (newest && !document.hidden) void handleRead(newest); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [newest, handleRead]);

  return (
    <section className="nb-card nb-chat" aria-labelledby="trip-chat-title">
      <header className="nb-conversation-head">
        <Icon name="bus" />
        <h2 id="trip-chat-title" ref={heading} tabIndex={-1}>{room.busCode} trip chat</h2>
        <p className="nb-muted">{room.routeName} · {room.driverName}</p>
        <p role="status">{connected ? 'Live message updates' : 'Reconnecting. Messages refresh periodically.'}</p>
      </header>
      {readError && <p className="nb-muted" role="status">Could not update read status.</p>}
      {history.error && <p role="alert">{history.error} <button className="nb-btn" type="button" onClick={history.reload}>Retry</button></p>}
      {!history.data && !history.error && <p role="status">Loading messages…</p>}
      {history.data && !messages.size && <p>No messages yet.</p>}
      {nextBefore && <button className="nb-btn" type="button" disabled={loadingOlder} onClick={async () => {
        setLoadingOlder(true);
        try {
          const page = await api<History>('GET', `${path}?before=${nextBefore}`);
          setOlder([...older, ...page.messages]);
          setCursor(page.nextBefore);
        } catch (error) {
          setNotice({ text: error instanceof Error ? error.message : 'Could not load older messages.', error: true });
        } finally {
          setLoadingOlder(false);
        }
      }}>{loadingOlder ? 'Loading older messages…' : 'Load older messages'}</button>}
      <ol className="nb-chat-messages" aria-label="Messages" ref={list} tabIndex={messages.size ? 0 : undefined}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          atLatest.current = scrollHeight - scrollTop - clientHeight < 40;
        }}>
        {[...messages.values()].sort((a, b) => a.id - b.id).map((m) => (
          <li key={m.id} className={m.own ? 'nb-chat-own' : undefined}>
            <strong>{m.own ? 'You' : m.senderName}</strong>
            <time dateTime={m.createdAt}>{formatKolkataTime(m.createdAt)}</time>
            <p>{m.body}</p>
            {!m.own && <button className="nb-link-btn" type="button" disabled={reporting} onClick={() => { setReport(m.id); setReason(''); }}>Report message</button>}
          </li>
        ))}
      </ol>
      {report !== null && <form className="nb-toolbar" onSubmit={async (event) => {
        event.preventDefault();
        if (reporting || !reason.trim()) return;
        setReporting(true);
        try {
          await api('POST', `/api/chat/${room.tripId}/reports`, { messageId: report, reason });
          setReport(null);
          setNotice({ text: 'Report sent to your college administrator.' });
        } catch (error) {
          setNotice({ text: error instanceof Error ? error.message : 'Could not send report.', error: true });
        } finally {
          setReporting(false);
        }
      }}>
        <label className="nb-field"><span>Reason for reporting</span><input required maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <button className="nb-btn" type="submit" disabled={reporting || !reason.trim()}>Send report</button>
        <button className="nb-btn" type="button" disabled={reporting} onClick={() => setReport(null)}>Cancel report</button>
      </form>}
      {room.status === 'ended' && <p className="nb-muted">This trip ended. The chat history is read-only.</p>}
      {room.status === 'active' && <form className="nb-toolbar nb-chat-composer" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !text.trim()) return;
        setBusy(true);
        setNotice(null);
        try {
          await api('POST', path, { message: text });
          setText((draft) => draft === text ? '' : draft);
          atLatest.current = true;
          history.reload();
        } catch (error) {
          setNotice({ text: error instanceof Error ? error.message : 'Could not send. Try again.', error: true });
        } finally {
          setBusy(false);
        }
      }}>
        <label className="nb-field"><span>Message</span><textarea required rows={2} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} /></label>
        <button className="nb-btn nb-btn-yellow" type="submit" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send message'}</button>
      </form>}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
  );
}

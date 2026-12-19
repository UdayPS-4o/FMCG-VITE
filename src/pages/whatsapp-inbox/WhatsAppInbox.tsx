import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import './WhatsAppInbox.css';
import { DocPreview } from './DocPreview';

// ─── Types ────────────────────────────────────────────────────────────────────
interface Conversation {
  phone: string;
  displayPhone: string;
  name: string;
  lastMessage: string;
  lastMessageAt: number;
  lastMessageDirection: 'inbound' | 'outbound';
  /** timestamp of the customer's last message; 0 if they never wrote */
  lastInboundAt?: number;
  lastMessageStatus?: string;
  unreadCount: number;
  messageCount: number;
  inboundCount?: number;
  outboundCount?: number;
  /** true when we have messaged them but they have never written to us */
  neverReplied?: boolean;
}

interface InboxStats {
  totalContacts: number;
  totalUnread: number;
  /** parties reached only through the paid API — invoices, receipts, reminders */
  outgoingOnlyContacts: number;
}

interface Message {
  id: string;
  direction: 'inbound' | 'outbound';
  type: string;
  body: string;
  imageUrl?: string;
  audioUrl?: string;
  interactiveTitle?: string;
  interactiveBody?: string;
  interactiveHeader?: string;
  documentUrl?: string;
  documentFilename?: string;
  templateName?: string;
  interactiveType?: 'button' | 'list' | 'cta_url';
  interactiveButtons?: string[];
  ctaUrl?: string;
  /** Carousel template sends (campaigns/sendCarousel): one entry per card */
  carouselCards?: { code: string; image: string; text: string; url: string }[];
  timestamp: number;
  status: string;
  replyTo?: { body: string; direction: 'inbound' | 'outbound' };
  reaction?: string;
  /** API error text for a failed send */
  error?: string;
  /** failed, and the server can send it again */
  canResend?: boolean;
  /** failed original that has since been resent */
  resent?: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────
const API_BASE = (import.meta.env.VITE_API_URL || '') + '/api/whatsapp-ui';

// Common emojis grouped by category
const EMOJI_GROUPS = [
  { label: '😀 Smileys', emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😌', '😍', '🥰', '😘', '😋', '😛', '😝', '😜', '🤩', '😎', '🥳', '😏', '😒', '😞', '😔', '😟', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤬', '😳', '😱', '😨', '😰', '😥', '😓', '🤗', '🤔', '🤭', '🤫', '😶', '😐', '😑', '😬', '🙄', '😯', '😦', '😧', '😮', '😲', '🥱', '😴', '🤤', '😵', '🤐', '🥴', '🤢', '🤮', '🤧', '😷', '🤒', '🤕', '🤑', '🤠', '😈', '💀', '👻', '🎃', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'] },
  { label: '👋 People', emojis: ['👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤞', '✌️', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊', '👊', '👏', '🙌', '🤝', '🙏', '💪', '👀', '👁️', '👅', '👄', '💋'] },
  { label: '❤️ Hearts', emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '💯', '✅', '☑️', '🔥', '💥', '⭐', '🌟', '✨', '💫', '🎉', '🎊', '🎈', '🎁', '🎀', '🏆', '🥇', '🥈', '🥉'] },
  { label: '🐶 Animals', emojis: ['🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔', '🐧', '🐦', '🦆', '🦅', '🦉', '🦇', '🐺', '🐗', '🐴', '🦄', '🐝', '🐛', '🦋', '🐌', '🐞', '🐜', '🦟', '🦗', '🕷️', '🦂', '🐢', '🐍', '🦎', '🦖', '🦕', '🐙', '🦑', '🦐', '🦀', '🐡', '🐠', '🐟', '🐬', '🐳', '🐋', '🦈', '🐊', '🐅', '🐆', '🦓', '🦍', '🐘', '🦏', '🦛', '🐪', '🐫', '🦒', '🦘', '🐃', '🐂', '🐄', '🐎', '🐖', '🐏', '🐑', '🦙', '🐐', '🦌', '🐕', '🐩', '🦮', '🐈', '🐓', '🦃', '🦚', '🦜', '🦢', '🦩', '🕊️', '🐇', '🦝', '🦨', '🦡', '🦦', '🦥', '🐁', '🐀', '🐿️', '🦔'] },
  { label: '🍎 Food', emojis: ['🍎', '🍊', '🍋', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌽', '🌶️', '🫑', '🧄', '🧅', '🥔', '🍠', '🥐', '🥖', '🍞', '🥨', '🧀', '🥚', '🍳', '🥞', '🧇', '🥓', '🥩', '🍗', '🍖', '🌭', '🍔', '🍟', '🍕', '🫓', '🥪', '🥙', '🧆', '🌮', '🌯', '🫔', '🥗', '🥘', '🫕', '🍜', '🍝', '🍛', '🍣', '🍱', '🥟', '🦪', '🍤', '🍙', '🍚', '🍘', '🍥', '🥮', '🍢', '🧁', '🍰', '🎂', '🍮', '🍭', '🍬', '🍫', '🍿', '🍩', '🍪', '🌰', '🥜', '🍯', '🧃', '🥤', '🧋', '☕', '🫖', '🍵', '🧉', '🍺', '🍻', '🥂', '🍷', '🥃', '🍸', '🍹', '🧊', '🥄', '🍴', '🍽️'] },
  { label: '🚗 Travel', emojis: ['🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚', '🚛', '🚜', '🏍️', '🛵', '🚲', '🛴', '🛹', '🛼', '🚏', '🛣️', '🛤️', '⛽', '🚦', '🚥', '🚧', '⚓', '🛟', '⛵', '🚤', '🛥️', '🛳️', '⛴️', '🚢', '✈️', '🛩️', '🛫', '🛬', '🪂', '💺', '🚁', '🚟', '🚠', '🚡', '🚀', '🛸', '🌍', '🌎', '🌏', '🗺️', '🧭', '🏔️', '⛰️', '🌋', '🗻', '🏕️', '🏖️', '🏜️', '🏝️', '🏛️', '🏗️', '🏘️', '🏚️', '🏠', '🏡', '🏢', '🏣', '🏤', '🏥', '🏦', '🏨', '🏩', '🏪', '🏫', '🏬', '🏭', '🏯', '🏰', '💒', '🗼', '🗽', '⛪', '🕌', '🛕', '🕍', '⛩️', '🕋'] },
];

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

// ─── Helpers ─────────────────────────────────────────────────────────────────
function getInitials(name: string): string {
  return name.split(' ').slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
}

function avatarColor(name: string): string {
  const colors = ['#D06060', '#60A0D0', '#60B87A', '#D0A060', '#9060D0', '#D06090', '#60D0C0', '#8090A0'];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % colors.length;
  return colors[Math.abs(h) % colors.length];
}

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diffDays === 0) return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return d.toLocaleDateString('en-IN', { weekday: 'short' });
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function formatDateLabel(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

function getDateKey(ts: number): string {
  return new Date(ts).toDateString();
}

// ─── Status tick icon ─────────────────────────────────────────────────────────
function StatusTick({ status }: { status?: string }) {
  if (!status || status === 'received') return null;
  if (status === 'failed') return <span className="wa-tick wa-tick-failed" title="Failed">⚠</span>;
  if (status === 'sent') return (
    <span className="wa-tick" title="Sent">
      <svg width="14" height="10" viewBox="0 0 16 11"><path d="M11.071.653a.75.75 0 0 1 .53 1.28L6.32 7.22a.75.75 0 0 1-1.06 0L2.4 4.36a.75.75 0 1 1 1.061-1.06l2.33 2.33L10.54.654a.75.75 0 0 1 .531-.001z" fill="#8696A0" /></svg>
    </span>
  );
  if (status === 'delivered') return (
    <span className="wa-tick" title="Delivered">
      <svg width="18" height="10" viewBox="0 0 18 11"><path d="M15.01.654a.75.75 0 0 1 .53 1.28l-7 7a.75.75 0 0 1-1.06 0l-.5-.5a.75.75 0 0 1 1.06-1.06l-.03.03L14.48.654a.75.75 0 0 1 .53 0zM8.54.654a.75.75 0 0 1 .53 1.28L3.79 7.22a.75.75 0 0 1-1.06 0L.4 4.36a.75.75 0 1 1 1.06-1.06l1.8 1.8L8.01.654a.75.75 0 0 1 .53 0z" fill="#8696A0" /></svg>
    </span>
  );
  if (status === 'read') return (
    <span className="wa-tick wa-tick-read" title="Read">
      <svg width="18" height="10" viewBox="0 0 18 11"><path d="M15.01.654a.75.75 0 0 1 .53 1.28l-7 7a.75.75 0 0 1-1.06 0l-.5-.5a.75.75 0 0 1 1.06-1.06l-.03.03L14.48.654a.75.75 0 0 1 .53 0zM8.54.654a.75.75 0 0 1 .53 1.28L3.79 7.22a.75.75 0 0 1-1.06 0L.4 4.36a.75.75 0 1 1 1.06-1.06l1.8 1.8L8.01.654a.75.75 0 0 1 .53 0z" fill="#53BDEB" /></svg>
    </span>
  );
  return null;
}

// ─── Emoji Picker ─────────────────────────────────────────────────────────────
function EmojiPicker({ onSelect, onClose }: { onSelect: (e: string) => void; onClose: () => void }) {
  const [tab, setTab] = useState(0);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  const filtered = search
    ? EMOJI_GROUPS.flatMap(g => g.emojis).filter(e => e.includes(search))
    : EMOJI_GROUPS[tab].emojis;

  return (
    <div className="wa-emoji-picker" ref={ref}>
      <div className="wa-emoji-search-row">
        <input
          className="wa-emoji-search"
          placeholder="Search emoji…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          autoFocus
        />
      </div>
      {!search && (
        <div className="wa-emoji-tabs">
          {EMOJI_GROUPS.map((g, i) => (
            <button
              key={i}
              className={`wa-emoji-tab-btn ${tab === i ? 'active' : ''}`}
              onClick={() => setTab(i)}
              title={g.label}
            >
              {g.emojis[0]}
            </button>
          ))}
        </div>
      )}
      <div className="wa-emoji-grid">
        {filtered.map((em, i) => (
          <button key={i} className="wa-emoji-btn" onClick={() => onSelect(em)} title={em}>
            {em}
          </button>
        ))}
        {filtered.length === 0 && <p className="wa-emoji-empty">No results</p>}
      </div>
    </div>
  );
}

// ─── Message Context Menu ─────────────────────────────────────────────────────
function MessageContextMenu({
  msg, x, y, onClose, onReply, onCopy, onForward, onReact, onDelete, onResend
}: {
  msg: Message; x: number; y: number;
  onClose: () => void;
  onReply: () => void;
  onCopy: () => void;
  onForward: () => void;
  onReact: (emoji: string) => void;
  onDelete?: () => void;
  onResend?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [showReactions, setShowReactions] = useState(false);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  // Clamp to viewport
  const style: React.CSSProperties = {
    position: 'fixed',
    top: Math.min(y, window.innerHeight - 260),
    left: Math.min(x, window.innerWidth - 200),
    zIndex: 9000,
  };

  return (
    <div className="wa-ctx-menu" style={style} ref={ref}>
      {/* Quick reactions */}
      <div className="wa-ctx-reactions">
        {QUICK_REACTIONS.map(em => (
          <button key={em} className="wa-ctx-reaction-btn" onClick={() => { onReact(em); onClose(); }} title={em}>
            {em}
          </button>
        ))}
        <button className="wa-ctx-reaction-btn wa-ctx-reaction-more" onClick={() => setShowReactions(v => !v)} title="More">
          +
        </button>
      </div>
      <div className="wa-ctx-divider" />
      {onResend && msg.canResend && (
        <button className="wa-ctx-item wa-ctx-item--resend" onClick={() => { onResend(); onClose(); }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" /></svg>
          Resend
        </button>
      )}
      <button className="wa-ctx-item" onClick={() => { onReply(); onClose(); }}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" /></svg>
        Reply
      </button>
      <button className="wa-ctx-item" onClick={() => { onCopy(); onClose(); }}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" /></svg>
        Copy
      </button>
      <button className="wa-ctx-item" onClick={() => { onForward(); onClose(); }}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M14 9V5l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11z" /></svg>
        Forward
      </button>
      {onDelete && msg.direction === 'outbound' && msg.type !== 'deleted' && msg.id && !msg.id.startsWith('temp_') && (
        <>
          <div className="wa-ctx-divider" />
          <button className="wa-ctx-item wa-ctx-item--danger" onClick={() => { onDelete(); onClose(); }}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" /></svg>
            Delete for Everyone
          </button>
        </>
      )}
      {showReactions && (
        <div className="wa-ctx-more-reactions">
          {EMOJI_GROUPS[0].emojis.slice(0, 30).map(em => (
            <button key={em} className="wa-emoji-btn" onClick={() => { onReact(em); onClose(); }}>{em}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Conversation Item ────────────────────────────────────────────────────────
function ConversationItem({
  conv, isActive, onClick
}: { conv: Conversation; isActive: boolean; onClick: () => void }) {
  return (
    <div
      className={`wa-conv-item ${isActive ? 'wa-conv-item--active' : ''}`}
      onClick={onClick} role="button" tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
    >
      <div className="wa-avatar" style={{ background: avatarColor(conv.name) }}>
        {getInitials(conv.name)}
      </div>
      <div className="wa-conv-info">
        <div className="wa-conv-top">
          <span className="wa-conv-name">
            {conv.name}
            {conv.neverReplied && <span className="wa-no-reply" title="Never replied">·</span>}
          </span>
          <span className="wa-conv-time">{formatTime(conv.lastMessageAt)}</span>
        </div>
        <div className="wa-conv-bottom">
          <span className="wa-conv-preview">
            {conv.lastMessageDirection === 'outbound' && <StatusTick status={conv.lastMessageStatus} />}
            {conv.lastMessageDirection === 'outbound' && <span className="wa-you">You: </span>}
            {conv.lastMessage}
          </span>
          {conv.unreadCount > 0 && (
            <span className="wa-unread-badge">{conv.unreadCount > 99 ? '99+' : conv.unreadCount}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Message Bubble ───────────────────────────────────────────────────────────
function MessageBubble({
  msg, onImageClick, onContextMenu, onReply
}: {
  msg: Message;
  onImageClick: (url: string) => void;
  onContextMenu: (msg: Message, x: number, y: number) => void;
  onReply: (msg: Message) => void;
}) {
  const isOut = msg.direction === 'outbound';
  const [hover, setHover] = useState(false);
  const time = new Date(msg.timestamp).toLocaleTimeString('en-IN', {
    hour: '2-digit', minute: '2-digit', hour12: true
  });

  const handleDropdownClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onContextMenu(msg, e.clientX, e.clientY);
  };

  // Reaction events render as a centered notification pill, not a bubble
  if (msg.type === 'reaction_event') {
    return (
      <div className="wa-bubble-row wa-bubble-row--center">
        <div className="wa-reaction-event-pill">
          {(msg as any).reactionEmoji
            ? <><span>{(msg as any).reactionEmoji}</span> {msg.body}</>
            : <><span>👍</span> {msg.body}</>
          }
          <span className="wa-reaction-event-time">{time}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`wa-bubble-row ${isOut ? 'wa-bubble-row--out' : 'wa-bubble-row--in'}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onDoubleClick={(e) => {
        // Like WhatsApp: double-click a message to start replying to it
        if (msg.type === 'deleted') return;
        if ((e.target as HTMLElement).closest('button, a, audio')) return;
        window.getSelection()?.removeAllRanges();
        onReply(msg);
      }}
    >
      {/* Dropdown arrow — left side for outbound, right side for inbound */}
      {isOut && hover && (
        <button className="wa-bubble-action wa-bubble-action--left" onClick={handleDropdownClick} title="Options">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="#8696a0"><path d="M7 10l5 5 5-5H7z" /></svg>
        </button>
      )}

      <div className={`wa-bubble ${isOut ? 'wa-bubble--out' : 'wa-bubble--in'} ${msg.type === 'image' ? 'wa-bubble--image' : ''}`}>
        {/* Reply-to preview */}
        {msg.replyTo && (
          <div className={`wa-reply-preview ${msg.replyTo.direction === 'outbound' ? 'wa-reply-preview--out' : ''}`}>
            <span className="wa-reply-preview-label">{msg.replyTo.direction === 'outbound' ? 'You' : 'Customer'}</span>
            <span className="wa-reply-preview-body">{msg.replyTo.body}</span>
          </div>
        )}

        {/* Message content */}
        {msg.type === 'deleted' ? (
          <div className="wa-body wa-body--deleted">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" style={{ marginRight: 4, opacity: 0.6 }}><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14H9V8h2v8zm4 0h-2V8h2v8z" /></svg>
            This message was deleted
          </div>
        ) : msg.type === 'image' && msg.imageUrl ? (
          <div onClick={() => onImageClick(msg.imageUrl!)} className="wa-img-link" style={{ cursor: 'pointer' }}>
            <img src={msg.imageUrl} alt="Photo" className="wa-img" />
            {msg.body && msg.body !== 'Photo' && (
              <div className="wa-body" style={{ maxWidth: 280, paddingTop: 6 }}>{msg.body}</div>
            )}
          </div>
        ) : msg.type === 'audio' && msg.audioUrl ? (
          <audio controls src={msg.audioUrl} className="wa-audio-player" />
        ) : msg.documentUrl ? (
          <>
            {msg.type !== 'document' && (msg.interactiveHeader || msg.templateName) && (
              <div className="wa-template-header">{msg.interactiveHeader || msg.templateName}</div>
            )}
            {msg.type !== 'document' && (msg.body || msg.interactiveBody) && (
              <div className="wa-body">{msg.body || msg.interactiveBody}</div>
            )}
            <DocPreview url={msg.documentUrl} filename={msg.documentFilename} />
            {msg.type === 'document' && msg.body && msg.body !== msg.documentFilename && (
              <div className="wa-body" style={{ paddingTop: 6 }}>{msg.body}</div>
            )}
          </>
        ) : msg.type === 'interactive' && !isOut ? (
          <div className="wa-interactive">
            <span className="wa-interactive-icon">🔘</span>
            <span>{msg.interactiveTitle || msg.body}</span>
          </div>
        ) : (msg.type === 'interactive' || msg.type === 'template') && isOut ? (
          <div className="wa-outbound-template">
            {(msg.interactiveHeader || msg.templateName) && (
              <div className="wa-template-header">{msg.interactiveHeader || msg.templateName}</div>
            )}
            <div className="wa-body">{msg.body || msg.interactiveBody}</div>
            {msg.carouselCards && msg.carouselCards.length > 0 && (
              <div style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '8px 2px 4px', maxWidth: 520, scrollSnapType: 'x mandatory' }}>
                {msg.carouselCards.map((c, i) => (
                  <div key={i} style={{ flex: '0 0 170px', scrollSnapAlign: 'start', background: 'rgba(255,255,255,0.08)', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    <img
                      src={c.image}
                      alt={c.code}
                      onClick={() => onImageClick(c.image)}
                      style={{ width: '100%', height: 120, objectFit: 'contain', background: '#fff', cursor: 'pointer' }}
                    />
                    <div style={{ fontSize: 11.5, lineHeight: 1.35, padding: '6px 8px', whiteSpace: 'pre-wrap', flex: 1 }}>
                      {c.text.split(/(\*[^*]+\*)/g).map((part, j) =>
                        /^\*[^*]+\*$/.test(part) ? <b key={j}>{part.slice(1, -1)}</b> : <span key={j}>{part}</span>
                      )}
                    </div>
                    <a href={c.url} target="_blank" rel="noopener noreferrer" className="wa-outbound-btn wa-outbound-btn--link" style={{ margin: 0, borderRadius: 0, textAlign: 'center' }}>
                      🔗 Order Now
                    </a>
                  </div>
                ))}
              </div>
            )}
            {msg.interactiveButtons && msg.interactiveButtons.length > 0 ? (
              <div className="wa-outbound-buttons">
                {msg.interactiveButtons.map((label, i) => (
                  msg.interactiveType === 'cta_url' && msg.ctaUrl ? (
                    <a key={i} href={msg.ctaUrl} target="_blank" rel="noopener noreferrer" className="wa-outbound-btn wa-outbound-btn--link">
                      🔗 {label}
                    </a>
                  ) : (
                    <div key={i} className="wa-outbound-btn">{label}</div>
                  )
                ))}
              </div>
            ) : (
              <div className="wa-template-tag">📋 Template</div>
            )}
          </div>
        ) : msg.type === 'order' ? (
          <div className="wa-order">🛒 {msg.body}</div>
        ) : msg.type === 'reaction_event' ? (
          <div className="wa-reaction-event">
            {(msg as any).reactionEmoji
              ? <><span className="wa-reaction-event-emoji">{(msg as any).reactionEmoji}</span> {msg.body}</>
              : <><span className="wa-reaction-event-icon">👍</span> {msg.body}</>
            }
          </div>
        ) : (
          <div className="wa-body">{msg.body}</div>
        )}

        {/* Reaction badge */}
        {msg.reaction && (
          <div className="wa-reaction-badge">{msg.reaction}</div>
        )}

        <div className="wa-meta" title={msg.status === 'failed' && msg.error ? `Failed: ${msg.error}` : undefined}>
          {msg.resent && <span className="wa-resent-label">↻ Resent</span>}
          <span className="wa-msg-time">{time}</span>
          {isOut && <StatusTick status={msg.status} />}
        </div>
      </div>

      {/* Dropdown arrow — right side for inbound */}
      {!isOut && hover && (
        <button className="wa-bubble-action wa-bubble-action--right" onClick={handleDropdownClick} title="Options">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="#8696a0"><path d="M7 10l5 5 5-5H7z" /></svg>
        </button>
      )}
    </div>
  );
}

// ─── Image lightbox ───────────────────────────────────────────────────────────
const MIN_ZOOM = 1;
const MAX_ZOOM = 5;

function ImageLightbox({ src, gallery, senderName, onClose, onSend, onReply, onForward }: {
  src: string;
  gallery: Message[];
  senderName: string;
  onClose: () => void;
  onSend?: () => void;
  onReply?: (msg: Message) => void;
  onForward?: (msg: Message) => void;
}) {
  // Compose-preview (data URL, not part of the thread) keeps the simple "Send" flow
  const isCompose = !gallery.some(m => m.imageUrl === src);
  const [index, setIndex] = useState(() => Math.max(0, gallery.findIndex(m => m.imageUrl === src)));
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [starred, setStarred] = useState<Set<string>>(new Set());
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);

  const current = isCompose ? null : gallery[index];
  const currentSrc = isCompose ? src : current!.imageUrl!;

  const resetView = () => { setZoom(1); setOffset({ x: 0, y: 0 }); };
  const changeZoom = useCallback((delta: number) => {
    setZoom(z => {
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, +(z + delta).toFixed(2)));
      if (next === MIN_ZOOM) setOffset({ x: 0, y: 0 });
      return next;
    });
  }, []);
  const go = useCallback((dir: number) => {
    if (isCompose) return;
    setIndex(i => Math.min(gallery.length - 1, Math.max(0, i + dir)));
    setZoom(1); setOffset({ x: 0, y: 0 });
  }, [isCompose, gallery.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === '+' || e.key === '=') changeZoom(0.5);
      else if (e.key === '-') changeZoom(-0.5);
      else if (e.key === '0') resetView();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, go, changeZoom]);

  useEffect(() => {
    thumbsRef.current?.querySelector('.wa-lb-thumb--active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [index]);

  const onWheel = (e: React.WheelEvent) => changeZoom(e.deltaY < 0 ? 0.25 : -0.25);
  const onMouseDown = (e: React.MouseEvent) => {
    if (zoom <= 1) return;
    e.preventDefault();
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y };
  };
  const onMouseMove = (e: React.MouseEvent) => {
    const d = dragRef.current;
    if (d) setOffset({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy });
  };
  const endDrag = () => { dragRef.current = null; };

  const ts = current ? new Date(current.timestamp) : null;
  const isToday = ts ? ts.toDateString() === new Date().toDateString() : false;
  const timeLabel = ts
    ? `${isToday ? 'Today' : ts.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} at ${ts.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()}`
    : '';
  const isStarred = current ? starred.has(current.id) : false;

  const Icon = ({ d }: { d: string }) => (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d={d} /></svg>
  );

  return (
    <div className="wa-lightbox" onClick={onClose}>
      <div className="wa-lightbox-bar" onClick={e => e.stopPropagation()}>
        {isCompose ? (
          <>
            <button className="wa-lightbox-btn" onClick={onClose} title="Close">✕</button>
            <span className="wa-lightbox-title">Photo Preview</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <a href={src} download className="wa-lightbox-btn" title="Download">⬇</a>
              {onSend && <button className="wa-lightbox-btn wa-lightbox-btn--send" onClick={(e) => { e.stopPropagation(); onSend(); }} title="Send">Send ➤</button>}
            </div>
          </>
        ) : (
          <>
            <div className="wa-lb-sender">
              <div className="wa-lb-avatar">{getInitials(senderName)}</div>
              <div>
                <div className="wa-lb-name">{current!.direction === 'outbound' ? 'You' : senderName}</div>
                <div className="wa-lb-time">{timeLabel}</div>
              </div>
            </div>
            <div className="wa-lb-actions">
              <button className="wa-lightbox-btn wa-lb-zoom" onClick={() => changeZoom(-0.5)} disabled={zoom <= MIN_ZOOM} title="Zoom out (-)">
                <Icon d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14zM7 9h5v1H7z" />
              </button>
              <button className="wa-lightbox-btn wa-lb-zoom" onClick={() => changeZoom(0.5)} disabled={zoom >= MAX_ZOOM} title="Zoom in (+)">
                <Icon d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14zm2.5-4h-2v2H9v-2H7V9h2V7h1v2h2v1z" />
              </button>
              <button className="wa-lightbox-btn" onClick={() => { onReply?.(current!); onClose(); }} title="Reply">
                <Icon d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" />
              </button>
              <button
                className={`wa-lightbox-btn ${isStarred ? 'wa-lightbox-btn--on' : ''}`}
                onClick={() => setStarred(prev => {
                  const next = new Set(prev);
                  if (next.has(current!.id)) next.delete(current!.id); else next.add(current!.id);
                  return next;
                })}
                title={isStarred ? 'Unstar' : 'Star'}
              >
                <Icon d={isStarred
                  ? 'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z'
                  : 'M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z'} />
              </button>
              <button className="wa-lightbox-btn" onClick={() => onForward?.(current!)} title="Forward">
                <Icon d="M12 8V4l8 8-8 8v-4H4V8z" />
              </button>
              <a href={currentSrc} download className="wa-lightbox-btn" title="Download">
                <Icon d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
              </a>
              <button className="wa-lightbox-btn" onClick={onClose} title="Close (Esc)">
                <Icon d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
              </button>
            </div>
          </>
        )}
      </div>

      <div
        className="wa-lb-stage"
        onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        onWheel={onWheel}
        onMouseMove={onMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
      >
        {!isCompose && index > 0 && (
          <button className="wa-lb-nav wa-lb-nav--prev" onClick={e => { e.stopPropagation(); go(-1); }} title="Previous">‹</button>
        )}
        <img
          src={currentSrc}
          alt="Preview"
          className="wa-lightbox-img"
          draggable={false}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
            cursor: zoom > 1 ? (dragRef.current ? 'grabbing' : 'grab') : 'zoom-in',
            transition: dragRef.current ? 'none' : 'transform 0.15s ease',
          }}
          onClick={e => { e.stopPropagation(); if (zoom === 1) changeZoom(1); }}
          onDoubleClick={e => { e.stopPropagation(); if (zoom > 1) resetView(); }}
          onMouseDown={onMouseDown}
        />
        {!isCompose && index < gallery.length - 1 && (
          <button className="wa-lb-nav wa-lb-nav--next" onClick={e => { e.stopPropagation(); go(1); }} title="Next">›</button>
        )}
      </div>

      {!isCompose && gallery.length > 1 && (
        <div className="wa-lb-thumbs" ref={thumbsRef} onClick={e => e.stopPropagation()}>
          {gallery.map((m, i) => (
            <img
              key={m.id}
              src={m.imageUrl}
              alt=""
              className={`wa-lb-thumb ${i === index ? 'wa-lb-thumb--active' : ''}`}
              onClick={() => { setIndex(i); resetView(); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Forward dialog ───────────────────────────────────────────────────────────
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

function ForwardDialog({ msg, onClose, onForwarded }: {
  msg: Message;
  onClose: () => void;
  onForwarded: (count: number) => void;
}) {
  const [contacts, setContacts] = useState<Conversation[] | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The sidebar list may be filtered/searched, so load the full list here
  useEffect(() => {
    fetch(`${API_BASE}/conversations?filter=all`, { credentials: 'include' })
      .then(r => r.json())
      .then(d => {
        const now = Date.now();
        const open = ((d.conversations || []) as Conversation[])
          .filter(c => c.lastInboundAt && now - c.lastInboundAt < SERVICE_WINDOW_MS);
        setContacts(open);
      })
      .catch(() => setContacts([]));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!contacts) return [];
    if (!q) return contacts;
    return contacts.filter(c => c.name.toLowerCase().includes(q) || c.displayPhone.toLowerCase().includes(q) || c.phone.includes(q));
  }, [contacts, search]);

  const toggle = (phone: string) =>
    setSelected(prev => prev.includes(phone) ? prev.filter(p => p !== phone) : [...prev, phone]);

  const isImage = msg.type === 'image' && !!msg.imageUrl;
  const isDoc = !!msg.documentUrl && msg.documentUrl !== '#';

  const doForward = async () => {
    if (!selected.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      let mediaUrl: string | undefined;
      const mediaType = isImage ? 'image' : isDoc ? 'document' : undefined;
      if (mediaType) {
        mediaUrl = (isImage ? msg.imageUrl : msg.documentUrl)!;
        if (mediaUrl.startsWith('data:')) {
          const up = await fetch(`${API_BASE}/upload`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: msg.documentFilename || 'image.jpg', base64: mediaUrl }),
          }).then(r => r.json());
          if (!up.ok) throw new Error('Upload failed');
          mediaUrl = up.url;
        }
      }
      const text = msg.body && msg.body !== 'Photo' && msg.type !== 'document' ? msg.body : msg.interactiveBody || '';
      const results = await Promise.all(selected.map(async phone => {
        const bodyText = mediaUrl ? caption.trim() || undefined : [text, caption.trim()].filter(Boolean).join('\n') || undefined;
        const res = await fetch(`${API_BASE}/send`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: phone, body: bodyText, mediaUrl, mediaType, filename: msg.documentFilename }),
        });
        const data = await res.json().catch(() => ({ ok: false }));
        return !!data.ok;
      }));
      const okCount = results.filter(Boolean).length;
      if (okCount === 0) throw new Error('Could not forward the message');
      onForwarded(okCount);
    } catch (e: any) {
      setError(e?.message || 'Forward failed');
      setBusy(false);
    }
  };

  return (
    <div className="wa-fwd-overlay" onClick={onClose}>
      <div className="wa-fwd-dialog" onClick={e => e.stopPropagation()}>
        <div className="wa-fwd-header">
          <button className="wa-fwd-close" onClick={onClose} title="Close">✕</button>
          <span>Forward message to</span>
        </div>
        <div className="wa-fwd-search">
          <input autoFocus placeholder="Search name or number" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="wa-fwd-section">Chats with open 24h window</div>
        <div className="wa-fwd-list">
          {contacts === null && <div className="wa-fwd-empty">Loading…</div>}
          {contacts !== null && visible.length === 0 && (
            <div className="wa-fwd-empty">{contacts.length === 0 ? 'No contacts have messaged in the last 24 hours.' : 'No matching contacts.'}</div>
          )}
          {visible.map(c => (
            <label key={c.phone} className="wa-fwd-item">
              <input type="checkbox" checked={selected.includes(c.phone)} onChange={() => toggle(c.phone)} />
              <div className="wa-fwd-avatar">{getInitials(c.name)}</div>
              <div className="wa-fwd-info">
                <span className="wa-fwd-name">{c.name}</span>
                <span className="wa-fwd-sub">{c.displayPhone}</span>
              </div>
            </label>
          ))}
        </div>
        <div className="wa-fwd-footer">
          <div className="wa-fwd-preview">
            {isImage ? <img src={msg.imageUrl} alt="" /> : <span>{isDoc ? `📄 ${msg.documentFilename || 'Document'}` : (msg.body || msg.interactiveBody || '').slice(0, 120)}</span>}
          </div>
          <input
            className="wa-fwd-caption"
            placeholder="Add a message…"
            value={caption}
            onChange={e => setCaption(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') doForward(); }}
          />
          <button className="wa-fwd-send" disabled={!selected.length || busy} onClick={doForward} title="Send">
            {busy ? '…' : '➤'}
          </button>
        </div>
        {selected.length > 0 && !error && <div className="wa-fwd-note">{selected.length} selected</div>}
        {error && <div className="wa-fwd-note wa-fwd-note--err">{error}</div>}
      </div>
    </div>
  );
}

// ─── Empty state ──────────────────────────────────────────────────────────────
function EmptyChat() {
  return (
    <div className="wa-empty-chat">
      <div className="wa-empty-icon">
        <svg viewBox="0 0 303 172" width="260" fill="none">
          <circle cx="151" cy="86" r="86" fill="#202C33" opacity="0.2" />
          <path d="M150.5 30C115.5 30 87 55 87 86c0 16 7.5 30.5 19.5 40.5L100 140l14.5-7.5C120 135 135 137 150.5 137c35 0 63.5-23 63.5-51S185.5 30 150.5 30z" fill="#2A3942" stroke="#3B4A54" strokeWidth="1.5" />
          <ellipse cx="120" cy="86" rx="5" ry="5" fill="#8696A0" />
          <ellipse cx="150" cy="86" rx="5" ry="5" fill="#8696A0" />
          <ellipse cx="180" cy="86" rx="5" ry="5" fill="#8696A0" />
        </svg>
      </div>
      <h2>WhatsApp Business Inbox</h2>
      <p>Select a conversation from the left to view messages</p>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function WhatsAppInbox() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activePhone, setActivePhone] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<{
    name: string; displayPhone: string; messages: Message[]; total: number
  } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'sent'>('all');
  const [stats, setStats] = useState<InboxStats | null>(null);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [msgLoading, setMsgLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [sseStatus, setSseStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [previewImage, setPreviewImage] = useState<string | null>(null);

  // New feature state
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ msg: Message; x: number; y: number } | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [forwardMsg, setForwardMsg] = useState<Message | null>(null);
  const [reactions, setReactions] = useState<Record<string, string>>({});

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const sseRef = useRef<EventSource | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // ── 24-hour service window check ─────────────────────────────────────────────
  // WhatsApp Business: can only send free-form messages within 24h of last customer message
  const { isServiceWindowOpen, windowClosedAt, neverMessaged } = useMemo(() => {
    if (!activeThread?.messages) return { isServiceWindowOpen: false, windowClosedAt: null, neverMessaged: false };
    const lastInbound = [...activeThread.messages].reverse().find(m => m.direction === 'inbound');
    if (!lastInbound) return { isServiceWindowOpen: false, windowClosedAt: null, neverMessaged: true };
    const elapsed = Date.now() - lastInbound.timestamp;
    const open = elapsed < 24 * 60 * 60 * 1000;
    return { isServiceWindowOpen: open, windowClosedAt: open ? null : lastInbound.timestamp, neverMessaged: false };
  }, [activeThread?.messages]);

  // ── Fetch conversation list ──────────────────────────────────────────────────
  const fetchConversations = useCallback(async () => {
    try {
      // Always fetch the full list; the tab filter is applied locally so
      // switching tabs is instant instead of waiting on a round trip.
      const params = new URLSearchParams({ filter: 'all' });
      if (search) params.set('search', search);
      const res = await fetch(`${API_BASE}/conversations?${params}`, { credentials: 'include' });
      if (!res.ok) {
        const text = await res.text();
        console.error('[WA-UI] HTTP', res.status, text.slice(0, 200));
        setFetchError(`Server returned ${res.status}`);
        return;
      }
      const data = await res.json();
      if (data.ok) { setConversations(data.conversations || []); setFetchError(null); }
      else setFetchError(data.error || 'Unknown error');
    } catch (e) {
      console.error('[WA-UI] fetch error:', e);
      setFetchError(String(e));
    } finally { setLoading(false); }
  }, [search]);

  const visibleConversations = useMemo(() => {
    if (filter === 'unread') return conversations.filter(c => c.unreadCount > 0);
    if (filter === 'sent') return conversations.filter(c => c.inboundCount === 0 && (c.outboundCount || 0) > 0);
    return conversations;
  }, [conversations, filter]);

  // ── Fetch counts for the filter tabs ────────────────────────────────────────
  // Taken from /stats rather than from the conversation list, because that list
  // is already filtered by the tab you are looking at.
  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/stats`, { credentials: 'include' });
      const data = await res.json();
      if (data.ok) setStats(data);
    } catch { /* counts are cosmetic — never block the inbox on them */ }
  }, []);

  // ── Fetch messages for active thread ────────────────────────────────────────
  const fetchMessages = useCallback(async (phone: string) => {
    fetch(`${API_BASE}/read`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    }).then(() => window.dispatchEvent(new Event('whatsapp-unread-changed'))).catch(() => { });
    setConversations(prev => prev.map(c => String(c.phone) === String(phone) ? { ...c, unreadCount: 0 } : c));
    setMsgLoading(true);
    try {
      const res = await fetch(`${API_BASE}/messages?phone=${phone}`, { credentials: 'include' });
      const data = await res.json();
      if (data.ok) {
        setActiveThread({
          name: data.name || data.displayPhone || phone,
          displayPhone: data.displayPhone || phone,
          messages: data.messages || [],
          total: data.total || 0,
        });
      }
    } catch (e) { console.error('Failed to fetch messages', e); }
    finally { setMsgLoading(false); }
  }, []);

  // ── SSE live updates ─────────────────────────────────────────────────────────
  useEffect(() => {
    const connect = () => {
      const es = new EventSource(`${API_BASE}/events`);
      sseRef.current = es;
      es.onopen = () => setSseStatus('connected');
      es.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.type === 'update') {
            if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
            refreshTimerRef.current = setTimeout(() => {
              fetchConversations();
              if (activePhone) fetchMessages(activePhone);
            }, 1500);
          }
        } catch { }
      };
      es.onerror = () => { setSseStatus('disconnected'); es.close(); setTimeout(connect, 5000); };
    };
    connect();
    return () => { sseRef.current?.close(); if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current); };
  }, [activePhone, fetchConversations, fetchMessages]);

  useEffect(() => {
    fetchConversations();
    fetchStats();
    const interval = setInterval(() => { fetchConversations(); fetchStats(); }, 30000);
    return () => clearInterval(interval);
  }, [fetchConversations, fetchStats]);

  useEffect(() => {
    if (activePhone) { fetchMessages(activePhone); setReplyTo(null); setReactions({}); }
  }, [activePhone, fetchMessages]);

  // Opened from a push notification: /whatsapp-inbox?phone=XXXXXXXXXX[&reply=1]
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const phone = (params.get('phone') || '').replace(/\D/g, '').slice(-10);
    if (!phone) return;
    setActivePhone(phone);
    const wantsReply = params.get('reply') === '1';
    // Clean the URL so a refresh doesn't keep re-opening this chat
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (wantsReply) setTimeout(() => inputRef.current?.focus(), 600);
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThread?.messages]);

  // Close emoji picker and context menu on click-outside
  useEffect(() => {
    const handler = () => setContextMenu(null);
    if (contextMenu) document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [contextMenu]);

  // ── Send message ─────────────────────────────────────────────────────────────
  const sendMessage = async () => {
    if (!inputText.trim() || !activePhone || sending || !isServiceWindowOpen) return;
    const text = inputText.trim();
    setInputText('');
    setSending(true);
    const currentReplyTo = replyTo;
    setReplyTo(null);

    const tempId = 'temp_' + Date.now();
    const tempMsg: Message = {
      id: tempId, direction: 'outbound', type: 'text',
      body: text, timestamp: Date.now(), status: 'sending',
      replyTo: currentReplyTo ? { body: currentReplyTo.body, direction: currentReplyTo.direction } : undefined,
    };
    setActiveThread(prev => prev ? { ...prev, messages: [...prev.messages, tempMsg] } : prev);

    try {
      const res = await fetch(`${API_BASE}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: activePhone, body: text,
          replyTo: currentReplyTo
            ? { id: currentReplyTo.id, body: currentReplyTo.body, direction: currentReplyTo.direction }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setActiveThread(prev => prev ? {
          ...prev, messages: prev.messages.map(m => m.id === tempId ? { ...m, status: 'failed' } : m)
        } : prev);
      }
      setTimeout(() => { fetchConversations(); if (activePhone) fetchMessages(activePhone); }, 3000);
    } catch {
      setActiveThread(prev => prev ? {
        ...prev, messages: prev.messages.map(m => m.id === tempId ? { ...m, status: 'failed' } : m)
      } : prev);
    } finally { setSending(false); }
  };

  const handleFileUpload = async (file: File) => {
    if (!activePhone || !isServiceWindowOpen) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = reader.result as string;
      setSending(true);

      const tempId = 'temp_' + Date.now();
      const isImage = file.type.startsWith('image/');
      const tempMsg: Message = {
        id: tempId, direction: 'outbound', type: isImage ? 'image' : 'document',
        body: file.name, timestamp: Date.now(), status: 'sending',
      };
      if (isImage) tempMsg.imageUrl = base64;
      else tempMsg.documentUrl = '#'; // placeholder

      setActiveThread(prev => prev ? { ...prev, messages: [...prev.messages, tempMsg] } : prev);

      try {
        const uploadRes = await fetch(`${API_BASE}/upload`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, base64 })
        });
        const uploadData = await uploadRes.json();

        if (!uploadData.ok) throw new Error('Upload failed');

        const sendRes = await fetch(`${API_BASE}/send`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: activePhone,
            body: inputText.trim() || undefined,
            mediaUrl: uploadData.url,
            mediaType: isImage ? 'image' : 'document',
            filename: file.name
          })
        });
        const sendData = await sendRes.json();
        if (!sendData.ok) throw new Error('Send failed');

        setInputText('');
        setTimeout(() => { fetchConversations(); if (activePhone) fetchMessages(activePhone); }, 3000);
      } catch (e) {
        console.error(e);
        setActiveThread(prev => prev ? {
          ...prev, messages: prev.messages.map(m => m.id === tempId ? { ...m, status: 'failed' } : m)
        } : prev);
      } finally {
        setSending(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveImageEdit = (editedImageObject: any) => {
    const { imageBase64, fullName, mimeType } = editedImageObject;
    fetch(imageBase64)
      .then(res => res.blob())
      .then(blob => {
        const file = new File([blob], fullName || 'edited-image.jpg', { type: mimeType || 'image/jpeg' });
        handleFileUpload(file);
        setPreviewImage(null);
      });
  };


  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (isServiceWindowOpen) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isServiceWindowOpen) return;

    const file = e.dataTransfer.files?.[0];
    if (file) handleFileUpload(file);
  };

  // ── Context menu handlers ─────────────────────────────────────────────────────
  const handleCopy = useCallback((msg: Message) => {
    navigator.clipboard.writeText(msg.body).catch(() => { });
  }, []);

  const handleForward = useCallback((msg: Message) => {
    setForwardMsg(msg);
  }, []);

  const handleReact = useCallback((msg: Message, emoji: string) => {
    setReactions(prev => ({ ...prev, [msg.id]: emoji }));
  }, []);

  const handleDelete = useCallback(async (msg: Message) => {
    if (!msg.id || msg.id.startsWith('temp_')) return;
    // Optimistically mark deleted in UI immediately
    setActiveThread(prev => prev ? {
      ...prev,
      messages: prev.messages.map(m =>
        m.id === msg.id ? { ...m, type: 'deleted', body: 'This message was deleted' } : m
      )
    } : prev);
    try {
      await fetch(`${API_BASE}/delete-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId: msg.id, phone: activePhone }),
      });
    } catch (e) {
      console.error('[WA-UI] delete-message error:', e);
    }
    // Re-fetch after short delay so JSONL patch is reflected
    setTimeout(() => { if (activePhone) fetchMessages(activePhone); }, 2000);
  }, [activePhone, fetchMessages]);

  // ── Resend failed messages ───────────────────────────────────────────────────
  const [resending, setResending] = useState(false);
  const failedCount = useMemo(
    () => (activeThread?.messages || []).filter(m => m.canResend).length,
    [activeThread]
  );

  const handleResend = useCallback(async (ids?: string[]) => {
    if (!activePhone || resending) return;
    if (!ids && !window.confirm(`Resend ${failedCount} failed message${failedCount === 1 ? '' : 's'} to this customer?`)) return;
    setResending(true);
    try {
      const res = await fetch(`${API_BASE}/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ phone: activePhone, ids }),
      });
      const data = await res.json();
      if (!data.ok) alert(`Resend failed: ${data.error || res.status}`);
      else if (data.failed) {
        const reasons = Array.from(new Set((data.results || []).filter((r: any) => !r.ok).map((r: any) => r.error))).join('\n');
        alert(`${data.resent} resent, ${data.failed} failed again.\n${reasons}`);
      }
    } catch (e) {
      alert('Resend failed: could not reach the server');
    } finally {
      setResending(false);
      fetchMessages(activePhone);
      fetchConversations();
    }
  }, [activePhone, resending, failedCount, fetchMessages, fetchConversations]);

  // ── Grouped messages ─────────────────────────────────────────────────────────
  const groupedMessages = useMemo(() => {
    if (!activeThread?.messages.length) return [];
    const groups: { dateKey: string; dateLabel: string; msgs: Message[] }[] = [];
    for (const msg of activeThread.messages) {
      const msgWithReaction = reactions[msg.id] ? { ...msg, reaction: reactions[msg.id] } : msg;
      const dk = getDateKey(msg.timestamp);
      const last = groups[groups.length - 1];
      if (last && last.dateKey === dk) { last.msgs.push(msgWithReaction as Message); }
      else { groups.push({ dateKey: dk, dateLabel: formatDateLabel(msg.timestamp), msgs: [msgWithReaction as Message] }); }
    }
    return groups;
  }, [activeThread?.messages, reactions]);

  const activeConv = conversations.find((c) => c.phone === activePhone);

  // Window closed / never-messaged notice
  const windowClosedMsg = neverMessaged
    ? 'No conversation initiated by them in the last 24 hours.'
    : windowClosedAt
      ? `Last message was ${Math.floor((Date.now() - windowClosedAt) / 3600000)}h ago. Service window closed.`
      : null;

  return (
    <div className={`wa-root ${activePhone ? 'wa-chat-active' : ''}`} onClick={() => { setShowEmojiPicker(false); }}>
      {/* Image lightbox modal */}
      {previewImage && (
        <ImageLightbox
          src={previewImage}
          gallery={(activeThread?.messages || []).filter(m => m.type === 'image' && m.imageUrl)}
          senderName={activeThread?.name || 'Customer'}
          onClose={() => setPreviewImage(null)}
          onReply={(m) => { setReplyTo(m); inputRef.current?.focus(); }}
          onForward={handleForward}
          onSend={isServiceWindowOpen ? () => {
            fetch(previewImage)
              .then(r => r.blob())
              .then(blob => {
                const file = new File([blob], 'image.jpg', { type: blob.type || 'image/jpeg' });
                handleFileUpload(file);
                setPreviewImage(null);
              });
          } : undefined}
        />
      )}

      {forwardMsg && (
        <ForwardDialog
          msg={forwardMsg}
          onClose={() => setForwardMsg(null)}
          onForwarded={() => {
            setForwardMsg(null);
            setPreviewImage(null);
            setTimeout(() => { fetchConversations(); if (activePhone) fetchMessages(activePhone); }, 2000);
          }}
        />
      )}

      {/* Context menu */}
      {contextMenu && (
        <MessageContextMenu
          msg={contextMenu.msg}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onReply={() => { setReplyTo(contextMenu.msg); inputRef.current?.focus(); }}
          onCopy={() => handleCopy(contextMenu.msg)}
          onForward={() => handleForward(contextMenu.msg)}
          onReact={(em) => handleReact(contextMenu.msg, em)}
          onDelete={() => handleDelete(contextMenu.msg)}
          onResend={() => handleResend([contextMenu.msg.id])}
        />
      )}

      {/* ── Sidebar ── */}
      <div className="wa-sidebar">
        <div className="wa-sidebar-header">
          <a href="/dashboard" className="wa-hamburger" title="Back to Dashboard">
            <svg viewBox="0 0 24 24" width="24" height="24">
              <path d="M3 6h18v2H3V6m0 5h18v2H3v-2m0 5h18v2H3v-2z" fill="#8696A0" />
            </svg>
          </a>
          <div className="wa-sidebar-avatar" style={{ background: '#2A5F74' }}>
            <svg viewBox="0 0 40 40" width="40" height="40">
              <circle cx="20" cy="20" r="20" fill="#2A5F74" />
              <text x="20" y="26" textAnchor="middle" fontSize="16" fill="#fff" fontWeight="bold">EE</text>
            </svg>
          </div>
          <div className="wa-sidebar-title">
            <span>WhatsApp Inbox</span>
            <span className={`wa-sse-dot wa-sse-dot--${sseStatus}`} title={sseStatus}></span>
          </div>
        </div>

        <div className="wa-search-wrap">
          <div className="wa-search-box">
            <svg className="wa-search-icon" viewBox="0 0 24 24" width="16" height="16">
              <path d="M10 2a8 8 0 1 0 4.906 14.32l4.387 4.387a1 1 0 0 0 1.414-1.414l-4.387-4.387A8 8 0 0 0 10 2zm0 2a6 6 0 1 1 0 12A6 6 0 0 1 10 4z" fill="#8696A0" />
            </svg>
            <input id="wa-search-input" className="wa-search-input" type="text"
              placeholder="Search name, message, invoice…" value={search}
              onChange={(e) => setSearch(e.target.value)} />
            {search && (
              <button
                className="wa-search-clear"
                onClick={() => setSearch('')}
                title="Clear search"
                aria-label="Clear search"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="#8696A0">
                  <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                </svg>
              </button>
            )}
          </div>
        </div>

        <div className="wa-filter-tabs">
          <button id="wa-filter-all"
            className={`wa-filter-tab ${filter === 'all' ? 'wa-filter-tab--active' : ''}`}
            onClick={() => setFilter('all')}>All</button>
          <button id="wa-filter-unread"
            className={`wa-filter-tab ${filter === 'unread' ? 'wa-filter-tab--active' : ''}`}
            onClick={() => setFilter('unread')}>
            Unread {(stats ? stats.totalUnread : conversations.filter(c => c.unreadCount > 0).length) > 0 &&
              <span className="wa-tab-count">
                {stats ? stats.totalUnread : conversations.filter(c => c.unreadCount > 0).length}
              </span>}
          </button>
          <button id="wa-filter-sent"
            className={`wa-filter-tab ${filter === 'sent' ? 'wa-filter-tab--active' : ''}`}
            onClick={() => setFilter('sent')}
            title="Parties we messaged through the API who have never replied — invoices, cash receipts, balance reminders, ledgers">
            Sent {!!stats?.outgoingOnlyContacts &&
              <span className="wa-tab-count">{stats.outgoingOnlyContacts}</span>}
          </button>
        </div>

        <div className="wa-conv-list">
          {loading ? (
            <div className="wa-loading-list">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="wa-skeleton">
                  <div className="wa-skeleton-avatar"></div>
                  <div className="wa-skeleton-lines">
                    <div className="wa-skeleton-line wa-skeleton-line--long"></div>
                    <div className="wa-skeleton-line wa-skeleton-line--short"></div>
                  </div>
                </div>
              ))}
            </div>
          ) : visibleConversations.length === 0 ? (
            <div className="wa-no-conversations">
              {fetchError ? (
                <>
                  <p style={{ color: '#e74c3c' }}>⚠ {fetchError}</p>
                  <p style={{ fontSize: '11px', marginTop: '4px' }}>Check browser console for details</p>
                </>
              ) : <p>No conversations found</p>}
            </div>
          ) : (
            visibleConversations.map((conv) => (
              <ConversationItem key={conv.phone} conv={conv}
                isActive={conv.phone === activePhone}
                onClick={() => setActivePhone(conv.phone)} />
            ))
          )}
        </div>
      </div>

      {/* ── Main chat panel ── */}
      <div className="wa-main">
        {!activePhone ? (
          <EmptyChat />
        ) : (
          <>
            {/* Chat header */}
            <div className="wa-chat-header">
              <button className="wa-mobile-back-btn" onClick={() => setActivePhone(null)} title="Back">
                <svg viewBox="0 0 24 24" width="24" height="24">
                  <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" fill="#8696A0" />
                </svg>
              </button>
              <div className="wa-avatar wa-avatar--md"
                style={{ background: activeConv ? avatarColor(activeConv.name) : '#607D8B' }}>
                {activeConv ? getInitials(activeConv.name) : '?'}
              </div>
              <div className="wa-chat-header-info">
                <div className="wa-chat-header-name">
                  {activeConv?.name || activeThread?.name || activePhone}
                </div>
                <div className="wa-chat-header-phone">
                  {activeThread?.displayPhone || activePhone}
                  {activeConv && <span className="wa-msg-count"> · {activeConv.messageCount} messages</span>}
                </div>
              </div>
              {failedCount > 0 && (
                <button id="wa-resend-all-btn" className="wa-header-action wa-resend-all-btn"
                  onClick={() => handleResend()} disabled={resending}
                  title={`Resend all ${failedCount} failed message${failedCount === 1 ? '' : 's'}`}>
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" className={resending ? 'wa-spin' : undefined}>
                    <path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" />
                  </svg>
                  <span>{resending ? 'Resending…' : `Resend failed (${failedCount})`}</span>
                </button>
              )}
              <button id="wa-refresh-btn" className="wa-header-action"
                onClick={() => { fetchConversations(); if (activePhone) fetchMessages(activePhone); }}
                title="Refresh">
                <svg viewBox="0 0 24 24" width="20" height="20">
                  <path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" fill="#8696A0" />
                </svg>
              </button>
            </div>

            {/* Messages area */}
            <div className={`wa-messages-area ${isDragging ? 'wa-dragging' : ''}`} onClick={() => { setShowEmojiPicker(false); setContextMenu(null); }}
              onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}
            >
              {isDragging && (
                <div className="wa-drag-overlay">
                  <div className="wa-drag-box">
                    <svg viewBox="0 0 24 24" width="48" height="48" fill="#fff"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" /></svg>
                    <span>Drop file to send</span>
                  </div>
                </div>
              )}
              <div className="wa-messages-bg">
                {msgLoading ? (
                  <div className="wa-msg-loading"><div className="wa-spinner"></div></div>
                ) : groupedMessages.length === 0 ? (
                  <div className="wa-no-messages">No messages yet</div>
                ) : (
                  groupedMessages.map((group) => (
                    <div key={group.dateKey}>
                      <div className="wa-date-divider">
                        <span className="wa-date-label">{group.dateLabel}</span>
                      </div>
                      {group.msgs.map((msg) => (
                        <MessageBubble
                          key={msg.id} msg={msg}
                          onImageClick={setPreviewImage}
                          onContextMenu={(m, x, y) => {
                            setContextMenu({ msg: m, x, y });
                            setShowEmojiPicker(false);
                          }}
                          onReply={(m) => { setReplyTo(m); inputRef.current?.focus(); }}
                        />
                      ))}
                    </div>
                  ))
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>

            {/* ── Input area ── */}
            <div className="wa-input-wrapper">
              {/* Reply-to banner */}
              {replyTo && (
                <div className="wa-reply-banner">
                  <div className="wa-reply-banner-bar" />
                  <div className="wa-reply-banner-content">
                    <span className="wa-reply-banner-label">
                      {replyTo.direction === 'outbound' ? 'You' : activeThread?.name || 'Customer'}
                    </span>
                    <span className="wa-reply-banner-body">{replyTo.body}</span>
                  </div>
                  <button className="wa-reply-banner-close" onClick={() => setReplyTo(null)}>✕</button>
                </div>
              )}

              {/* 24h window locked notice */}
              {!isServiceWindowOpen && windowClosedMsg && (
                <div className="wa-window-locked">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="#f0ad4e">
                    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
                  </svg>
                  <span>{windowClosedMsg} Use a WhatsApp template to re-engage.</span>
                </div>
              )}

              <div className={`wa-input-area ${!isServiceWindowOpen ? 'wa-input-area--locked' : ''}`}>
                {/* Emoji button */}
                <div style={{ position: 'relative' }} onClick={e => e.stopPropagation()}>
                  <button
                    className={`wa-input-action ${showEmojiPicker ? 'wa-input-action--active' : ''}`}
                    title="Emoji"
                    disabled={!isServiceWindowOpen}
                    onClick={() => setShowEmojiPicker(v => !v)}
                  >
                    <svg viewBox="0 0 24 24" width="24" height="24">
                      <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zm4.24 14.72a7 7 0 0 1-8.48 0A.745.745 0 1 1 8.8 15.6a5.5 5.5 0 0 0 6.4 0 .745.745 0 0 1 1.03 1.12zM8.5 11c-.83 0-1.5-.67-1.5-1.5S7.67 8 8.5 8 10 8.67 10 9.5 9.33 11 8.5 11zm7 0c-.83 0-1.5-.67-1.5-1.5S14.67 8 15.5 8 17 8.67 17 9.5 16.33 11 15.5 11z"
                        fill={showEmojiPicker ? '#00a884' : '#8696A0'} />
                    </svg>
                  </button>
                  {showEmojiPicker && (
                    <EmojiPicker
                      onSelect={(em) => {
                        setInputText(prev => prev + em);
                        inputRef.current?.focus();
                      }}
                      onClose={() => setShowEmojiPicker(false)}
                    />
                  )}
                </div>

                <button
                  className="wa-input-action"
                  title="Attach"
                  disabled={!isServiceWindowOpen}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <svg viewBox="0 0 24 24" width="24" height="24">
                    <path d="M12 5v14M5 12h14" stroke="#8696A0" strokeWidth="2.5" strokeLinecap="round" />
                  </svg>
                </button>
                <input type="file" ref={fileInputRef} style={{ display: 'none' }} onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    handleFileUpload(file);
                    e.target.value = '';
                  }
                }} />

                <div className="wa-input-box">
                  <input
                    id="wa-message-input"
                    ref={inputRef}
                    className="wa-message-input"
                    type="text"
                    placeholder={isServiceWindowOpen ? 'Type a message' : neverMessaged ? 'No conversation initiated by them in the last 24 hours' : 'Messaging disabled — 24h window closed'}
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
                    }}
                    onPaste={(e) => {
                      if (!isServiceWindowOpen) return;
                      const items = Array.from(e.clipboardData?.items || []);
                      const imgItem = items.find(i => i.type.startsWith('image/'));
                      if (imgItem) {
                        e.preventDefault();
                        const file = imgItem.getAsFile();
                        if (file) {
                          const reader = new FileReader();
                          reader.onload = () => setPreviewImage(reader.result as string);
                          reader.readAsDataURL(file);
                        }
                      }
                    }}
                    disabled={sending || !isServiceWindowOpen}
                  />
                </div>

                <button
                  id="wa-send-btn"
                  className={`wa-send-btn ${inputText.trim() && isServiceWindowOpen ? 'wa-send-btn--active' : ''}`}
                  onClick={sendMessage}
                  disabled={!inputText.trim() || sending || !isServiceWindowOpen}
                  title={isServiceWindowOpen ? 'Send message' : neverMessaged ? 'No conversation from them in last 24h' : '24h window closed'}
                >
                  {sending ? (
                    <div className="wa-send-spinner"></div>
                  ) : (
                    <svg viewBox="0 0 24 24" width="24" height="24">
                      <path d="M1.101 21.757L23.8 12.028 1.101 2.3l.011 7.912 13.623 1.816-13.623 1.817-.011 7.912z" fill="currentColor" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

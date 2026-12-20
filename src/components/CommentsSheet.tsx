import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion } from 'framer-motion';
import { Loader2, Mic, Send, Smile, Trash2, Video, X } from 'lucide-react';
import { CommentGif, Friend, Reply, VideoReplySummary } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { Avatar } from './Avatar';
import { CommentMenu } from './CommentMenu';
import { CommentRow, ListRow, VideoReplyRow } from './CommentRow';
import { DiscardDialog } from './DiscardDialog';
import { CharactersLeft, LoadFailed } from './FormParts';
import { AutoplayGif, GifKeyboardDrawer } from './GifKeyboardDrawer';
import { GrowingField } from './GrowingField';
import { SheetGuard } from './Guard';
import { PullToRefresh, RefreshTitle } from './PullToRefresh';
import { Overlay } from './Sheet';
import { SendStatus } from './SendStatus';
import { useBackLayer } from '../utils/backStack';
import { useThreads } from '../utils/commentThreads';
import { CommentContent, CommentOutbox, useUnsent } from '../utils/commentOutbox';
import { gifProvider } from '../utils/gifClient';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { useKeepPlace } from '../utils/useKeepPlace';
import { RefreshControl } from '../utils/useRefresh';
import { useVoiceRecorder } from '../utils/useVoiceRecorder';

interface CommentsSheetProps {
  postId: string;
  /** Keeps and sends whatever is written or recorded here, also once the sheet is closed. */
  outbox: CommentOutbox;
  title?: string;
  authorFirstName: string;
  replies: Reply[];
  videoReplies?: VideoReplySummary[];
  loading?: boolean;
  /** Why the comments could not be loaded */
  loadError?: string | null;
  onRetryLoad?: () => void;
  refresh?: RefreshControl;
  /** Leads here once the comments are loaded, as from a notification. */
  showCommentId?: string;
  friendsMap: Record<string, Friend>;
  currentUserId?: string;
  allowVideoReply?: boolean;
  savedGifs?: CommentGif[];
  onDeleteSavedGif?: (gifId: string) => void;
  /** Saves a custom `provider: 'bits'` GIF from a comment into the user's My GIFs tray. */
  onSaveCommentGif?: (commentId: string) => Promise<boolean>;
  onMakeGif?: () => void;
  onClose: () => void;
  onSelectFriend: (friendId: string) => void;
  onOpenVideoReply?: (postId: string) => void;
  onDeleted?: (commentId: string, commentCount?: number) => void;
  onStartVideoReply?: () => void;
  onShowToast: (msg: string) => void;
}

/** Longer conversations start folded. */
const SHOWN_ANSWERS = 2;
const TITLE = 'font-display text-[17px] font-bold text-[var(--label-primary)]';
// Its touch area is higher only to the right of the Reply button above it
const FOLD_BUTTON =
  'relative after:absolute after:-left-2 after:-right-10 after:top-0 after:-bottom-3.5 before:absolute before:left-20 before:-right-10 before:-inset-y-3.5 inline-flex items-center gap-2 text-[12px] leading-4 font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer';

/**
 * The comments of one post, over 80% of the screen. Answers stay below the comment that started the
 * conversation, friends can be mentioned with @, and a comment is words, a GIF or a recording.
 */
export const CommentsSheet: React.FC<CommentsSheetProps> = ({
  postId,
  outbox,
  title = 'Comments',
  authorFirstName,
  replies,
  videoReplies = [],
  loading = false,
  loadError,
  onRetryLoad,
  refresh,
  showCommentId,
  friendsMap,
  currentUserId,
  allowVideoReply = true,
  savedGifs = [],
  onDeleteSavedGif,
  onSaveCommentGif,
  onMakeGif,
  onClose,
  onSelectFriend,
  onOpenVideoReply,
  onDeleted,
  onStartVideoReply,
  onShowToast,
}) => {
  const dragControls = useDragControls();
  const { text: draftText, answers: replyTarget, words, extra } = useUnsent(outbox, postId);
  const setDraftText = (next: string | ((text: string) => string)) => outbox.write(postId, next);
  const [showGifDrawer, setShowGifDrawer] = useState(false);
  const [menuFor, setMenuFor] = useState<Reply | null>(null);
  const [gifSaves, setGifSaves] = useState<Record<string, 'saving' | 'saved'>>({});
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const gifsAvailable = gifProvider() !== null || savedGifs.length > 0 || Boolean(onMakeGif);

  const resolvedAuthorId = useMemo(
    () => currentUserId ?? Object.values(friendsMap).find((f) => f.isYou)?.id ?? 'you',
    [currentUserId, friendsMap]
  );

  const visible = useMemo(() => replies.filter((r) => friendsMap[r.authorId]), [replies, friendsMap]);
  const visibleVideoReplies = useMemo(
    () => videoReplies.filter((v) => friendsMap[v.authorId]),
    [videoReplies, friendsMap]
  );
  const threads = useThreads(visible);
  const totalCount = replies.length + visibleVideoReplies.length;
  const timeline = useMemo(() => {
    const items: Array<
      | { kind: 'thread'; sortAt: number; order: number; thread: (typeof threads)[number] }
      | { kind: 'video-reply'; sortAt: number; order: number; videoReply: VideoReplySummary }
    > = [
      ...threads.map((thread, order) => ({
        kind: 'thread' as const,
        sortAt: thread.comments[0]?.createdAt ?? order,
        order,
        thread,
      })),
      ...visibleVideoReplies.map((videoReply, idx) => ({
        kind: 'video-reply' as const,
        sortAt: videoReply.createdAt,
        order: threads.length + idx,
        videoReply,
      })),
    ];
    items.sort((a, b) => a.sortAt - b.sortAt || a.order - b.order);
    return items;
  }, [threads, visibleVideoReplies]);

  // What was unfolded at first stays so, also when another answer comes in
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const unfoldedAtFirst = useRef<Record<string, boolean>>({});
  for (const thread of threads) {
    unfoldedAtFirst.current[thread.id] ??= thread.comments.length - 1 <= SHOWN_ANSWERS;
  }
  const isUnfolded = (threadId: string) => unfolded[threadId] ?? unfoldedAtFirst.current[threadId];

  const calm = useReducedMotion();
  const listRef = useRef<HTMLDivElement>(null);
  const { remember, keep } = useKeepPlace(listRef);
  const [goTo, setGoTo] = useState<{ id: string; mark: boolean; atOnce?: boolean } | null>(null);
  const [litId, setLitId] = useState<string | null>(null);

  const showComment = useCallback(
    (id: string, atOnce = false) => {
      const thread = threads.find((t) => t.comments.some((c) => c.id === id));
      if (!thread) return false;
      if (thread.comments[0].id !== id) setUnfolded((prev) => ({ ...prev, [thread.id]: true }));
      setGoTo({ id, mark: true, atOnce });
      return true;
    },
    [threads]
  );

  useLayoutEffect(() => {
    if (!goTo) return;
    const list = listRef.current;
    const row = list && [...list.querySelectorAll<HTMLElement>('[data-row]')].find((el) => el.dataset.row === goTo.id);
    if (row) {
      list.scrollTo({
        top: Math.max(0, row.offsetTop - (list.clientHeight - row.offsetHeight) / 2),
        behavior: calm || goTo.atOnce ? 'instant' : 'smooth',
      });
    }
    if (goTo.mark) setLitId(goTo.id);
    setGoTo(null);
  }, [goTo, calm]);

  useEffect(() => {
    if (!litId) return;
    const timer = window.setTimeout(() => setLitId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [litId]);

  const ledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!showCommentId || loading || loadError || ledTo.current === showCommentId) return;
    ledTo.current = showCommentId;
    if (!showComment(showCommentId, true)) onShowToast("This comment isn't available any more.");
  }, [showCommentId, loading, loadError, showComment, onShowToast]);

  // Your own comment is shown as soon as it is there. It may come with the answer or the live update.
  const waitingForOwn = useRef(false);
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    const before = known.current;
    known.current = new Set(replies.map((r) => r.id));
    const own = replies.find((r) => r.authorId === resolvedAuthorId && before && !before.has(r.id));
    if (!own || !waitingForOwn.current) return;
    waitingForOwn.current = false;
    const thread = threads.find((t) => t.comments.some((c) => c.id === own.id));
    if (thread && thread.comments[0].id !== own.id) setUnfolded((prev) => ({ ...prev, [thread.id]: true }));
    setGoTo({ id: own.id, mark: false });
  }, [replies, threads, resolvedAuthorId]);

  const activeMentionQuery = useMemo(() => {
    const m = draftText.match(/(?:^|\s)@([a-z0-9_]*)$/i);
    return m ? m[1].toLowerCase() : null;
  }, [draftText]);

  const mentionCandidates = useMemo(() => {
    if (activeMentionQuery === null) return [];
    return Object.values(friendsMap)
      .filter((f) => !f.isYou)
      .filter(
        (f) =>
          f.handle.toLowerCase().includes(activeMentionQuery) ||
          f.name.toLowerCase().includes(activeMentionQuery)
      )
      .slice(0, 5);
  }, [activeMentionQuery, friendsMap]);

  const send = (part: 'words' | 'extra', onItsOwn = false) => {
    waitingForOwn.current = true;
    void outbox.send(postId, part, onItsOwn);
  };
  const again = (part: 'words' | 'extra') => () => {
    const status = outbox.of(postId)[part]?.status;
    if (outbox.of(postId)[part]?.discarded) void outbox.discard(postId);
    else send(part, status?.kind === 'failed' && status.retry === 'own');
  };

  const sendWhenRecorded = useRef(false);
  const recorder = useVoiceRecorder(({ audioUrl, durationSec, bars, note }) => {
    outbox.attach(postId, { type: 'audio', audioUrl, audioDurationSec: durationSec, audioBars: bars }, note);
    if (sendWhenRecorded.current) send('extra');
  }, 14);

  useEffect(() => {
    if (recorder.error) onShowToast(recorder.error);
  }, [recorder.error, onShowToast]);

  // Words, GIFs and whatever is being sent are safe in the outbox. A recording is only safe while bits is open
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const isRecordingKept = extra?.content.type === 'audio' && extra.status.kind !== 'sending' && !extra.discarded;
  const leave = (go: () => void) => (recorder.recording || isRecordingKept ? setLeaving(() => go) : go());
  const closeQuestion = () => setLeaving(null);
  const leaveWith = (first?: () => void) => {
    closeQuestion();
    first?.();
    leaving?.();
  };
  useBackLayer(() => leave(onClose));
  const openProfile = (id: string) =>
    leave(() => {
      onClose();
      onSelectFriend(id);
    });
  const openVideoReply = (id: string) =>
    leave(() => {
      playSoftTap();
      onClose();
      onOpenVideoReply?.(id);
    });

  const startRecording = () => {
    setShowGifDrawer(false);
    sendWhenRecorded.current = false;
    void recorder.start();
  };
  const sendExtra = () => {
    if (!recorder.recording) return send('extra');
    sendWhenRecorded.current = true;
    recorder.stop();
  };
  const discardExtra = () => (recorder.recording ? recorder.discard() : void outbox.discard(postId));

  const insertMention = (friend: Friend) => {
    playSoftTap();
    setDraftText((prev) =>
      prev.replace(/(^|\s)@[a-z0-9_]*$/i, (_, before) => `${before}@${friend.handle} `)
    );
    inputRef.current?.focus();
  };

  const tooLong = isTooLong(draftText, TEXT_LIMITS.comment);
  const sendWords = () => {
    if (!draftText.trim() || tooLong || words?.status.kind === 'sending') return;
    playSoftTap();
    send('words');
  };

  const answer = (comment: Reply, author: Friend) => {
    playSoftTap();
    outbox.answer(postId, { commentId: comment.id, displayName: author.isYou ? 'yourself' : author.firstName });
    window.setTimeout(() => inputRef.current?.focus(), 40);
  };

  const savedGifIdSet = useMemo(() => new Set(savedGifs.map((g) => g.id)), [savedGifs]);

  const handleSaveCommentGif = async (commentId: string) => {
    if (!onSaveCommentGif || gifSaves[commentId]) return;
    playSoftTap();
    setGifSaves((prev) => ({ ...prev, [commentId]: 'saving' }));
    const ok = await onSaveCommentGif(commentId);
    setGifSaves((prev) => {
      if (ok) return { ...prev, [commentId]: 'saved' };
      const next = { ...prev };
      delete next[commentId];
      return next;
    });
  };

  const rowFor = (comment: Reply, nested: boolean) => {
    const isBitsGif = comment.type === 'gif' && comment.gif?.provider === 'bits';
    const alreadyInMyTray = Boolean(comment.gif?.id && savedGifIdSet.has(comment.gif.id));
    const saveState = gifSaves[comment.id] ?? (alreadyInMyTray ? 'saved' : 'idle');
    return (
      <CommentRow
        key={comment.id}
        comment={comment}
        friendsMap={friendsMap}
        nested={nested}
        lit={litId === comment.id}
        onSelectFriend={openProfile}
        onReply={() => answer(comment, friendsMap[comment.authorId])}
        onShowOriginal={showComment}
        onOpenMenu={comment.authorId === resolvedAuthorId ? () => setMenuFor(comment) : undefined}
        gifSaveState={isBitsGif ? saveState : undefined}
        onSaveGif={
          isBitsGif && onSaveCommentGif && !alreadyInMyTray
            ? () => void handleSaveCommentGif(comment.id)
            : undefined
        }
        onMove={keep}
      />
    );
  };

  const foldRow = (threadId: string, label: string, unfold: boolean) => (
    <ListRow key={`${threadId}-fold`} onMove={keep}>
      <div className="ml-9 pl-3 pb-3.5 border-l border-[var(--separator)] flex">
        <button
          type="button"
          onClick={() => {
            playSoftTap();
            setUnfolded((prev) => ({ ...prev, [threadId]: unfold }));
          }}
          className={FOLD_BUTTON}
        >
          <span className="w-5 h-[1px] bg-[var(--label-tertiary)]/60" />
          <span>{label}</span>
        </button>
      </div>
    </ListRow>
  );

  const hasWords = draftText.trim() !== '';
  const hasExtra = recorder.recording || extra !== null;
  const extraName = extra?.content.type === 'gif' ? 'GIF' : 'voice comment';
  const slotButton = 'tap-area w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer';

  return (
    <Overlay onTapOutside={() => leave(onClose)} className="items-end">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Comments"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        drag="y"
        dragControls={dragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.45 }}
        onDragEnd={(_, info) => {
          if (info.offset.y > 110 || info.velocity.y > 500) leave(onClose);
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[80dvh] rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Drag Handle + Header strictly own the dismiss drag gesture */}
        <div
          onPointerDown={(e) => dragControls.start(e)}
          style={{ touchAction: 'none' }}
          className="shrink-0 select-none"
        >
          <div className="pt-2.5 pb-1 flex justify-center">
            <div className="w-10 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
          </div>

          <div className="px-4 py-2 border-b border-[var(--separator)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {refresh ? (
                <RefreshTitle as="h3" refresh={refresh} className={TITLE}>
                  {title}
                </RefreshTitle>
              ) : (
                <h3 className={TITLE}>{title}</h3>
              )}
              {(totalCount > 0 || (!loading && !loadError)) && (
                <span className="text-[12px] font-semibold text-[var(--label-tertiary)] tabular-nums">
                  {totalCount}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {allowVideoReply && onStartVideoReply && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  onClick={() => {
                    playSoftTap();
                    leave(() => {
                      onClose();
                      onStartVideoReply();
                    });
                  }}
                  className="tap-area h-8 px-3 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Video className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
                  <span>Video Reply</span>
                </motion.button>
              )}

              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => leave(onClose)}
                aria-label="Close comments"
                className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </motion.button>
            </div>
          </div>
        </div>

        <div className="relative flex-1 min-h-0">
          {refresh && <PullToRefresh refresh={refresh} scrollRef={listRef} top="0px" />}
          <div
            ref={listRef}
            data-testid="comment-list"
            onScroll={remember}
            className="relative h-full overflow-y-auto no-scrollbar px-4 pt-3.5 [overflow-anchor:none]"
          >
            {totalCount === 0 && loading ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-[var(--label-secondary)]">
                <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
                <p className="text-[13px]">Loading comments…</p>
              </div>
            ) : totalCount === 0 && loadError ? (
              <LoadFailed message={loadError} onRetry={() => onRetryLoad?.()} />
            ) : totalCount === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
                <p className="text-[15px] font-semibold text-[var(--label-primary)]">
                  No comments yet
                </p>
                <p className="text-[13px] text-[var(--label-secondary)] mt-1">
                  Start the conversation on {authorFirstName === 'your' ? 'your' : `${authorFirstName}'s`} bit.
                </p>
              </div>
            ) : (
              // One flat list, so a comment or video reply can come and go without touching the ones around it
              <AnimatePresence initial={false}>
                {timeline.flatMap((entry) => {
                  if (entry.kind === 'video-reply') {
                    return [
                      <VideoReplyRow
                        key={`vr-${entry.videoReply.id}`}
                        videoReply={entry.videoReply}
                        friendsMap={friendsMap}
                        onSelectFriend={openProfile}
                        onOpenVideoReply={openVideoReply}
                        onMove={keep}
                      />,
                    ];
                  }
                  const { id, comments: [first, ...answers] } = entry.thread;
                  const open = isUnfolded(id);
                  return [
                    rowFor(first, false),
                    ...(open ? answers.map((comment) => rowFor(comment, true)) : []),
                    ...(!open
                      ? [foldRow(id, `View ${answers.length} ${answers.length === 1 ? 'reply' : 'replies'}`, true)]
                      : answers.length > SHOWN_ANSWERS
                        ? [foldRow(id, 'Hide replies', false)]
                        : []),
                  ];
                })}
              </AnimatePresence>
            )}
          </div>
          {totalCount > 0 && loadError && !loading && (
            <div
              role="alert"
              className="absolute bottom-2 inset-x-3 z-10 flex items-center justify-between gap-3 rounded-[18px] bg-[var(--bg-card)] border border-[var(--separator)] shadow-lg pl-3.5 pr-1.5 py-1.5"
            >
              <p className="text-[13px] text-[var(--label-secondary)]">These may not be all comments. {loadError}</p>
              <button
                type="button"
                onClick={() => onRetryLoad?.()}
                className="shrink-0 h-11 px-4 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold text-[var(--label-primary)] cursor-pointer"
              >
                Try again
              </button>
            </div>
          )}
        </div>

        {/* @Mention Autocomplete Strip */}
        <AnimatePresence>
          {mentionCandidates.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className="px-3.5 py-2 border-t border-[var(--separator)] bg-[var(--bg-card)] flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0"
            >
              {mentionCandidates.map((friend) => (
                <button
                  key={friend.id}
                  type="button"
                  onClick={() => insertMention(friend)}
                  className="tap-area shrink-0 inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full bg-[var(--bg-secondary)] text-[12px] font-semibold text-[var(--label-primary)] cursor-pointer"
                >
                  <Avatar friend={friend} size="xs" />
                  <span>@{friend.handle}</span>
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        {/* In-App Official GIPHY/KLIPY GIF Keyboard Drawer */}
        <AnimatePresence>
          {showGifDrawer && (
            <SheetGuard onClose={() => setShowGifDrawer(false)}>
              <GifKeyboardDrawer
                savedGifs={savedGifs}
                onDeleteSavedGif={onDeleteSavedGif}
                onMakeGifFromPost={
                  onMakeGif
                    ? () => {
                        setShowGifDrawer(false);
                        leave(() => {
                          onClose();
                          onMakeGif();
                        });
                      }
                    : undefined
                }
                onSelectGif={(gif) => {
                  setShowGifDrawer(false);
                  outbox.attach(postId, { type: 'gif', gif });
                  send('extra');
                }}
                onClose={() => setShowGifDrawer(false)}
              />
            </SheetGuard>
          )}
        </AnimatePresence>

        {/* The row at the bottom never moves: whatever comes with a comment is added above it */}
        <div className="shrink-0 border-t border-[var(--separator)] bg-[var(--bg-card)] px-3.5 pt-2.5 pb-4 safe-bottom space-y-2">
          {replyTarget && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-[10px] bg-[var(--bg-secondary)] text-[12px] text-[var(--label-secondary)]">
              <p className="min-w-0 truncate">
                <span>Replying to</span>{' '}
                <strong className="text-[var(--label-primary)]">{replyTarget.displayName}</strong>
              </p>
              <button
                type="button"
                onClick={() => outbox.answer(postId, null)}
                aria-label="Cancel reply"
                className="tap-area shrink-0 text-[var(--label-secondary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {(recorder.recording || extra) && (
            <div className="h-11 flex items-center gap-2.5">
              <button
                type="button"
                onClick={discardExtra}
                disabled={extra?.discarded && extra.status.kind === 'sending'}
                aria-label={`Discard ${extraName}`}
                className="w-11 h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <div className="flex-1 min-w-0 flex items-center">
                {recorder.recording ? (
                  <p className="flex items-center gap-2 text-[13px] font-semibold text-[var(--label-primary)]">
                    <span className="w-2 h-2 rounded-full bg-[#c62828] animate-pulse" aria-hidden />
                    Recording <span className="tabular-nums">{formatAudioTime(recorder.seconds)}</span>
                  </p>
                ) : extra && <ExtraPreview content={extra.content} />}
              </div>
              {(recorder.recording || extra?.status.kind === 'idle') && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  onClick={sendExtra}
                  aria-label={`Send ${extraName}`}
                  className="h-11 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[13.5px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden />
                  Send
                </motion.button>
              )}
            </div>
          )}
          {extra?.note && extra.status.kind === 'idle' && (
            <p role="alert" className="text-[12.5px] leading-snug font-medium text-[var(--label-secondary)]">
              {extra.note}
            </p>
          )}
          {extra?.discarded && extra.status.kind === 'sending' ? (
            <p className="text-[12.5px] font-medium text-[var(--label-secondary)]">Discarding…</p>
          ) : (
            extra && <SendStatus status={extra.status} onRetry={again('extra')} />
          )}
          {words?.status.kind === 'failed' && <SendStatus status={words.status} onRetry={again('words')} />}

          <CharactersLeft text={draftText} max={TEXT_LIMITS.comment} />

          <form
            data-testid="composer-row"
            onSubmit={(e) => {
              e.preventDefault();
              sendWords();
            }}
            className="flex items-end gap-1.5"
          >
            {gifsAvailable && (
              <button
                type="button"
                onClick={() => {
                  playSoftTap();
                  setShowGifDrawer((s) => !s);
                }}
                disabled={hasExtra}
                aria-label="Open GIF keyboard"
                className={`tap-area disabled:opacity-40 h-9 px-2.5 rounded-full text-[11.5px] font-bold flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors ${
                  showGifDrawer
                    ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                    : 'bg-[var(--bg-secondary)] text-[var(--label-secondary)]'
                }`}
              >
                <Smile className="w-3.5 h-3.5" />
                <span>GIF</span>
              </button>
            )}

            <GrowingField
              fieldRef={inputRef}
              value={draftText}
              onChange={setDraftText}
              onEnter={sendWords}
              placeholder={replyTarget ? `Reply to ${replyTarget.displayName}…` : 'Add a comment or @mention…'}
            />

            {hasWords ? (
              <motion.button
                key="send"
                type="submit"
                whileTap={{ scale: 0.9 }}
                aria-label="Post comment"
                disabled={tooLong}
                className={`${slotButton} bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40`}
              >
                {words?.status.kind === 'sending' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </motion.button>
            ) : (
              <motion.button
                key="voice"
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={startRecording}
                disabled={hasExtra}
                aria-label="Record voice comment"
                className={`${slotButton} transition-colors disabled:opacity-40 bg-[var(--bg-secondary)] text-[var(--label-secondary)]`}
              >
                <Mic className="w-4 h-4" />
              </motion.button>
            )}
          </form>
        </div>
      </motion.div>
      <AnimatePresence>
        {leaving &&
          (recorder.recording ? (
            <DiscardDialog
              text="Your voice comment isn't posted yet, and it won't be kept."
              cancelLabel="Keep it"
              onConfirm={() => leaveWith(recorder.discard)}
              onCancel={closeQuestion}
            />
          ) : (
            <DiscardDialog
              title="Keep it for later?"
              text="Your voice comment isn't posted yet. bits keeps it until you close the app."
              cancelLabel="Keep it for later"
              onConfirm={() => leaveWith(() => void outbox.discard(postId))}
              onKeep={() => leaveWith()}
              onCancel={closeQuestion}
            />
          ))}
      </AnimatePresence>
      <AnimatePresence>
        {menuFor && (
          <SheetGuard onClose={() => setMenuFor(null)}>
            <CommentMenu
              postId={postId}
              comment={menuFor}
              myId={resolvedAuthorId}
              onClose={() => setMenuFor(null)}
              onDeleted={(id, count) => onDeleted?.(id, count)}
            />
          </SheetGuard>
        )}
      </AnimatePresence>
    </Overlay>
  );
};

const ExtraPreview: React.FC<{ content: CommentContent }> = ({ content }) =>
  content.type === 'gif' ? (
    <div
      className="h-11 rounded-[10px] overflow-hidden bg-[var(--bg-tertiary)]"
      style={{ aspectRatio: content.gif.width / content.gif.height }}
    >
      <AutoplayGif gif={content.gif} className="h-full" />
    </div>
  ) : content.type === 'audio' && content.audioUrl ? (
    <AudioBubble
      audioUrl={content.audioUrl}
      durationSec={content.audioDurationSec}
      bars={content.audioBars}
      compact
    />
  ) : null;

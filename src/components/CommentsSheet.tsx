import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion } from 'framer-motion';
import { Loader2, Mic, Send, Smile, Square, Video, X } from 'lucide-react';
import { CommentGif, Friend, Reply } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { Avatar } from './Avatar';
import { CommentMenu } from './CommentMenu';
import { CommentRow } from './CommentRow';
import { useAskBeforeLeaving } from './DiscardDialog';
import { CharactersLeft, LoadFailed } from './FormParts';
import { GifKeyboardDrawer } from './GifKeyboardDrawer';
import { GrowingField } from './GrowingField';
import { SheetGuard } from './Guard';
import { PullToRefresh, RefreshTitle } from './PullToRefresh';
import { SendStatus } from './SendStatus';
import { useBackLayer } from '../utils/backStack';
import { useThreads } from '../utils/commentThreads';
import { useDraft } from '../utils/drafts';
import { gifProvider } from '../utils/gifClient';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { useKeepPlace } from '../utils/useKeepPlace';
import { RefreshControl } from '../utils/useRefresh';
import { SendJob, useSend } from '../utils/useSend';
import { useVoiceRecorder, VoiceRecording } from '../utils/useVoiceRecorder';

export interface NewComment extends Omit<Reply, 'id' | 'timestamp'> {
  /** The very comment being answered. `replyToCommentId` is the one that started the conversation. */
  answersCommentId?: string;
  job: SendJob;
}

interface CommentsSheetProps {
  /** Needed to delete your own comments. */
  postId?: string;
  /** Unsent words are kept under this name, so they are there when the same comments open again. */
  draftKey?: string;
  title?: string;
  authorFirstName: string;
  replies: Reply[];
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
  onClose: () => void;
  onSelectFriend: (friendId: string) => void;
  /** Rejects, or resolves to false, when it was not sent. Nothing that was written is lost then. */
  onAddReply: (comment: NewComment) => void | boolean | Promise<void | boolean>;
  onDeleted?: (commentId: string, commentCount?: number) => void;
  onStartVideoReply?: () => void;
  onShowToast: (msg: string) => void;
}

interface ReplyTarget {
  commentId: string;
  rootCommentId: string;
  displayName: string;
}

/** Longer conversations start folded. */
const SHOWN_ANSWERS = 2;
const TITLE = 'font-display text-[17px] font-bold text-[var(--label-primary)]';
const FOLD_BUTTON =
  'relative after:absolute after:-inset-x-2 after:-top-1.5 after:-bottom-3 inline-flex items-center gap-2 text-[12px] leading-4 font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer';

/**
 * The comments of one post, over 80% of the screen. Answers stay below the comment that started the
 * conversation, friends can be mentioned with @, and a comment is words, a GIF or a recording.
 */
export const CommentsSheet: React.FC<CommentsSheetProps> = ({
  postId,
  draftKey,
  title = 'Comments',
  authorFirstName,
  replies,
  loading = false,
  loadError,
  onRetryLoad,
  refresh,
  showCommentId,
  friendsMap,
  currentUserId,
  allowVideoReply = true,
  onClose,
  onSelectFriend,
  onAddReply,
  onDeleted,
  onStartVideoReply,
  onShowToast,
}) => {
  const dragControls = useDragControls();
  const [draftText, setDraftText] = useDraft(draftKey && `comment:${draftKey}`, '');
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [showGifDrawer, setShowGifDrawer] = useState(false);
  /** A voice comment being sent, or one that could not be sent yet. */
  const [unsentVoice, setUnsentVoice] = useState<VoiceRecording | null>(null);
  const words = useSend();
  const voice = useSend();
  const submitting = words.status.kind === 'sending' || voice.status.kind === 'sending';
  const [menuFor, setMenuFor] = useState<Reply | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const gifsAvailable = gifProvider() !== null;

  const resolvedAuthorId = useMemo(
    () => currentUserId ?? Object.values(friendsMap).find((f) => f.isYou)?.id ?? 'you',
    [currentUserId, friendsMap]
  );

  const visible = useMemo(() => replies.filter((r) => friendsMap[r.authorId]), [replies, friendsMap]);
  const { threads, threadOf } = useThreads(visible);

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
    setGoTo({ id: own.id, mark: false });
  }, [replies, resolvedAuthorId]);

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

  /** Resolves to whether it was sent. If not, everything stays as it was, with a way to try again. */
  const post = (sender: typeof words, content: Partial<Reply>) => {
    const comment = {
      authorId: resolvedAuthorId,
      type: 'text' as const,
      replyToCommentId: replyTarget?.rootCommentId,
      replyToName: replyTarget?.displayName,
      answersCommentId: replyTarget?.commentId,
      ...content,
    };
    return sender.send(comment, async (job) => {
      waitingForOwn.current = true;
      const sent = await onAddReply({ ...comment, job });
      if (sent === false) throw new Error('Your comment was not sent. Please try again.');
      if (!replyTarget) return;
      const thread = threadOf(replyTarget.commentId);
      if (thread) setUnfolded((prev) => ({ ...prev, [thread]: true }));
      setReplyTarget((now) => (now === replyTarget ? null : now)); // unless another one was chosen meanwhile
    });
  };

  const sendVoice = async (recording: VoiceRecording) => {
    setUnsentVoice(recording);
    const sent = await post(voice, {
      type: 'audio',
      audioUrl: recording.audioUrl,
      audioDurationSec: recording.durationSec,
      audioBars: recording.bars,
    });
    if (sent) discardVoice(recording);
  };

  const discardVoice = (recording: VoiceRecording) => {
    URL.revokeObjectURL(recording.audioUrl);
    setUnsentVoice(null);
    voice.forget();
  };

  const recorder = useVoiceRecorder((recording) => void sendVoice(recording), 14);

  useEffect(() => {
    if (recorder.error) onShowToast(recorder.error);
  }, [recorder.error, onShowToast]);

  // Typed words stay behind as a draft; only a voice comment would be gone
  const { leave, question } = useAskBeforeLeaving(
    recorder.recording || unsentVoice !== null,
    "Your voice comment isn't posted yet, and it won't be kept.",
    'Keep it'
  );
  useBackLayer(() => leave(onClose));
  const openProfile = (id: string) =>
    leave(() => {
      onClose();
      onSelectFriend(id);
    });

  const toggleRecord = () => {
    if (submitting || unsentVoice) return;
    if (recorder.recording) {
      recorder.stop();
    } else {
      setShowGifDrawer(false);
      void recorder.start();
    }
  };

  const insertMention = (friend: Friend) => {
    playSoftTap();
    setDraftText((prev) =>
      prev.replace(/(^|\s)@[a-z0-9_]*$/i, (_, before) => `${before}@${friend.handle} `)
    );
    inputRef.current?.focus();
  };

  /** What "Try again" sends once more */
  const [unsentGif, setUnsentGif] = useState<CommentGif | null>(null);

  const tooLong = isTooLong(draftText, TEXT_LIMITS.comment);
  const sendWords = async () => {
    if (!draftText.trim() || tooLong || submitting) return;
    setUnsentGif(null);
    if (!(await post(words, { type: 'text', text: draftText.trim() }))) return;
    // Only what was sent: somebody who types on does not lose those words
    setDraftText((now) => (now.startsWith(draftText) ? now.slice(draftText.length) : now));
    playSoftTap();
  };

  const sendGif = async (gif: CommentGif) => {
    if (submitting) return;
    setUnsentGif(gif);
    if (!(await post(words, { type: 'gif', gif }))) return;
    setUnsentGif(null);
    setShowGifDrawer(false);
  };

  const answer = (comment: Reply, author: Friend) => {
    playSoftTap();
    setReplyTarget({
      commentId: comment.id,
      rootCommentId: comment.replyToCommentId || comment.id,
      displayName: author.isYou ? 'yourself' : author.firstName,
    });
    window.setTimeout(() => inputRef.current?.focus(), 40);
  };

  const rowFor = (comment: Reply, nested: boolean) => (
    <CommentRow
      key={comment.id}
      comment={comment}
      friendsMap={friendsMap}
      nested={nested}
      lit={litId === comment.id}
      onSelectFriend={openProfile}
      onReply={() => answer(comment, friendsMap[comment.authorId])}
      onShowOriginal={showComment}
      onOpenMenu={postId && comment.authorId === resolvedAuthorId ? () => setMenuFor(comment) : undefined}
      onMove={keep}
    />
  );

  const foldRow = (threadId: string, label: string, unfold: boolean) => (
    <div key={`${threadId}-fold`} className="ml-9 pl-3 pb-3.5 border-l border-[var(--separator)] flex">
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
  );

  const hasWords = draftText.trim() !== '';
  const slotButton = 'tap-area w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer';

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => leave(onClose)}
      className="absolute inset-0 z-[55] flex items-end justify-center bg-black/55 backdrop-blur-[3px]"
    >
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
              {(replies.length > 0 || (!loading && !loadError)) && (
                <span className="text-[12px] font-semibold text-[var(--label-tertiary)] tabular-nums">
                  {replies.length}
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
            {replies.length === 0 && loading ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-[var(--label-secondary)]">
                <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
                <p className="text-[13px]">Loading comments…</p>
              </div>
            ) : replies.length === 0 && loadError ? (
              <LoadFailed message={loadError} onRetry={() => onRetryLoad?.()} />
            ) : replies.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
                <p className="text-[15px] font-semibold text-[var(--label-primary)]">
                  No comments yet
                </p>
                <p className="text-[13px] text-[var(--label-secondary)] mt-1">
                  Start the conversation on {authorFirstName === 'your' ? 'your' : `${authorFirstName}'s`} bit.
                </p>
              </div>
            ) : (
              // One flat list, so a comment can come and go without touching the ones around it
              <AnimatePresence initial={false}>
                {threads.flatMap(({ id, comments: [first, ...answers] }) => {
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
          {replies.length > 0 && loadError && !loading && (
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
                onSelectGif={(gif) => void sendGif(gif)}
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
                onClick={() => setReplyTarget(null)}
                aria-label="Cancel reply"
                className="tap-area shrink-0 text-[var(--label-secondary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {recorder.recording && (
            <p className="flex items-center gap-2 px-1 text-[12.5px] font-semibold text-[var(--label-primary)]">
              <span className="w-2 h-2 rounded-full bg-[#c62828] animate-pulse" aria-hidden />
              Recording <span className="tabular-nums">{formatAudioTime(recorder.seconds)}</span>
            </p>
          )}

          {unsentVoice && (
            <div className="flex items-center justify-between gap-2">
              <AudioBubble
                audioUrl={unsentVoice.audioUrl}
                durationSec={unsentVoice.durationSec}
                bars={unsentVoice.bars}
                compact
              />
              {voice.status.kind !== 'sending' && (
                <button
                  type="button"
                  onClick={() => discardVoice(unsentVoice)}
                  aria-label="Discard voice comment"
                  className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
          {unsentVoice && <SendStatus status={voice.status} onRetry={() => void sendVoice(unsentVoice)} />}
          {words.status.kind === 'failed' && (
            <SendStatus
              status={words.status}
              onRetry={() => void (unsentGif ? sendGif(unsentGif) : sendWords())}
            />
          )}

          <CharactersLeft text={draftText} max={TEXT_LIMITS.comment} />

          <form
            data-testid="composer-row"
            onSubmit={(e) => {
              e.preventDefault();
              void sendWords();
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
                aria-label="Open GIF keyboard"
                className={`tap-area h-9 px-2.5 rounded-full text-[11.5px] font-bold flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors ${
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
              onEnter={() => void sendWords()}
              placeholder={replyTarget ? `Reply to ${replyTarget.displayName}…` : 'Add a comment or @mention…'}
            />

            {hasWords && !recorder.recording ? (
              <motion.button
                key="send"
                type="submit"
                whileTap={{ scale: 0.9 }}
                aria-label="Post comment"
                disabled={tooLong}
                className={`${slotButton} bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40`}
              >
                {words.status.kind === 'sending' ? (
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
                onClick={toggleRecord}
                disabled={unsentVoice !== null}
                aria-label={recorder.recording ? 'Stop voice comment' : 'Record voice comment'}
                className={`${slotButton} transition-colors disabled:opacity-40 ${
                  recorder.recording
                    ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                    : 'bg-[var(--bg-secondary)] text-[var(--label-secondary)]'
                }`}
              >
                {recorder.recording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-4 h-4" />}
              </motion.button>
            )}
          </form>
        </div>
      </motion.div>
      {question}
      <AnimatePresence>
        {menuFor && postId && (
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
    </motion.div>
  );
};

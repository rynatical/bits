import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls } from 'framer-motion';
import { Loader2, Mic, Send, Smile, Square, Video, X } from 'lucide-react';
import { CommentGif, Friend, Reply } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { Avatar } from './Avatar';
import { useAskBeforeLeaving } from './DiscardDialog';
import { AutoplayGif, GifKeyboardDrawer } from './GifKeyboardDrawer';
import { useDraft } from '../utils/drafts';
import { gifProvider } from '../utils/gifClient';
import { playSoftTap } from '../utils/sound';
import { useVoiceRecorder, VoiceRecording } from '../utils/useVoiceRecorder';

interface CommentsSheetProps {
  /** Unsent words are kept under this name, so they are there when the same comments open again. */
  draftKey?: string;
  title?: string;
  authorFirstName: string;
  replies: Reply[];
  loading?: boolean;
  friendsMap: Record<string, Friend>;
  currentUserId?: string;
  allowVideoReply?: boolean;
  onClose: () => void;
  onSelectFriend: (friendId: string) => void;
  onAddReply: (reply: Omit<Reply, 'id' | 'timestamp'>) => void | boolean | Promise<void | boolean>;
  onStartVideoReply?: () => void;
  onShowToast: (msg: string) => void;
}

interface ReplyTarget {
  rootCommentId: string;
  displayName: string;
}

/** Highlights @handle mentions inside hidden comment text */
function renderCommentTextWithMentions(
  text: string,
  friendsByHandle: Record<string, Friend>,
  onSelectFriend: (id: string) => void
) {
  const parts = text.split(/(@[a-z0-9_]{2,24})/gi);
  return parts.map((part, idx) => {
    if (part.startsWith('@')) {
      const handle = part.slice(1).toLowerCase();
      const target = friendsByHandle[handle];
      return (
        <button
          key={idx}
          type="button"
          onClick={() => {
            if (target) onSelectFriend(target.id);
          }}
          className="font-semibold text-[var(--warm-accent)] cursor-pointer"
        >
          {part}
        </button>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/**
 * 80%-screen-height hidden Comments Sheet with Instagram-style nested replies:
 * - Lazily loaded only when tapped (instant commentCount shown on feed!)
 * - Replies nest directly underneath their parent comment (1-level clean Instagram threading + View/Hide replies)
 * - Supports @mentioning friends in your circle (with inline autocomplete)
 * - In-app GIPHY/KLIPY GIF Keyboard drawer -> inline autoplaying, non-pausable GIFs (only with a provider key)
 * - Voice replies (NEVER auto-captioned!)
 */
export const CommentsSheet: React.FC<CommentsSheetProps> = ({
  draftKey,
  title = 'Comments',
  authorFirstName,
  replies,
  loading = false,
  friendsMap,
  currentUserId,
  allowVideoReply = true,
  onClose,
  onSelectFriend,
  onAddReply,
  onStartVideoReply,
  onShowToast,
}) => {
  const dragControls = useDragControls();
  const [draftText, setDraftText] = useDraft(draftKey && `comment:${draftKey}`, '');
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [expandedThreads, setExpandedThreads] = useState<Record<string, boolean>>({});
  const [showGifDrawer, setShowGifDrawer] = useState(false);
  /** A voice comment being sent, or one that could not be sent yet. */
  const [unsentVoice, setUnsentVoice] = useState<VoiceRecording | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const gifsAvailable = gifProvider() !== null;

  const resolvedAuthorId = useMemo(
    () => currentUserId ?? Object.values(friendsMap).find((f) => f.isYou)?.id ?? 'you',
    [currentUserId, friendsMap]
  );

  const friendsByHandle = useMemo(() => {
    const map: Record<string, Friend> = {};
    for (const f of Object.values(friendsMap)) {
      if (f.handle) map[f.handle.toLowerCase()] = f;
    }
    return map;
  }, [friendsMap]);

  // Group comments into Instagram-style root comments + nested replies underneath each parent
  const { rootComments, childrenByParent } = useMemo(() => {
    const byId = new Set(replies.map((r) => r.id));
    const roots: Reply[] = [];
    const children: Record<string, Reply[]> = {};

    for (const r of replies) {
      if (r.replyToCommentId && byId.has(r.replyToCommentId)) {
        if (!children[r.replyToCommentId]) children[r.replyToCommentId] = [];
        children[r.replyToCommentId].push(r);
      } else {
        roots.push(r);
      }
    }
    return { rootComments: roots, childrenByParent: children };
  }, [replies]);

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

  const sendVoice = async (voice: VoiceRecording) => {
    setUnsentVoice(voice);
    setSubmitting(true);
    try {
      const res = await onAddReply({
        authorId: resolvedAuthorId,
        type: 'audio',
        replyToCommentId: replyTarget?.rootCommentId,
        replyToName: replyTarget?.displayName,
        audioUrl: voice.audioUrl,
        audioDurationSec: voice.durationSec,
        audioBars: voice.bars,
      });
      if (res !== false) {
        if (replyTarget) {
          setExpandedThreads((prev) => ({ ...prev, [replyTarget.rootCommentId]: true }));
        }
        setReplyTarget(null);
        discardVoice(voice);
        onShowToast('Posted voice comment');
      }
    } catch {
      // Parent displays error toast; the recording stays so it can be sent again
    } finally {
      setSubmitting(false);
    }
  };

  const discardVoice = (voice: VoiceRecording) => {
    URL.revokeObjectURL(voice.audioUrl);
    setUnsentVoice(null);
  };

  const recorder = useVoiceRecorder((voice) => void sendVoice(voice), 14);

  useEffect(() => {
    if (recorder.error) onShowToast(recorder.error);
  }, [recorder.error, onShowToast]);

  // Typed words stay behind as a draft; only a voice comment would be gone
  const { leave, question } = useAskBeforeLeaving(
    recorder.recording || unsentVoice !== null,
    "Your voice comment isn't posted yet, and it won't be kept.",
    'Keep it'
  );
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
      prev.replace(/(?:^|\s)@[a-z0-9_]*$/i, (m) => `${m.startsWith(' ') ? ' ' : ''}@${friend.handle} `)
    );
    inputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftText.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await onAddReply({
        authorId: resolvedAuthorId,
        type: 'text',
        text: draftText.trim(),
        replyToCommentId: replyTarget?.rootCommentId,
        replyToName: replyTarget?.displayName,
      });
      if (res !== false) {
        if (replyTarget) {
          setExpandedThreads((prev) => ({ ...prev, [replyTarget.rootCommentId]: true }));
        }
        setDraftText('');
        setReplyTarget(null);
        playSoftTap();
      }
    } catch {
      // Preserve draft on failure
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectGif = async (gif: CommentGif) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await onAddReply({
        authorId: resolvedAuthorId,
        type: 'gif',
        replyToCommentId: replyTarget?.rootCommentId,
        replyToName: replyTarget?.displayName,
        gif,
      });
      if (res !== false) {
        if (replyTarget) {
          setExpandedThreads((prev) => ({ ...prev, [replyTarget.rootCommentId]: true }));
        }
        setShowGifDrawer(false);
        setReplyTarget(null);
        onShowToast('Sent GIF');
      }
    } catch {
      // Parent reports error
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplyToComment = (comment: Reply, friend: Friend) => {
    playSoftTap();
    // Instagram pattern: replying to a nested reply stays nested under the same root parent comment!
    const rootCommentId = comment.replyToCommentId || comment.id;
    const displayName = friend.isYou ? 'yourself' : friend.firstName;
    setReplyTarget({ rootCommentId, displayName });
    if (!friend.isYou && friend.handle) {
      setDraftText((prev) =>
        prev.includes(`@${friend.handle}`) ? prev : `@${friend.handle} ${prev}`
      );
    }
    window.setTimeout(() => inputRef.current?.focus(), 40);
  };

  const renderCommentRow = (reply: Reply, isNested: boolean) => {
    const rAuthor = friendsMap[reply.authorId];
    if (!rAuthor) return null;
    return (
      <motion.div
        key={reply.id}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-start gap-2.5"
      >
        <Avatar
          friend={rAuthor}
          size={isNested ? 'xs' : 'sm'}
          onClick={() => openProfile(rAuthor.id)}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => openProfile(rAuthor.id)}
              className={`${
                isNested ? 'text-[13px]' : 'text-[13.5px]'
              } font-semibold text-[var(--label-primary)] cursor-pointer`}
            >
              {rAuthor.isYou ? 'You' : rAuthor.firstName}
            </button>
            <span className="text-[11px] text-[var(--label-tertiary)]">{reply.timestamp}</span>
          </div>

          {reply.type === 'text' && reply.text && (
            <p
              className={`${
                isNested ? 'text-[13.5px]' : 'text-[14.5px]'
              } leading-snug text-[var(--label-primary)] mt-0.5 break-words`}
            >
              {renderCommentTextWithMentions(reply.text, friendsByHandle, openProfile)}
            </p>
          )}

          {/* Audio reply — strictly NEVER auto-captioned */}
          {reply.type === 'audio' && (
            <div className="mt-1.5">
              {reply.audioUrl ? (
                <AudioBubble
                  audioUrl={reply.audioUrl}
                  durationSec={reply.audioDurationSec ?? 1}
                  bars={reply.audioBars}
                  compact
                />
              ) : (
                <p className="text-[13px] text-[var(--label-tertiary)]">This recording is not available.</p>
              )}
            </div>
          )}

          {/* Official inline autoplaying, non-pausable GIF */}
          {reply.type === 'gif' && reply.gif && (
            <div className={`mt-1.5 ${isNested ? 'max-w-[175px]' : 'max-w-[210px]'}`}>
              <AutoplayGif gif={reply.gif} className="w-full" />
            </div>
          )}

          <div className="mt-1">
            <button
              type="button"
              onClick={() => handleReplyToComment(reply, rAuthor)}
              className="relative after:absolute after:-inset-x-2 after:-top-1.5 after:-bottom-3 text-[12px] font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer"
            >
              Reply
            </button>
          </div>
        </div>
      </motion.div>
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => leave(onClose)}
      className="absolute inset-0 z-[55] flex items-end justify-center bg-black/55 backdrop-blur-[3px]"
    >
      <motion.div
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
              <h3 className="font-display text-[17px] font-bold text-[var(--label-primary)]">
                {title}
              </h3>
              <span className="text-[12px] font-semibold text-[var(--label-tertiary)] tabular-nums">
                {replies.length}
              </span>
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

        {/* Comments List with Instagram-Style Nested Reply Threads */}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 py-3.5 space-y-4">
          {loading ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-[var(--label-secondary)]">
              <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
              <p className="text-[13px]">Loading comments…</p>
            </div>
          ) : rootComments.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
              <p className="text-[15px] font-semibold text-[var(--label-primary)]">
                No comments yet
              </p>
              <p className="text-[13px] text-[var(--label-secondary)] mt-1">
                Start the conversation on {authorFirstName === 'your' ? 'your' : `${authorFirstName}'s`} bit.
              </p>
            </div>
          ) : (
            rootComments.map((root) => {
              const nested = childrenByParent[root.id] ?? [];
              const autoShowCount = 2;
              const isExpanded = expandedThreads[root.id] ?? nested.length <= autoShowCount;
              const visibleNested = isExpanded ? nested : [];

              return (
                <div key={root.id} className="space-y-2.5">
                  {renderCommentRow(root, false)}

                  {nested.length > 0 && (
                    <div className="ml-9 pl-3 border-l border-[var(--separator)] space-y-3">
                      {!isExpanded ? (
                        <button
                          type="button"
                          onClick={() => {
                            playSoftTap();
                            setExpandedThreads((prev) => ({ ...prev, [root.id]: true }));
                          }}
                          className="relative after:absolute after:-inset-x-2 after:-top-1.5 after:-bottom-3 inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer"
                        >
                          <span className="w-5 h-[1px] bg-[var(--label-tertiary)]/60" />
                          <span>
                            View {nested.length} {nested.length === 1 ? 'reply' : 'replies'}
                          </span>
                        </button>
                      ) : (
                        <>
                          {visibleNested.map((child) => renderCommentRow(child, true))}
                          {nested.length > autoShowCount && (
                            <button
                              type="button"
                              onClick={() => {
                                playSoftTap();
                                setExpandedThreads((prev) => ({ ...prev, [root.id]: false }));
                              }}
                              className="relative after:absolute after:-inset-x-2 after:-top-1.5 after:-bottom-3 inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--label-tertiary)] hover:text-[var(--label-secondary)] cursor-pointer"
                            >
                              <span className="w-5 h-[1px] bg-[var(--label-tertiary)]/50" />
                              <span>Hide replies</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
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
            <GifKeyboardDrawer
              onSelectGif={handleSelectGif}
              onClose={() => setShowGifDrawer(false)}
            />
          )}
        </AnimatePresence>

        {/* Sticky Bottom Composer */}
        <div className="shrink-0 border-t border-[var(--separator)] bg-[var(--bg-card)] px-3.5 pt-2.5 pb-4 safe-bottom space-y-2">
          {replyTarget && (
            <div className="flex items-center justify-between px-2.5 py-1 rounded-[10px] bg-[var(--bg-secondary)] text-[11.5px] text-[var(--label-secondary)]">
              <span>
                Replying to{' '}
                <strong className="text-[var(--label-primary)]">{replyTarget.displayName}</strong>
              </span>
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                aria-label="Cancel reply"
                className="tap-area text-[var(--label-tertiary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {unsentVoice && (
            <div className="flex items-center justify-between gap-2">
              <AudioBubble
                audioUrl={unsentVoice.audioUrl}
                durationSec={unsentVoice.durationSec}
                bars={unsentVoice.bars}
                compact
              />
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--warm-accent)]" />
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void sendVoice(unsentVoice)}
                    className="tap-area h-8 px-3 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
                  >
                    Try again
                  </button>
                  <button
                    type="button"
                    onClick={() => discardVoice(unsentVoice)}
                    aria-label="Discard voice comment"
                    className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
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

            <input
              ref={inputRef}
              type="text"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={
                replyTarget
                  ? `Reply to ${replyTarget.displayName}…`
                  : 'Add a comment or @mention…'
              }
              className="flex-1 min-w-0 h-9 rounded-full bg-[var(--bg-secondary)] px-3.5 text-[16px] leading-none text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
            />

            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={toggleRecord}
              aria-label={recorder.recording ? 'Stop voice comment' : 'Record voice comment'}
              className={`tap-area h-9 rounded-full flex items-center justify-center gap-1 text-[12px] font-semibold cursor-pointer shrink-0 transition-colors ${
                recorder.recording
                  ? 'px-3 bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                  : 'w-9 bg-[var(--bg-secondary)] text-[var(--label-secondary)]'
              }`}
            >
              {recorder.recording ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  <span className="tabular-nums">{formatAudioTime(recorder.seconds)}</span>
                </>
              ) : (
                <Mic className="w-4 h-4" />
              )}
            </motion.button>

            {draftText.trim() && (
              <motion.button
                type="submit"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                whileTap={{ scale: 0.9 }}
                aria-label="Post comment"
                className="tap-area w-9 h-9 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
              </motion.button>
            )}
          </form>
        </div>
      </motion.div>
      {question}
    </motion.div>
  );
};

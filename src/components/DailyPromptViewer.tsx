import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Loader2,
  MoreHorizontal,
  Play,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { DailyPrompt, Friend, PromptResponse } from '../types';
import { Avatar } from './Avatar';
import { FullScreenMedia, StoppedVideoButton } from './FullScreenMedia';
import { SheetGuard } from './Guard';
import { MediaLightbox } from './MediaLightbox';
import { PromptMenu } from './PromptMenu';
import { PullToRefresh, RefreshTitle } from './PullToRefresh';
import { SaveButton } from './SaveButton';
import { useOverlayFocus } from './Sheet';
import { useBackLayer } from '../utils/backStack';
import { listNames } from '../utils/listNames';
import { playSoftTap } from '../utils/sound';
import { useBitVideo } from '../utils/useBitVideo';
import { useRefresh } from '../utils/useRefresh';

const MISSED_TEXT =
  'You missed the 10 minutes, so you can look and reply with a photo or video, but not answer.';

interface DailyPromptViewerProps {
  prompt: DailyPrompt;
  initialIndex: number;
  /** Opens this photo or video reply to the first answer shown, as from a notification. */
  initialReplyId?: string;
  friendsMap: Record<string, Friend>;
  hasUserAnswered: boolean;
  expiresAt: number;
  /** The camera is open on top, so nothing here may play. */
  covered?: boolean;
  onClose: () => void;
  onSelectFriend: (friendId: string) => void;
  onOpenPromptAnswer: () => void;
  onOpenVisualReply: (response: PromptResponse, authorFirstName: string) => void;
  /** Your own answer or reply is deleted on the server. */
  onDeleted?: (id: string, kind: 'answer' | 'reply') => void;
  onRefresh?: () => Promise<unknown>;
  onShowToast: (message: string) => void;
}

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const VIDEO_FILE_RE = /\.(?:mp4|mov|webm)(?:\?|$)/i;

/** A prompt without a poster frame carries the video file itself as its mediaUrl. */
function promptMedia(item: { mediaType: 'photo' | 'video'; mediaUrl: string; videoUrl?: string }) {
  const mediaIsVideo = VIDEO_FILE_RE.test(item.mediaUrl);
  return {
    photoUrl: mediaIsVideo ? undefined : item.mediaUrl,
    videoUrl:
      item.mediaType === 'video' ? item.videoUrl ?? (mediaIsVideo ? item.mediaUrl : undefined) : undefined,
  };
}

/** One answer on the stage, playing by the same rules as the feed. It opens by a tap, so it may start with sound. */
const PromptAnswerMedia: React.FC<{
  response: PromptResponse;
  active: boolean;
  onProgress: (progress: number) => void;
}> = ({ response, active, onProgress }) => {
  const isPresent = useIsPresent();
  const { photoUrl, videoUrl } = promptMedia(response);
  const video = useBitVideo({
    src: videoUrl,
    posterUrl: photoUrl,
    active: isPresent,
    covered: !active,
    soundByDefault: true,
    durationSec: response.durationSec,
  });

  useEffect(() => {
    if (isPresent && videoUrl) onProgress(video.progress);
  }, [isPresent, videoUrl, video.progress, onProgress]);

  return (
    <>
      <FullScreenMedia photoUrl={photoUrl} alt="Daily prompt moment" video={video} />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center [&>*]:pointer-events-auto">
        <StoppedVideoButton video={video} />
      </div>
      {videoUrl && !video.failed && (
        <button
          type="button"
          onClick={() => {
            playSoftTap();
            video.toggleSound();
          }}
          aria-label={video.soundOn ? 'Turn sound off' : 'Turn sound on'}
          className="absolute bottom-3 right-3.5 z-10 flex items-center gap-1.5 h-8 px-3 rounded-full bg-black/55 backdrop-blur-md text-white text-[11.5px] font-medium cursor-pointer"
        >
          {video.soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          <span>{video.soundOn ? 'Sound on' : 'Sound off'}</span>
        </button>
      )}
    </>
  );
};

const ROUND_BUTTON =
  'tap-area w-8 h-8 rounded-full bg-white/15 backdrop-blur-md text-white flex items-center justify-center cursor-pointer';

const MenuButton: React.FC<{ label: string; onClick: () => void }> = ({ label, onClick }) => (
  <motion.button
    type="button"
    whileTap={{ scale: 0.9 }}
    onClick={() => {
      playSoftTap();
      onClick();
    }}
    aria-label={label}
    className={ROUND_BUTTON}
  >
    <MoreHorizontal className="w-4 h-4" />
  </motion.button>
);

/**
 * Pure In-The-Moment Daily Prompt Viewer:
 * - Zero notes/captions, zero text comments
 * - Replies are strictly Photo or Video only (ephemeral — deleted at next prompt, never shown on your profile!)
 * - Once the 10 minutes are over nobody can answer any more; everyone can look and reply
 */
export const DailyPromptViewer: React.FC<DailyPromptViewerProps> = ({
  prompt,
  initialIndex,
  initialReplyId,
  friendsMap,
  hasUserAnswered,
  expiresAt,
  covered = false,
  onClose,
  onSelectFriend,
  onOpenPromptAnswer,
  onOpenVisualReply,
  onDeleted,
  onRefresh,
  onShowToast,
}) => {
  const [shown, setShown] = useState<{ promptId: string; id?: string; authorId?: string }>({
    promptId: prompt.id,
    id: prompt.responses[initialIndex]?.id,
  });
  const shownId = shown.promptId === prompt.id ? shown.id : undefined;
  const [direction, setDirection] = useState(0);
  const [videoProgress, setVideoProgress] = useState(0);
  const [inspectedId, setInspectedId] = useState(initialReplyId);
  const [menuFor, setMenuFor] = useState<{ kind: 'answer' | 'reply'; id: string } | null>(null);
  const refresh = useRefresh(async () => onRefresh?.());
  const stageRef = useRef<HTMLDivElement>(null);
  useBackLayer(onClose, { path: '/prompt' });
  const box = useOverlayFocus(() => (inspectedId ? setInspectedId(undefined) : onClose()));
  // Local 1Hz live countdown strictly while modal is mounted (fixes M-P2-5!)
  const [secondsRemaining, setSecondsRemaining] = useState(() =>
    Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  );

  useEffect(() => {
    const sync = () => setSecondsRemaining(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
    sync();
    if (expiresAt <= Date.now()) return;
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  const windowOpen = secondsRemaining > 0;
  const isLocked = prompt.locked;
  const answered = prompt.answeredBy.flatMap((id) => friendsMap[id]?.firstName ?? []);
  const missedIt = !windowOpen && !hasUserAnswered;
  // By id, not by place: a friend's new answer comes in front of the one being looked at
  const place = prompt.responses.findIndex((r) => r.id === shownId);
  const index = Math.max(place, 0);
  /** The answer being looked at was deleted, or its author left the circle. Nobody is taken to another one without a word. */
  const isGone = !isLocked && shownId !== undefined && place === -1;
  const current = isGone ? undefined : prompt.responses[index];
  const author = current ? friendsMap[current.authorId] : undefined;

  // Gone as soon as its answer is, or the reply itself
  const inspectingVisualReply = current?.visualReplies.find((r) => r.id === inspectedId);

  useEffect(() => {
    if (!isLocked && !isGone) setShown({ promptId: prompt.id, id: current?.id, authorId: current?.authorId });
  }, [current?.id, current?.authorId, isGone, isLocked, prompt.id]);

  const seenReplyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (inspectingVisualReply) seenReplyRef.current = inspectingVisualReply.id;
    else if (inspectedId && inspectedId === seenReplyRef.current) {
      setInspectedId(undefined);
      if (current) onShowToast('This reply was deleted');
    }
  }, [current, inspectedId, inspectingVisualReply, onShowToast]);

  // Fixes C-P2-2: NEVER deadlock returning null when responses is empty (fresh server / newly triggered prompt!)
  const hasVisibleResponse = !isLocked && Boolean(current && author);

  const goTo = (nextIndex: number) => {
    if (isLocked) return;
    if (nextIndex < 0 || nextIndex >= prompt.responses.length) return;
    setDirection(nextIndex > index ? 1 : -1);
    setInspectedId(undefined);
    setShown({ promptId: prompt.id, id: prompt.responses[nextIndex].id });
    playSoftTap();
  };

  const currentMedia = current ? promptMedia(current) : undefined;
  const inspectedReply = inspectingVisualReply ? promptMedia(inspectingVisualReply) : undefined;
  const inspectedAuthor = inspectingVisualReply ? friendsMap[inspectingVisualReply.authorId] : undefined;

  return (
    <motion.div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Daily Prompt"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 400, damping: 34 }}
      className="absolute inset-0 z-50 bg-[#1b1a17] flex flex-col overflow-hidden outline-none"
    >
      {/* Top Progress + Prominent Prompt Headline + Author Row */}
      <div className="relative z-20 pt-3 px-3.5 pb-3 bg-gradient-to-b from-black/88 via-black/58 to-transparent safe-top space-y-2.5">
        {hasVisibleResponse && (
          <div className="flex items-center gap-1.5">
            {prompt.responses.map((r, i) => (
              <button
                key={r.id}
                type="button"
                onClick={() => goTo(i)}
                aria-label={`View answer ${i + 1}`}
                className="relative after:absolute after:-inset-y-3 after:inset-x-0 h-[3px] flex-1 rounded-full bg-white/25 cursor-pointer"
              >
                <motion.div
                  className="h-full bg-white rounded-full"
                  initial={false}
                  animate={{
                    width:
                      i < index
                        ? '100%'
                        : i === index
                          ? currentMedia?.videoUrl
                            ? `${videoProgress * 100}%`
                            : '100%'
                          : '0%',
                  }}
                  transition={{ duration: 0.2 }}
                />
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {!isLocked && author && (
              <Avatar
                friend={author}
                size="sm"
                ring
                onClick={() => {
                  onClose();
                  onSelectFriend(author.id);
                }}
              />
            )}
            <div className="min-w-0 flex items-center gap-1.5">
              {isLocked ? (
                <span className="text-[12px] font-semibold text-[var(--warm-accent-dark)] tabular-nums inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  {formatCountdown(secondsRemaining)} left
                </span>
              ) : author && current ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSelectFriend(author.id);
                    }}
                    className="text-[14px] font-semibold text-white truncate cursor-pointer"
                  >
                    {author.isYou ? 'You' : author.name}
                  </button>
                  <span className="text-[11.5px] text-white/65 shrink-0">{current.timestamp}</span>
                </>
              ) : (
                <span className="text-[12.5px] font-semibold text-white/80">Daily Prompt</span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {!isLocked && current && author?.isYou && (
              <>
                <SaveButton
                  url={current.videoUrl ?? current.mediaUrl}
                  kind={current.mediaType}
                  onShowToast={onShowToast}
                  label="Save a copy"
                  iconClass="w-4 h-4"
                  className={ROUND_BUTTON}
                />
                <MenuButton label="Answer options" onClick={() => setMenuFor({ kind: 'answer', id: current.id })} />
              </>
            )}
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={onClose}
              aria-label="Close prompt viewer"
              className={ROUND_BUTTON}
            >
              <X className="w-4 h-4" />
            </motion.button>
          </div>
        </div>

        {/* Large, unmistakable prompt banner while scrolling through answers */}
        {!isLocked && (
          <div className="rounded-[18px] bg-black/48 backdrop-blur-xl border border-white/14 px-3.5 py-2.5 text-center shadow-md">
            <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--warm-accent-dark)] mb-0.5">
              Today&apos;s Prompt
            </p>
            <RefreshTitle
              refresh={refresh}
              className="font-display text-[19px] font-bold leading-[1.22] tracking-[-0.015em] text-white"
            >
              {prompt.question}
            </RefreshTitle>
          </div>
        )}
      </div>

      {/* Main Photo/Video Stage */}
      <div
        ref={stageRef}
        className="relative flex-1 overflow-hidden flex items-center justify-center protected-media"
      >
        <PullToRefresh refresh={refresh} scrollRef={stageRef} top="0px" />
        {hasVisibleResponse && current ? (
          <AnimatePresence mode="popLayout" initial={false} custom={direction}>
            <motion.div
              key={current.id}
              custom={direction}
              initial={{ opacity: 0, x: direction >= 0 ? 48 : -48, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: direction >= 0 ? -48 : 48, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 380, damping: 32 }}
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.18}
              onDragEnd={(_, info) => {
                if (info.offset.x < -55) goTo(index + 1);
                else if (info.offset.x > 55) goTo(index - 1);
              }}
              className="absolute inset-0"
            >
              <PromptAnswerMedia
                response={current}
                active={!covered && !inspectingVisualReply}
                onProgress={setVideoProgress}
              />
            </motion.div>
          </AnimatePresence>
        ) : isGone ? (
          <div
            role="status"
            className="relative z-20 mx-6 rounded-[28px] bg-[#24221e]/92 border border-white/15 p-6 text-center text-white max-w-[320px] space-y-2.5"
          >
            <Trash2 className="w-6 h-6 text-white/70 mx-auto" />
            <h3 className="font-display text-[19px] font-bold">
              {shown.authorId && !friendsMap[shown.authorId]
                ? "This answer isn't available any more"
                : 'This answer was deleted'}
            </h3>
            <p className="text-[13px] text-white/70 leading-relaxed">The replies to it are gone too.</p>
            {prompt.responses.length > 0 && (
              <button
                type="button"
                onClick={() => goTo(0)}
                className="w-full h-11 rounded-full bg-white text-[#141413] text-[14.5px] font-semibold cursor-pointer"
              >
                See the other answers
              </button>
            )}
          </div>
        ) : (
          !isLocked && (
            <div className="relative z-20 mx-6 rounded-[28px] bg-[#24221e]/92 border border-white/15 p-6 text-center text-white max-w-[320px] space-y-2.5">
              <Eye className="w-6 h-6 text-[var(--warm-accent-dark)] mx-auto" />
              <h3 className="font-display text-[19px] font-bold">No answers</h3>
              <p className="text-[13px] text-white/70 leading-relaxed">
                No one in your circle answered this prompt in time.
              </p>
              {missedIt && <p className="text-[13px] text-white/70 leading-relaxed">{MISSED_TEXT}</p>}
            </div>
          )
        )}

        {/* Active 10-Min Window: Full-Stage Center-Focused Prompt Hero */}
        {isLocked && (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="relative z-20 w-full h-full px-7 pb-10 flex flex-col items-center justify-center text-center text-white"
          >
            {/* Subtle warm sage ambient glow directly behind the centered prompt */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute w-[320px] h-[320px] rounded-full bg-[var(--warm-accent)]/14 blur-[90px]"
            />

            <div className="relative z-10 w-full max-w-[340px] flex flex-col items-center">
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--warm-accent)]/18 border border-[var(--warm-accent)]/28 text-[12px] font-bold text-[var(--warm-accent-dark)] mb-5 tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                {windowOpen ? `${formatCountdown(secondsRemaining)} remaining` : 'The 10 minutes are up'}
              </div>

              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/55 mb-3">
                Today&apos;s Prompt
              </p>

              <RefreshTitle
                refresh={refresh}
                className="font-display text-[32px] font-bold leading-[1.14] tracking-[-0.028em] text-[#f2ede3]"
              >
                {prompt.question}
              </RefreshTitle>

              {answered.length > 0 && (
                <p className="text-[14px] font-semibold text-[var(--warm-accent-dark)] leading-relaxed mt-5">
                  {`${listNames(answered)} ${answered.length === 1 ? 'has' : 'have'} answered.`}
                </p>
              )}

              {windowOpen ? (
                <>
                  <p className="text-[13.5px] text-white/68 leading-relaxed mt-3 max-w-[290px]">
                    Answer this prompt with a live photo or video. Won&apos;t show up on your profile.
                  </p>
                  {answered.length > 0 && (
                    <p className="text-[12.5px] text-white/55 leading-relaxed mt-1.5 max-w-[280px]">
                      Answers unlock as soon as you share yours, or when the timer ends.
                    </p>
                  )}
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => {
                      playSoftTap();
                      onClose();
                      onOpenPromptAnswer();
                    }}
                    className="mt-8 w-full h-13 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[15.5px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-lg"
                  >
                    <Camera className="w-4.5 h-4.5" />
                    Capture Now
                  </motion.button>
                </>
              ) : (
                <p className="text-[13.5px] text-white/75 mt-5 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Opening the answers…
                </p>
              )}
            </div>
          </motion.div>
        )}

        {/* Navigation Arrows */}
        {!isLocked && index > 0 && (
          <button
            type="button"
            onClick={() => goTo(index - 1)}
            aria-label="Previous answer"
            className="tap-area absolute left-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/32 backdrop-blur-md text-white/90 flex items-center justify-center cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        {!isLocked && !isGone && index < prompt.responses.length - 1 && (
          <button
            type="button"
            onClick={() => goTo(index + 1)}
            aria-label="Next answer"
            className="tap-area absolute right-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/32 backdrop-blur-md text-white/90 flex items-center justify-center cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Bottom Ephemeral Photo/Video Replies Tray (ZERO text notes or text comments!) */}
      {!isLocked && hasVisibleResponse && current && author && (
        <div className="relative z-20 bg-gradient-to-t from-black via-black/92 to-black/60 px-4 pt-3 pb-5 safe-bottom space-y-3">
          {missedIt && <p className="text-[12.5px] leading-snug text-white/75">{MISSED_TEXT}</p>}

          {/* Visual Photo/Video Replies Strip */}
          {current.visualReplies.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-white/50 flex items-center gap-1">
                Replies ({current.visualReplies.length}) · Deleted when the next prompt drops
              </p>
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                {current.visualReplies.map((vr) => {
                  const vrAuthor = friendsMap[vr.authorId];
                  if (!vrAuthor) return null;
                  return (
                    <motion.button
                      key={vr.id}
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      onClick={() => {
                        playSoftTap();
                        setInspectedId(vr.id);
                      }}
                      className="relative shrink-0 w-14 h-18 rounded-[12px] overflow-hidden border border-white/25 cursor-pointer"
                    >
                      <img
                        src={vr.mediaUrl}
                        alt={vrAuthor.isYou ? 'Your reply' : `Reply from ${vrAuthor.firstName}`}
                        className="w-full h-full object-cover"
                      />
                      {vr.mediaType === 'video' && (
                        <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-black/60 text-white flex items-center justify-center">
                          <Play className="w-2.5 h-2.5 fill-current" />
                        </span>
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1 py-0.5">
                        <span className="text-[9.5px] font-semibold text-white truncate block">
                          {vrAuthor.isYou ? 'You' : vrAuthor.firstName}
                        </span>
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => {
                playSoftTap();
                onOpenVisualReply(current, author.isYou ? 'your bit' : author.firstName);
              }}
              className="h-10 px-4 rounded-full bg-white text-[#141413] text-[13px] font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Reply with Photo / Video</span>
            </motion.button>

            <span className="text-[11.5px] text-white/55 tabular-nums">
              {index + 1} / {prompt.responses.length}
            </span>
          </div>
        </div>
      )}

      {/* Full-Screen Visual Reply Inspector */}
      <AnimatePresence>
        {inspectingVisualReply && inspectedReply && (
          <SheetGuard key={inspectingVisualReply.id} onClose={() => setInspectedId(undefined)}>
            <MediaLightbox
              photoUrl={inspectedReply.photoUrl}
              videoUrl={inspectedReply.videoUrl}
              alt="Reply"
              soundByDefault
              onClose={() => setInspectedId(undefined)}
              header={
                <>
                  <div className="flex items-center gap-2 min-w-0">
                    {inspectedAuthor && <Avatar friend={inspectedAuthor} size="xs" />}
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-white truncate">
                        {inspectedAuthor?.isYou
                          ? 'Your reply'
                          : `${inspectedAuthor?.firstName}'s reply`}
                      </p>
                      <p className="text-[11px] text-white/70">{inspectingVisualReply.timestamp}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    {inspectedAuthor?.isYou && (
                      <>
                        <SaveButton
                          url={inspectedReply.videoUrl ?? inspectingVisualReply.mediaUrl}
                          kind={inspectingVisualReply.mediaType}
                          onShowToast={onShowToast}
                          label="Save a copy of your reply"
                          iconClass="w-4 h-4"
                          className={ROUND_BUTTON}
                        />
                        <MenuButton
                          label="Reply options"
                          onClick={() => setMenuFor({ kind: 'reply', id: inspectingVisualReply.id })}
                        />
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setInspectedId(undefined)}
                      aria-label="Close reply"
                      className="tap-area w-8 h-8 rounded-full media-glass-btn text-white flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </>
              }
              footer={
                <p className="text-[11.5px] text-white/70 text-center">
                  Won&apos;t appear on anyone&apos;s profile · Deleted when the next prompt drops
                </p>
              }
            />
          </SheetGuard>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {menuFor && (
          <SheetGuard key={menuFor.id} onClose={() => setMenuFor(null)}>
            <PromptMenu
              item={menuFor.kind === 'answer' ? { kind: 'answer', id: menuFor.id, timeLeft: windowOpen } : { kind: 'reply', id: menuFor.id }}
              onClose={() => setMenuFor(null)}
              onDeleted={(id) => {
                // Your own doing needs no explanation
                if (menuFor.kind === 'answer') setShown({ promptId: prompt.id });
                else setInspectedId(undefined);
                onDeleted?.(id, menuFor.kind);
              }}
            />
          </SheetGuard>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

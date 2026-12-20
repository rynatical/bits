import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  Flame,
  Lock,
  Play,
  Shield,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { DailyPrompt, Friend, PromptResponse, PromptVisualReply } from '../types';
import { Avatar } from './Avatar';
import { playSoftTap } from '../utils/sound';

interface DailyPromptViewerProps {
  prompt: DailyPrompt;
  initialIndex: number;
  friendsMap: Record<string, Friend>;
  hasUserAnswered: boolean;
  expiresAt: number;
  onClose: () => void;
  onSelectFriend: (friendId: string) => void;
  onOpenPromptAnswer: () => void;
  onOpenVisualReply: (response: PromptResponse, authorFirstName: string) => void;
  onShowToast: (message: string) => void;
}

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Pure In-The-Moment Daily Prompt Viewer:
 * - Zero notes/captions, zero text comments
 * - Replies are strictly Photo or Video only (ephemeral — deleted at next prompt, never shown on your profile!)
 * - Once 10m window expires: strictly "See answers" (no late posting)
 */
export const DailyPromptViewer: React.FC<DailyPromptViewerProps> = ({
  prompt,
  initialIndex,
  friendsMap,
  hasUserAnswered,
  expiresAt,
  onClose,
  onSelectFriend,
  onOpenPromptAnswer,
  onOpenVisualReply,
  onShowToast,
}) => {
  const [index, setIndex] = useState(
    Math.min(Math.max(initialIndex, 0), Math.max(prompt.responses.length - 1, 0))
  );
  const [direction, setDirection] = useState(0);
  const [muted, setMuted] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [inspectingVisualReply, setInspectingVisualReply] = useState<PromptVisualReply | null>(
    null
  );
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
  const isLocked = windowOpen && !hasUserAnswered;
  const current = prompt.responses[index];
  const author = current ? friendsMap[current.authorId] : undefined;

  useEffect(() => {
    setVideoProgress(0);
    setInspectingVisualReply(null);
    if (!current || current.mediaType !== 'video' || isLocked) return;
    const totalMs = (current.durationSec ?? 10) * 1000;
    const stepMs = 100;
    const id = window.setInterval(() => {
      setVideoProgress((p) => (p + stepMs / totalMs >= 1 ? 0 : p + stepMs / totalMs));
    }, stepMs);
    return () => window.clearInterval(id);
  }, [current?.id, isLocked]);

  // Fixes C-P2-2: NEVER deadlock returning null when responses is empty (fresh server / newly triggered prompt!)
  const hasVisibleResponse = Boolean(current && author);

  const goTo = (nextIndex: number) => {
    if (isLocked) return;
    if (nextIndex < 0 || nextIndex >= prompt.responses.length) return;
    setDirection(nextIndex > index ? 1 : -1);
    setIndex(nextIndex);
    playSoftTap();
  };

  const handleSaveTap = () => {
    if (!current || !author) return;
    if (author.isYou) {
      const a = document.createElement('a');
      const isVid = current.mediaType === 'video' && Boolean(current.videoUrl);
      a.href = isVid ? current.videoUrl! : current.mediaUrl;
      a.download = isVid ? `bits-prompt-${current.id}.mp4` : `bits-prompt-${current.id}.jpg`;
      a.click();
      onShowToast(isVid ? 'Saved your original video' : 'Saved your original photo');
    } else {
      onShowToast(`Protected · Only ${author.firstName} can save or screenshot this`);
    }
  };

  const activeVideoSrc = current?.videoUrl;
  const activePhotoSrc = current?.mediaUrl;
  const photoIsActuallyVideo = Boolean(
    activePhotoSrc && /\.(?:mp4|mov|webm)(?:\?|$)/i.test(activePhotoSrc)
  );

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 400, damping: 34 }}
      className="absolute inset-0 z-50 bg-[#0b0b0a] flex flex-col overflow-hidden"
    >
      {/* Top Progress + Revealed Prompt */}
      <div className="relative z-20 pt-3 px-3.5 pb-2 bg-gradient-to-b from-black/82 via-black/40 to-transparent safe-top">
        {!isLocked && hasVisibleResponse && (
          <div className="flex items-center gap-1.5 mb-3">
            {prompt.responses.map((r, i) => (
              <button
                key={r.id}
                type="button"
                onClick={() => goTo(i)}
                aria-label={`View answer ${i + 1}`}
                className="h-[3px] flex-1 rounded-full bg-white/25 overflow-hidden cursor-pointer"
              >
                <motion.div
                  className="h-full bg-white rounded-full"
                  initial={false}
                  animate={{
                    width:
                      i < index
                        ? '100%'
                        : i === index
                          ? current!.mediaType === 'video'
                            ? `${Math.max(8, videoProgress * 100)}%`
                            : '100%'
                          : '0%',
                  }}
                  transition={{ duration: 0.2 }}
                />
              </button>
            ))}
          </div>
        )}

        <div className="flex items-start justify-between gap-2">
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
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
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
                    <span className="text-[11.5px] text-white/65">{current.timestamp}</span>
                  </>
                ) : (
                  <span className="text-[12.5px] font-semibold text-white/80">Daily Prompt</span>
                )}
              </div>
              <p className="text-[12px] leading-snug text-white/85 mt-0.5">{prompt.question}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!isLocked && author && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={handleSaveTap}
                className="w-8 h-8 rounded-full bg-white/15 backdrop-blur-md text-white flex items-center justify-center cursor-pointer"
              >
                {author.isYou ? <Download className="w-4 h-4" /> : <Shield className="w-4 h-4" />}
              </motion.button>
            )}
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={onClose}
              aria-label="Close prompt viewer"
              className="w-8 h-8 rounded-full bg-white/15 backdrop-blur-md text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </motion.button>
          </div>
        </div>
      </div>

      {/* Main Photo/Video Stage */}
      <div className="relative flex-1 overflow-hidden flex items-center justify-center protected-media">
        {hasVisibleResponse && current ? (
          <AnimatePresence mode="popLayout" initial={false} custom={direction}>
            <motion.div
              key={current.id}
              custom={direction}
              initial={{ opacity: 0, x: direction >= 0 ? 48 : -48, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: direction >= 0 ? -48 : 48, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 380, damping: 32 }}
              drag={isLocked ? false : 'x'}
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.18}
              onDragEnd={(_, info) => {
                if (info.offset.x < -55) goTo(index + 1);
                else if (info.offset.x > 55) goTo(index - 1);
              }}
              className="absolute inset-0"
            >
              {!isLocked && current.mediaType === 'video' && (activeVideoSrc || photoIsActuallyVideo) ? (
                <video
                  key={activeVideoSrc || activePhotoSrc}
                  src={activeVideoSrc || activePhotoSrc}
                  poster={photoIsActuallyVideo ? undefined : activePhotoSrc}
                  playsInline
                  loop
                  autoPlay
                  muted={muted}
                  className="w-full h-full object-cover"
                />
              ) : activePhotoSrc && !photoIsActuallyVideo ? (
                <img
                  src={activePhotoSrc}
                  alt="Daily prompt moment"
                  draggable={false}
                  className={`w-full h-full object-cover transition-all duration-500 ${
                    isLocked ? 'blur-2xl scale-110 brightness-45' : ''
                  } ${!isLocked && current.mediaType === 'video' ? 'animate-video-motion' : ''}`}
                />
              ) : (
                <div className="w-full h-full bg-[#111113]" />
              )}
            </motion.div>
          </AnimatePresence>
        ) : (
          !isLocked && (
            <div className="relative z-20 mx-6 rounded-[28px] bg-[#161614]/90 border border-white/15 p-6 text-center text-white max-w-[320px] space-y-2.5">
              <Eye className="w-6 h-6 text-[var(--warm-accent-dark)] mx-auto" />
              <h3 className="font-display text-[19px] font-bold">No answers yet</h3>
              <p className="text-[13px] text-white/70 leading-relaxed">
                Nobody in your circle captured a moment for today&apos;s prompt yet.
              </p>
            </div>
          )
        )}

        {/* Active 10-Min Window Lock Card */}
        {isLocked && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="relative z-20 mx-5 rounded-[28px] bg-[#161614]/86 backdrop-blur-2xl border border-white/15 p-6 text-center text-white max-w-[330px] shadow-2xl"
          >
            <div className="w-12 h-12 rounded-full bg-[var(--warm-accent)]/20 text-[var(--warm-accent-dark)] flex items-center justify-center mx-auto mb-3">
              <Lock className="w-5 h-5" />
            </div>

            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-[11.5px] font-semibold text-[var(--warm-accent-dark)] mb-3 tabular-nums">
              <Clock className="w-3.5 h-3.5" />
              {formatCountdown(secondsRemaining)} remaining
            </div>

            <p className="text-[11px] uppercase tracking-[0.08em] text-white/55 mb-1">
              Today&apos;s Prompt
            </p>
            <h3 className="font-display text-[22px] font-bold leading-snug">
              {prompt.question}
            </h3>

            <p className="text-[13px] text-white/75 leading-relaxed mt-2.5">
              Snap a live photo or video right now — no notes, no edits, no late posts. Won&apos;t
              show up on your profile.
            </p>

            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={() => {
                playSoftTap();
                onClose();
                onOpenPromptAnswer();
              }}
              className="mt-5 w-full h-11 rounded-full bg-white text-[#141413] text-[14.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
            >
              <Camera className="w-4 h-4" />
              Capture Now
            </motion.button>
          </motion.div>
        )}

        {/* Navigation Arrows */}
        {!isLocked && index > 0 && (
          <button
            type="button"
            onClick={() => goTo(index - 1)}
            aria-label="Previous answer"
            className="absolute left-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/32 backdrop-blur-md text-white/90 flex items-center justify-center cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        {!isLocked && index < prompt.responses.length - 1 && (
          <button
            type="button"
            onClick={() => goTo(index + 1)}
            aria-label="Next answer"
            className="absolute right-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/32 backdrop-blur-md text-white/90 flex items-center justify-center cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}

        {!isLocked && hasVisibleResponse && current && current.mediaType === 'video' && (
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="absolute bottom-3 right-3.5 z-10 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] font-medium cursor-pointer"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            <span>0:{String(current.durationSec ?? 10).padStart(2, '0')} Video</span>
          </button>
        )}
      </div>

      {/* Bottom Ephemeral Photo/Video Replies Tray (ZERO text notes or text comments!) */}
      {!isLocked && hasVisibleResponse && current && author && (
        <div className="relative z-20 bg-gradient-to-t from-black via-black/92 to-black/60 px-4 pt-3 pb-5 safe-bottom space-y-3">
          {!windowOpen && !hasUserAnswered && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/12 text-[11px] font-medium text-white/80">
              <Eye className="w-3 h-3" />
              Window ended · Seeing answers only
            </div>
          )}

          {/* Visual Photo/Video Replies Strip */}
          {current.visualReplies.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-white/50 flex items-center gap-1">
                <Flame className="w-3 h-3 text-[var(--warm-accent-dark)]" />
                Visual Replies ({current.visualReplies.length}) · Delete at next prompt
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
                        setInspectingVisualReply(vr);
                      }}
                      className="relative shrink-0 w-14 h-18 rounded-[12px] overflow-hidden border border-white/25 cursor-pointer"
                    >
                      <img
                        src={vr.mediaUrl}
                        alt={`Reply from ${vrAuthor.firstName}`}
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
        {inspectingVisualReply && (
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94 }}
            onClick={() => setInspectingVisualReply(null)}
            className="absolute inset-0 z-40 bg-black/94 backdrop-blur-xl p-4 flex flex-col justify-between"
          >
            <div className="flex items-center justify-between safe-top pt-2">
              <div className="flex items-center gap-2">
                {friendsMap[inspectingVisualReply.authorId] && (
                  <Avatar friend={friendsMap[inspectingVisualReply.authorId]} size="xs" />
                )}
                <div>
                  <p className="text-[13.5px] font-semibold text-white">
                    {friendsMap[inspectingVisualReply.authorId]?.isYou
                      ? 'Your visual reply'
                      : `${friendsMap[inspectingVisualReply.authorId]?.firstName}'s visual reply`}
                  </p>
                  <p className="text-[11px] text-white/55">
                    {inspectingVisualReply.timestamp} · Deletes at next prompt
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setInspectingVisualReply(null)}
                className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="relative my-auto rounded-[24px] overflow-hidden max-h-[72%] protected-media"
            >
              {inspectingVisualReply.mediaType === 'video' && inspectingVisualReply.videoUrl ? (
                <video
                  src={inspectingVisualReply.videoUrl}
                  playsInline
                  loop
                  autoPlay
                  muted={muted}
                  className="w-full h-full object-cover"
                />
              ) : (
                <img
                  src={inspectingVisualReply.mediaUrl}
                  alt="Visual reply"
                  draggable={false}
                  className="w-full h-full object-cover"
                />
              )}
            </div>

            <p className="text-[11.5px] text-white/50 text-center pb-4 safe-bottom">
              Ephemeral visual reply · Not saved to anyone&apos;s profile
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

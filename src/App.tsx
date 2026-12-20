import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Eye,
  Home,
  Loader2,
  Plus,
  RefreshCw,
  Shield,
  User,
  Users,
} from 'lucide-react';
import { ApiUser, apiUserToFriend, bitsApi } from './api/client';
import { AuthView } from './components/AuthView';
import { BitsWordmark } from './components/BitsLogos';
import { CircleTab } from './components/CircleTab';
import { CommentsSheet } from './components/CommentsSheet';
import { ComposeSheet } from './components/ComposeSheet';
import { DailyPromptViewer } from './components/DailyPromptViewer';
import { FeedCard } from './components/FeedCard';
import { LandingPage } from './components/LandingPage';
import { MobileShell } from './components/MobileShell';
import { NfcConnectSheet } from './components/NfcConnectSheet';
import { NfcInviteView } from './components/NfcInviteView';
import { ProfileView } from './components/ProfileView';
import { PromptAnswerSheet } from './components/PromptAnswerSheet';
import { SettingsSheet } from './components/SettingsSheet';
import { StudioPublishPayload, VideoStudioPage } from './components/VideoStudioPage';
import { establishPqcSession } from './crypto/pqcClient';
import {
  applyBitsThemeToRoot,
  DEFAULT_PALETTE_ID,
  detectPlatformStyle,
  getPaletteById,
  PlatformStyle,
  SurfaceMode,
} from './theme';
import {
  AuthSource,
  ComposeContext,
  DailyPrompt,
  FeedPost,
  Friend,
  NotificationPrefs,
  PromptResponse,
  Reply,
  TabId,
} from './types';
import { FeedMediaCacheManager, getMountWindow } from './utils/mediaCache';
import { registerBitsServiceWorker } from './utils/pushClient';
import { playDetentClick, playNfcSuccessChime, playSoftTap } from './utils/sound';

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read media blob'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Uploads any local data: or blob: media to /api/media/upload so raw blob: URLs are NEVER persisted to server (fixes F1/F2!).
 */
async function uploadLocalMediaIfNeeded(
  url: string | undefined,
  kind: 'photo' | 'video',
  proxyDataUrl?: string
): Promise<{ mediaKey?: string; mediaUrl?: string }> {
  if (!url) return {};
  if (url.startsWith('data:image/')) {
    const comma = url.indexOf(',');
    const header = url.slice(5, comma);
    const mimeType = header.split(';')[0] || 'image/jpeg';
    const dataBase64 = url.slice(comma + 1);
    const up = await bitsApi.uploadMedia({ kind: 'photo', mimeType, dataBase64, proxyDataUrl });
    return { mediaKey: up.mediaKey, mediaUrl: up.mediaUrl };
  }
  if (url.startsWith('blob:')) {
    const res = await fetch(url);
    const blob = await res.blob();
    const dataBase64 = await blobToBase64(blob);
    const mimeType = blob.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg');
    const up = await bitsApi.uploadMedia({ kind, mimeType, dataBase64, proxyDataUrl });
    return { mediaKey: up.mediaKey, mediaUrl: up.mediaUrl };
  }
  return { mediaUrl: url };
}

/**
 * Isolated leaf 1Hz countdown pill so <App> NEVER re-renders every second during 120Hz scrolling (fixes F8!).
 */
const PromptCountdownPill: React.FC<{
  expiresAt: number;
  hasUserAnswered: boolean;
  currentSlideIsDarkMedia: boolean;
  onOpen: () => void;
}> = React.memo(({ expiresAt, hasUserAnswered, currentSlideIsDarkMedia, onOpen }) => {
  const [secLeft, setSecLeft] = useState(() => Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));

  useEffect(() => {
    const sync = () => setSecLeft(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
    sync();
    if (expiresAt <= Date.now()) return;
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  const windowOpen = secLeft > 0;

  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.93 }}
      onClick={onOpen}
      aria-label="Open Daily Prompt"
      className={`pointer-events-auto h-9 px-3 rounded-full backdrop-blur-xl border flex items-center gap-1.5 text-[12px] font-bold cursor-pointer transition-colors shadow-2xs ${
        hasUserAnswered
          ? currentSlideIsDarkMedia
            ? 'bg-black/48 border-white/20 text-[#4ade80]'
            : 'bg-[var(--bg-card)]/88 border-[var(--separator)] text-[var(--sage-accent)]'
          : windowOpen
            ? 'bg-[var(--warm-accent)] border-white/15 text-[var(--warm-accent-fg)] shadow-sm'
            : currentSlideIsDarkMedia
              ? 'bg-black/48 border-white/20 text-white'
              : 'bg-[var(--bg-card)]/88 border-[var(--separator)] text-[var(--label-primary)]'
      }`}
    >
      {hasUserAnswered ? (
        <>
          <Check className="w-3.5 h-3.5 stroke-[2.6]" />
          <span>See answers</span>
        </>
      ) : windowOpen ? (
        <>
          <Camera className="w-3.5 h-3.5" />
          <span className="tabular-nums">{formatCountdown(secLeft)}</span>
        </>
      ) : (
        <>
          <Eye className="w-3.5 h-3.5" />
          <span>See answers</span>
        </>
      )}
    </motion.button>
  );
});

function parseNfcInviteCodeFromPath(): string | null {
  const m = window.location.pathname.match(/^\/connect\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : null;
}

const DEFAULT_PREFS: NotificationPrefs = {
  replies: true,
  mentions: true,
  videoReplies: true,
  nfcConnects: true,
  dailyPrompt: true,
};

type PromptCaptureContext =
  | { mode: 'answer' }
  | { mode: 'visual-reply'; responseId: string; targetFriendName: string };

interface StudioSession {
  mediaUrl: string;
  videoUrl?: string;
  isVideoBlob: boolean;
  durationSec: number;
  caption: string;
  authSource: AuthSource;
  replyingTo?: ComposeContext['replyingTo'];
}

export function App() {
  // Theme state: defaults to 01 · Acid Lime + True OLED Black (#000000) + auto iPhone Glass / Android Flat
  const [paletteId, setPaletteId] = useState<string>(() => {
    const p = new URLSearchParams(window.location.search).get('palette');
    return p || DEFAULT_PALETTE_ID;
  });
  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>(() => {
    const m = new URLSearchParams(window.location.search).get('surface');
    if (m === 'oled' || m === 'carbon' || m === 'light') return m;
    return 'oled';
  });
  const [platformStyle, setPlatformStyle] = useState<PlatformStyle>(() => {
    const pl = new URLSearchParams(window.location.search).get('platform');
    if (pl === 'ios' || pl === 'android') return pl;
    return detectPlatformStyle();
  });
  const darkMode = surfaceMode !== 'light';
  const activePalette = getPaletteById(paletteId);

  useEffect(() => {
    applyBitsThemeToRoot(paletteId, surfaceMode, platformStyle);
  }, [paletteId, surfaceMode, platformStyle]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      // Strictly accept theme preview messages from same origin only (Fixes M-P2-6!)
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type !== 'BITS_THEME') return;
      if (typeof ev.data.palette === 'string') setPaletteId(ev.data.palette);
      if (ev.data.surface === 'oled' || ev.data.surface === 'carbon' || ev.data.surface === 'light') {
        setSurfaceMode(ev.data.surface);
      }
      if (ev.data.platform === 'ios' || ev.data.platform === 'android') {
        setPlatformStyle(ev.data.platform);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Auth, Routing (/welcome, /connect/:code), & Post-Quantum Session
  const [booting, setBooting] = useState(true);
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [currentUser, setCurrentUser] = useState<ApiUser | null>(null);
  const [unauthedScreen, setUnauthedScreen] = useState<'landing' | 'auth'>(() =>
    window.location.pathname === '/welcome' ? 'landing' : 'auth'
  );
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register'>('login');
  const [nfcInviteCode, setNfcInviteCode] = useState<string | null>(() => parseNfcInviteCodeFromPath());
  const [pendingSignupInvite, setPendingSignupInvite] = useState<{
    code: string;
    inviterName: string;
    inviterHandle: string;
  } | null>(null);
  const [pqcKeyId, setPqcKeyId] = useState<string | undefined>(undefined);

  // Core App Data (loaded from live backend!)
  const [activeTab, setActiveTab] = useState<TabId>('today');
  const [friends, setFriends] = useState<Friend[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [feedCursor, setFeedCursor] = useState<number | null>(null);
  const [hasMoreFeed, setHasMoreFeed] = useState(false);
  const [loadingMoreFeed, setLoadingMoreFeed] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(DEFAULT_PREFS);
  const [dailyPrompt, setDailyPrompt] = useState<DailyPrompt>({
    id: 'prompt_today',
    dateLabel: 'Today',
    question: "What's sitting right in front of you?",
    triggeredAtLabel: 'Sent during awake hours',
    windowMinutes: 10,
    awakeHoursLabel: '8 AM – 10 PM',
    responses: [],
  });
  const [promptExpiresAt, setPromptExpiresAt] = useState(() => Date.now() + 520_000);
  const [promptWindowOpen, setPromptWindowOpen] = useState(true);
  const [pushBannerVisible, setPushBannerVisible] = useState(false);
  const [updateBannerVersion, setUpdateBannerVersion] = useState<string | null>(null);

  // 120Hz Virtualized Detent Feed & Strategic Media Cache (lazy-initialized once!)
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [dockVisible, setDockVisible] = useState(true);
  const mediaCacheRef = useRef<FeedMediaCacheManager | null>(null);
  const getMediaCache = () => {
    if (!mediaCacheRef.current) {
      mediaCacheRef.current = new FeedMediaCacheManager({ maxRetained: 6, keepRadius: 2 });
    }
    return mediaCacheRef.current;
  };

  // Modals, Sheets & Lazy Comments State
  const [promptViewerIndex, setPromptViewerIndex] = useState<number | null>(null);
  const [promptCaptureCtx, setPromptCaptureCtx] = useState<PromptCaptureContext | null>(null);
  const [viewingFriendId, setViewingFriendId] = useState<string | null>(null);
  const [viewingOriginalPost, setViewingOriginalPost] = useState<FeedPost | null>(null);
  const [commentsPostId, setCommentsPostId] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [showNfcSheet, setShowNfcSheet] = useState(false);
  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [composeContext, setComposeContext] = useState<ComposeContext | null>(null);
  const [studioSession, setStudioSession] = useState<StudioSession | null>(null);
  const [privacyShieldDemo, setPrivacyShieldDemo] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const pushTimerRef = useRef<number | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const wheelLockRef = useRef<number>(0);
  const lastCircleScrollRef = useRef<number>(0);
  const prevSlideRef = useRef<number>(0);
  const liveCursorRef = useRef<{ bootId: string; seq: number; version: string } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const hydrateUserData = useCallback(async (user: ApiUser) => {
    const [circleRes, feedRes, promptRes, prefsRes] = await Promise.all([
      bitsApi.getCircle(),
      bitsApi.getFeed(null, 15),
      bitsApi.getTodayPrompt(),
      bitsApi.getNotifPrefs(),
    ]);

    const youFriend = apiUserToFriend(user, true);
    const circleFriends: Friend[] = circleRes.friends.map((f) => ({
      ...apiUserToFriend(f, false),
      metContext: f.metContext,
      metViaNfcDate: f.metViaNfcDate,
      mutualFriendIds: f.mutualFriendIds,
    }));

    setFriends([youFriend, ...circleFriends]);
    setPosts(
      feedRes.posts.map((p) => ({
        ...p,
        replies: p.replies ?? [],
        commentsLoaded: false,
      }))
    );
    setFeedCursor(feedRes.nextCursor);
    setHasMoreFeed(feedRes.hasMore);
    setNotifPrefs(prefsRes.prefs);

    if (promptRes.prompt) {
      setDailyPrompt({
        id: promptRes.prompt.id,
        dateLabel: 'Today',
        question: promptRes.prompt.question,
        triggeredAtLabel: 'Sent during awake hours',
        windowMinutes: promptRes.prompt.windowMinutes,
        awakeHoursLabel: '8 AM – 10 PM',
        responses: promptRes.prompt.responses,
      });
      setPromptExpiresAt(Date.now() + promptRes.prompt.secondsRemaining * 1000);
    } else {
      // Explicitly clear stale prompt when switching users / fresh server (Fixes H-P2-5!)
      setDailyPrompt({
        id: '',
        dateLabel: 'Today',
        question: 'Waiting for today’s random 10-minute prompt…',
        triggeredAtLabel: 'Sent during awake hours',
        windowMinutes: 10,
        awakeHoursLabel: '8 AM – 10 PM',
        responses: [],
      });
      setPromptExpiresAt(0);
    }
  }, []);

  // Boot: check server mode, register SW, perform Hybrid PQ handshake, and restore session
  useEffect(() => {
    void registerBitsServiceWorker();
    fetch('/healthz', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((h: { demoEnabled?: boolean } | null) => {
        if (h && typeof h.demoEnabled === 'boolean') setDemoEnabled(h.demoEnabled);
      })
      .catch(() => {});

    establishPqcSession()
      .then((s) => setPqcKeyId(s.keyId))
      .catch(() => {});

    bitsApi
      .me()
      .then(async ({ user }) => {
        await hydrateUserData(user);
        setCurrentUser(user);
      })
      .catch(() => {
        setCurrentUser(null);
      })
      .finally(() => {
        setBooting(false);
      });
  }, [hydrateUserData]);

  // GC Hub-style background /api/live poller for graceful update & version-change detection
  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    let timer: number | null = null;

    const poll = async () => {
      try {
        const since = liveCursorRef.current
          ? `${liveCursorRef.current.bootId}:${liveCursorRef.current.seq}`
          : undefined;
        const res = await bitsApi.pollLive(since);
        if (!active) return;

        if (liveCursorRef.current && liveCursorRef.current.version !== res.version) {
          // Version changed cleanly across server restart! Show non-blocking reload pill.
          setUpdateBannerVersion(res.version);
        }
        if (res.events.some((e) => e.type === 'hub.update_ready')) {
          setUpdateBannerVersion(res.version);
        }
        liveCursorRef.current = { bootId: res.bootId, seq: res.seq, version: res.version };
      } catch {
        // Silent retry on disconnect / restart drain
      }
      if (active) {
        const delay = document.visibilityState === 'visible' ? 5000 : 30000;
        timer = window.setTimeout(poll, delay);
      }
    };

    timer = window.setTimeout(poll, 2500);
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [currentUser]);

  // Single-shot expiry timer (ZERO 1Hz re-renders on App! Fixes F8)
  useEffect(() => {
    const remainingMs = promptExpiresAt - Date.now();
    if (remainingMs <= 0) {
      setPromptWindowOpen(false);
      return;
    }
    setPromptWindowOpen(true);
    const id = window.setTimeout(() => setPromptWindowOpen(false), remainingMs);
    return () => window.clearTimeout(id);
  }, [promptExpiresAt]);

  const friendsMap = useMemo(() => {
    const map: Record<string, Friend> = {};
    for (const f of friends) map[f.id] = f;
    return map;
  }, [friends]);

  const you = currentUser ? friendsMap[currentUser.id] ?? apiUserToFriend(currentUser, true) : null;
  const todayPosts = useMemo(() => posts.filter((p) => !p.isOlder), [posts]);
  const olderPosts = useMemo(() => posts.filter((p) => p.isOlder), [posts]);

  // Feed slides: [Today's bits] -> ["You're all caught up" checkpoint] -> [Older posts]
  const caughtUpSlideIdx = todayPosts.length;
  const totalSlides = todayPosts.length + 1 + olderPosts.length;
  const mountedWindow = useMemo(
    () => getMountWindow(activeSlideIndex, totalSlides, 2),
    [activeSlideIndex, totalSlides]
  );

  // Sync strategic preload (`active + 1`) & LRU eviction (`|i - active| > 2`) on every slide change!
  useEffect(() => {
    const descriptors = [
      ...todayPosts.map((p) => ({ id: p.id, mediaUrl: p.mediaUrl, videoUrl: p.videoUrl })),
      { id: 'caught-up-checkpoint' },
      ...olderPosts.map((p) => ({ id: p.id, mediaUrl: p.mediaUrl, videoUrl: p.videoUrl })),
    ];
    getMediaCache().syncWindow(activeSlideIndex, descriptors);

    // Pre-fetch next feed page smoothly before user hits the end
    if (hasMoreFeed && !loadingMoreFeed && feedCursor && activeSlideIndex >= totalSlides - 3) {
      setLoadingMoreFeed(true);
      bitsApi
        .getFeed(feedCursor, 15)
        .then((res) => {
          setPosts((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            const fresh = res.posts
              .filter((p) => !seen.has(p.id))
              .map((p) => ({ ...p, replies: [], commentsLoaded: false }));
            return [...prev, ...fresh];
          });
          setFeedCursor(res.nextCursor);
          setHasMoreFeed(res.hasMore);
        })
        .catch(() => {})
        .finally(() => setLoadingMoreFeed(false));
    }
  }, [activeSlideIndex, todayPosts, olderPosts, hasMoreFeed, loadingMoreFeed, feedCursor, totalSlides]);

  const hasUserAnsweredPrompt = currentUser
    ? dailyPrompt.responses.some((r) => r.authorId === currentUser.id)
    : false;

  // Stable memoized callbacks so React.memo(FeedCard) avoids re-renders at 120Hz (Fixes M-P2-2!)
  const handleSelectFriend = useCallback((fid: string) => {
    setViewingFriendId(fid);
  }, []);

  const handleStartVideoReply = useCallback((p: FeedPost, authorName: string) => {
    setComposeContext({
      mode: 'video-reply',
      replyingTo: {
        postId: p.id,
        authorId: p.authorId,
        authorName,
        snippet: (p.text ?? p.caption ?? 'Bit').slice(0, 62),
      },
    });
  }, []);

  const currentSlideIsDarkMedia = useMemo(() => {
    if (activeTab !== 'today') return false;
    if (activeSlideIndex === caughtUpSlideIdx) return false;
    const p =
      activeSlideIndex < caughtUpSlideIdx
        ? todayPosts[activeSlideIndex]
        : olderPosts[activeSlideIndex - caughtUpSlideIdx - 1];
    return Boolean(p && p.type !== 'discussion');
  }, [activeTab, activeSlideIndex, caughtUpSlideIdx, todayPosts, olderPosts]);

  const snapToSlide = useCallback((targetIdx: number) => {
    const el = feedRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(totalSlides - 1, targetIdx));
    el.scrollTo({ top: clamped * el.clientHeight, behavior: 'smooth' });
  }, [totalSlides]);

  // Non-passive wheel listener for desktop mouse testing (avoids React passive onWheel warning! Fixes F8)
  useEffect(() => {
    const el = feedRef.current;
    if (!el || activeTab !== 'today') return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 18) return;
      e.preventDefault();
      const now = Date.now();
      if (now - wheelLockRef.current < 440) return;
      wheelLockRef.current = now;
      if (e.deltaY > 0) snapToSlide(prevSlideRef.current + 1);
      else snapToSlide(prevSlideRef.current - 1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [activeTab, snapToSlide]);

  const handleFeedScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const h = el.clientHeight || 1;
    const idx = Math.round(el.scrollTop / h);
    const clamped = Math.max(0, Math.min(totalSlides - 1, idx));

    if (clamped !== prevSlideRef.current) {
      const movingDown = clamped > prevSlideRef.current;
      prevSlideRef.current = clamped;
      setActiveSlideIndex(clamped);
      playDetentClick();

      if (clamped === 0 || clamped === caughtUpSlideIdx) {
        setDockVisible(true);
      } else if (movingDown) {
        setDockVisible(false);
      } else {
        setDockVisible(true);
      }
    }
  };

  const handleCircleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (top <= 12) setDockVisible(true);
    else if (top > lastCircleScrollRef.current + 10) setDockVisible(false);
    else if (top < lastCircleScrollRef.current - 10) setDockVisible(true);
    lastCircleScrollRef.current = top;
  };

  const handleTabChange = (next: TabId) => {
    playSoftTap();
    const wasToday = activeTab === 'today';
    setActiveTab(next);
    setDockVisible(true);
    if (next === 'today') {
      setActiveSlideIndex(0);
      prevSlideRef.current = 0;
      if (wasToday) {
        feedRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  };

  // Lazy-load comments ONLY when user taps the comments button (supports pushed Original Bit too! Fixes F10)
  const handleOpenComments = useCallback(async (post: FeedPost) => {
    setCommentsPostId(post.id);
    if (post.commentsLoaded) return;
    setCommentsLoading(true);
    try {
      const res = await bitsApi.getComments(post.id);
      const apply = (p: FeedPost) =>
        p.id === post.id
          ? { ...p, replies: res.comments, commentCount: res.comments.length, commentsLoaded: true }
          : p;
      setPosts((prev) => prev.map(apply));
      setViewingOriginalPost((prev) => (prev ? apply(prev) : null));
    } catch {
      showToast('Could not load comments');
    } finally {
      setCommentsLoading(false);
    }
  }, [showToast]);

  const handleAddFeedReply = async (
    postId: string,
    reply: Omit<Reply, 'id' | 'timestamp'>
  ): Promise<boolean> => {
    try {
      const res = await bitsApi.addComment(postId, {
        type: reply.type,
        text: reply.text,
        replyToCommentId: reply.replyToCommentId,
        replyToName: reply.replyToName,
        audioDurationSec: reply.audioDurationSec,
        audioBars: reply.audioBars,
        gif: reply.gif,
      });
      const apply = (p: FeedPost) =>
        p.id === postId
          ? {
              ...p,
              replies: [...p.replies, res.comment],
              commentCount: (p.commentCount ?? p.replies.length) + 1,
              commentsLoaded: true,
            }
          : p;
      setPosts((prev) => prev.map(apply));
      setViewingOriginalPost((prev) => (prev ? apply(prev) : null));
      return true;
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Comment blocked');
      return false;
    }
  };

  const handlePublishDiscussion = async (
    text: string,
    voiceMemo?: { durationSec: number; bars: number[]; autoCaption?: string }
  ) => {
    try {
      const res = await bitsApi.createPost({
        type: 'discussion',
        text: text || undefined,
        voiceMemo,
      });
      setPosts((prev) => [{ ...res.post, replies: [], commentsLoaded: true }, ...prev]);
      setActiveTab('today');
      setDockVisible(true);
      window.setTimeout(() => snapToSlide(0), 60);
      showToast(
        voiceMemo && !text
          ? 'Posted audio Talk with on-device auto-caption'
          : voiceMemo
            ? 'Posted Talk with text + voice memo'
            : 'Posted Talk to your circle'
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not post Talk');
    }
  };

  const handlePublishPhoto = async (
    mediaUrl720p: string,
    caption: string,
    authSource: AuthSource,
    _sizeKb?: number,
    proxyDataUrl?: string
  ) => {
    try {
      const uploaded = await uploadLocalMediaIfNeeded(mediaUrl720p, 'photo', proxyDataUrl);
      const res = await bitsApi.createPost({
        type: 'photo',
        mediaKey: uploaded.mediaKey,
        mediaUrl: uploaded.mediaUrl,
        proxyDataUrl,
        caption: caption || undefined,
        authSource,
      });
      setPosts((prev) => [{ ...res.post, replies: [], commentsLoaded: true }, ...prev]);
      setActiveTab('today');
      setDockVisible(true);
      window.setTimeout(() => snapToSlide(0), 60);
      showToast('Posted 720p photo');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Photo upload failed');
    }
  };

  const handlePublishVideoQuick = async (
    mediaUrl: string,
    videoUrl720p: string | undefined,
    durationSec: number,
    caption: string,
    authSource: AuthSource,
    replyingTo?: ComposeContext['replyingTo']
  ) => {
    try {
      // Upload real captured blobs before posting — NEVER send blob: URLs to server (fixes F1!)
      const [posterUp, videoUp] = await Promise.all([
        uploadLocalMediaIfNeeded(mediaUrl, 'photo'),
        uploadLocalMediaIfNeeded(videoUrl720p, 'video'),
      ]);
      const res = await bitsApi.createPost({
        type: replyingTo ? 'video-reply' : 'video',
        mediaKey: posterUp.mediaKey,
        mediaUrl: posterUp.mediaUrl,
        videoKey: videoUp.mediaKey,
        videoUrl: videoUp.mediaUrl,
        durationSec,
        caption: caption || undefined,
        authSource,
        replyingToPostId: replyingTo?.postId,
        videoEdit: { brightness: 0, contrast: 0, resolutionLabel: '720p' },
      });
      setPosts((prev) => [{ ...res.post, replies: [], commentsLoaded: true }, ...prev]);
      setActiveTab('today');
      setDockVisible(true);
      window.setTimeout(() => snapToSlide(0), 60);
      showToast(replyingTo ? 'Posted video reply' : 'Posted 720p video');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not post video');
    }
  };

  const handleStudioPublish = async (payload: StudioPublishPayload) => {
    if (!studioSession) return;
    try {
      const [posterUp, videoUp, layerUp] = await Promise.all([
        uploadLocalMediaIfNeeded(payload.mediaUrl, 'photo'),
        uploadLocalMediaIfNeeded(payload.videoUrl, 'video'),
        payload.videoEdit.secondLayerUrl
          ? uploadLocalMediaIfNeeded(
              payload.videoEdit.secondLayerUrl,
              payload.videoEdit.secondLayerUrl.startsWith('data:image/') ? 'photo' : 'video'
            )
          : Promise.resolve<{ mediaKey?: string; mediaUrl?: string }>({}),
      ]);
      const res = await bitsApi.createPost({
        type: studioSession.replyingTo ? 'video-reply' : 'video',
        mediaKey: posterUp.mediaKey,
        mediaUrl: posterUp.mediaUrl,
        videoKey: videoUp.mediaKey,
        videoUrl: videoUp.mediaUrl,
        durationSec: payload.durationSec,
        caption: payload.caption || undefined,
        videoEdit: {
          ...payload.videoEdit,
          secondLayerUrl: layerUp.mediaUrl ?? payload.videoEdit.secondLayerUrl,
        },
        authSource: studioSession.authSource,
        replyingToPostId: studioSession.replyingTo?.postId,
      });
      setPosts((prev) => [{ ...res.post, replies: [], commentsLoaded: true }, ...prev]);
      setStudioSession(null);
      setActiveTab('today');
      setDockVisible(true);
      window.setTimeout(() => snapToSlide(0), 60);
      showToast('Published 720p video from Studio');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Studio publish failed');
    }
  };

  const handleOpenOriginalPost = useCallback(async (postId: string) => {
    const existing = posts.find((p) => p.id === postId);
    if (existing) {
      setViewingOriginalPost(existing);
      return;
    }
    try {
      const res = await bitsApi.getPost(postId);
      setViewingOriginalPost({ ...res.post, replies: [], commentsLoaded: false });
    } catch {
      showToast("Original post is private — you're not in their circle");
    }
  }, [posts, showToast]);

  const triggerSimulatedPromptPush = async () => {
    playNfcSuccessChime();
    setPushBannerVisible(true);
    if (pushTimerRef.current) window.clearTimeout(pushTimerRef.current);
    pushTimerRef.current = window.setTimeout(() => setPushBannerVisible(false), 5500);

    try {
      await bitsApi.triggerPrompt();
      const refreshed = await bitsApi.getTodayPrompt();
      if (refreshed.prompt) {
        setDailyPrompt({
          id: refreshed.prompt.id,
          dateLabel: 'Today',
          question: refreshed.prompt.question,
          triggeredAtLabel: 'Just triggered',
          windowMinutes: refreshed.prompt.windowMinutes,
          awakeHoursLabel: '8 AM – 10 PM',
          responses: refreshed.prompt.responses,
        });
        setPromptExpiresAt(Date.now() + refreshed.prompt.secondsRemaining * 1000);
        return;
      }
    } catch {
      // Non-admin preview still shows local notification banner cleanly
    }
    setPromptExpiresAt(Date.now() + 600_000);
  };

  // Fixes F2 & H-P2-3: upload real captured media & persist Daily Prompt answer/reply to server!
  const handlePromptCaptureComplete = async (payload: {
    mediaType: 'photo' | 'video';
    mediaUrl?: string;
    videoUrl?: string;
  }): Promise<boolean> => {
    if (!promptCaptureCtx || !currentUser) return false;
    try {
      const [photoUp, videoUp] = await Promise.all([
        uploadLocalMediaIfNeeded(payload.mediaUrl, 'photo'),
        uploadLocalMediaIfNeeded(payload.videoUrl, 'video'),
      ]);

      if (promptCaptureCtx.mode === 'answer') {
        const res = await bitsApi.postPromptResponse(dailyPrompt.id, {
          mediaType: payload.mediaType,
          mediaKey: photoUp.mediaKey,
          mediaUrl: photoUp.mediaUrl,
          videoKey: videoUp.mediaKey,
          videoUrl: videoUp.mediaUrl,
          durationSec: payload.mediaType === 'video' ? 10 : undefined,
        });
        const newResp: PromptResponse = res.response;
        setDailyPrompt((prev) => ({ ...prev, responses: [newResp, ...prev.responses] }));
        setPromptViewerIndex(0);
        showToast('Moment posted · Not added to your profile');
      } else {
        const targetId = promptCaptureCtx.responseId;
        const res = await bitsApi.postPromptVisualReply(targetId, {
          mediaType: payload.mediaType,
          mediaKey: photoUp.mediaKey,
          mediaUrl: photoUp.mediaUrl,
          videoKey: videoUp.mediaKey,
          videoUrl: videoUp.mediaUrl,
        });
        setDailyPrompt((prev) => ({
          ...prev,
          responses: prev.responses.map((r) =>
            r.id === targetId ? { ...r, visualReplies: [...r.visualReplies, res.reply] } : r
          ),
        }));
        showToast('Visual reply sent · Deletes at next prompt');
      }
      return true;
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not post moment');
      return false;
    }
  };

  const handleUpdateOwnBio = async (nextBio: string) => {
    if (!currentUser) return;
    try {
      const { user } = await bitsApi.updateProfile({ bio: nextBio });
      setCurrentUser(user);
      setFriends((prev) => prev.map((f) => (f.id === user.id ? { ...f, bio: user.bio } : f)));
      showToast('Profile bio updated');
    } catch {
      showToast('Could not update bio');
    }
  };

  const handleUpdateNotifPrefs = async (patch: Partial<NotificationPrefs>) => {
    setNotifPrefs((prev) => ({ ...prev, ...patch }));
    try {
      const { prefs } = await bitsApi.updateNotifPrefs(patch);
      setNotifPrefs(prefs);
    } catch {
      showToast('Could not save notification preference');
    }
  };

  const handleExportAllData = () => {
    if (!currentUser) return;
    const bundle = {
      app: 'bits',
      exportedAt: new Date().toISOString(),
      account: you,
      circleCount: Math.max(0, friends.length - 1),
      yourPosts: posts.filter((p) => p.authorId === currentUser.id),
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bits-data-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported your data as JSON');
  };

  // Fixes H-P2-5: completely clear all user-scoped in-memory state on logout so zero data flashes to next user!
  const handleLogout = async () => {
    await bitsApi.logout().catch(() => {});
    getMediaCache().clearAll();
    liveCursorRef.current = null;
    prevSlideRef.current = 0;
    setCurrentUser(null);
    setFriends([]);
    setPosts([]);
    setFeedCursor(null);
    setHasMoreFeed(false);
    setActiveSlideIndex(0);
    setActiveTab('today');
    setViewingFriendId(null);
    setViewingOriginalPost(null);
    setCommentsPostId(null);
    setPromptViewerIndex(null);
    setPromptCaptureCtx(null);
    setShowNfcSheet(false);
    setShowSettingsSheet(false);
    setComposeContext(null);
    setStudioSession(null);
    setNotifPrefs(DEFAULT_PREFS);
    setDailyPrompt({
      id: '',
      dateLabel: 'Today',
      question: 'Waiting for today’s random 10-minute prompt…',
      triggeredAtLabel: 'Sent during awake hours',
      windowMinutes: 10,
      awakeHoursLabel: '8 AM – 10 PM',
      responses: [],
    });
    setPromptExpiresAt(0);
    setUnauthedScreen('auth');
    setAuthInitialMode('login');
  };

  // Fixes F10: resolve comments for BOTH feed posts AND pushed viewingOriginalPost!
  const activeCommentsPost = commentsPostId
    ? posts.find((p) => p.id === commentsPostId) ??
      (viewingOriginalPost?.id === commentsPostId ? viewingOriginalPost : null)
    : null;
  const activeCommentsAuthor = activeCommentsPost ? friendsMap[activeCommentsPost.authorId] : null;

  const hasSheetOpen =
    showNfcSheet ||
    composeContext !== null ||
    showSettingsSheet ||
    promptCaptureCtx !== null ||
    commentsPostId !== null;

  // Whatever lies under another screen must not play or make sound
  const originalPostCovered =
    hasSheetOpen || viewingFriendId !== null || promptViewerIndex !== null || studioSession !== null;
  const feedCovered = originalPostCovered || viewingOriginalPost !== null;

  // ===========================================================================
  // BOOT / NFC INVITE / LANDING / AUTH GATES
  // ===========================================================================
  if (booting) {
    return (
      <MobileShell surfaceMode={surfaceMode}>
        <div className="h-full w-full flex flex-col items-center justify-center gap-3 bg-[var(--bg-grouped)]">
          <BitsWordmark
            logoId="inline-i"
            fontSize={36}
            accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
          />
          <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
        </div>
      </MobileShell>
    );
  }

  // Dedicated NFC Invite Route (/connect/:code) for both logged-in AND non-account users!
  if (nfcInviteCode && !pendingSignupInvite) {
    return (
      <MobileShell surfaceMode={surfaceMode}>
        <NfcInviteView
          code={nfcInviteCode}
          accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
          isSignedIn={Boolean(currentUser)}
          onProceedToSignup={(inv) => {
            setPendingSignupInvite(inv);
            setUnauthedScreen('auth');
            setAuthInitialMode('register');
          }}
          onConnected={async (friendName) => {
            window.history.replaceState({}, '', '/');
            setNfcInviteCode(null);
            if (currentUser) await hydrateUserData(currentUser);
            showToast(`Added ${friendName} to your circle`);
          }}
          onCancel={() => {
            window.history.replaceState({}, '', '/');
            setNfcInviteCode(null);
          }}
        />
      </MobileShell>
    );
  }

  // Unauthenticated -> Install Landing Page OR Sign Up (with Notes Recovery Code) / Sign In / Forgot Password
  if (!currentUser || !you) {
    return (
      <MobileShell surfaceMode={surfaceMode}>
        {unauthedScreen === 'landing' && !pendingSignupInvite ? (
          <LandingPage
            accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
            onGetStarted={() => {
              setAuthInitialMode('register');
              setUnauthedScreen('auth');
            }}
            onSignIn={() => {
              setAuthInitialMode('login');
              setUnauthedScreen('auth');
            }}
          />
        ) : (
          <AuthView
            initialMode={authInitialMode}
            accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
            demoEnabled={demoEnabled}
            inviteContext={pendingSignupInvite}
            onBackToLanding={() => {
              setPendingSignupInvite(null);
              setUnauthedScreen('landing');
            }}
            onAuthComplete={async (user, connectedWith) => {
              // Hydrate User B's data BEFORE rendering authenticated shell (zero cross-user flash! Fixes H-P2-5)
              await hydrateUserData(user);
              setCurrentUser(user);
              setPendingSignupInvite(null);
              if (nfcInviteCode) {
                window.history.replaceState({}, '', '/');
                setNfcInviteCode(null);
              }
              if (connectedWith) {
                showToast(`Welcome! Connected mutually with ${connectedWith.displayName}`);
              }
            }}
          />
        )}
      </MobileShell>
    );
  }

  return (
    <MobileShell surfaceMode={surfaceMode}>
      <div className="relative h-full w-full flex flex-col overflow-hidden bg-[var(--bg-grouped)]">
        <motion.div
          animate={{
            scale: hasSheetOpen ? 0.96 : 1,
            borderRadius: hasSheetOpen ? 24 : 0,
          }}
          transition={{ type: 'spring', stiffness: 380, damping: 34 }}
          className="relative flex-1 min-h-0 flex flex-col overflow-hidden origin-top"
        >
          {/* TAB 1: TODAY — 120Hz Virtualized Full-Screen Detent Feed */}
          {activeTab === 'today' && (
            <div className="relative flex-1 min-h-0 w-full overflow-hidden">
              <header className="pointer-events-none absolute top-0 inset-x-0 z-20 px-3.5 pt-2.5 pb-2 flex items-center justify-between gap-2 safe-top">
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    snapToSlide(0);
                  }}
                  aria-label="bits — scroll to top"
                  className={`pointer-events-auto h-9 pl-3.5 pr-3 rounded-full backdrop-blur-xl border flex items-center gap-2 cursor-pointer transition-colors ${
                    currentSlideIsDarkMedia
                      ? 'bg-black/42 border-white/15 text-white'
                      : 'bg-[var(--bg-card)]/84 border-[var(--separator)] text-[var(--label-primary)] shadow-2xs'
                  }`}
                >
                  <BitsWordmark
                    logoId="inline-i"
                    fontSize={16.5}
                    accentColor={
                      currentSlideIsDarkMedia || darkMode
                        ? activePalette.accentDark
                        : activePalette.accentLight
                    }
                  />
                  <span className="text-[11px] opacity-60 tabular-nums">
                    {activeSlideIndex < caughtUpSlideIdx
                      ? `${activeSlideIndex + 1}/${todayPosts.length}`
                      : activeSlideIndex === caughtUpSlideIdx
                        ? 'Done'
                        : 'Earlier'}
                  </span>
                </button>

                <PromptCountdownPill
                  expiresAt={promptExpiresAt}
                  hasUserAnswered={hasUserAnsweredPrompt}
                  currentSlideIsDarkMedia={currentSlideIsDarkMedia}
                  onOpen={() => {
                    playSoftTap();
                    setPromptViewerIndex(0);
                  }}
                />

                <div className="pointer-events-auto flex items-center gap-1.5">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.9 }}
                    onClick={triggerSimulatedPromptPush}
                    title="Test random Daily Prompt push notification"
                    aria-label="Test Daily Prompt notification"
                    className={`w-9 h-9 rounded-full backdrop-blur-xl border flex items-center justify-center cursor-pointer transition-colors ${
                      currentSlideIsDarkMedia
                        ? 'bg-black/42 border-white/15 text-white'
                        : 'bg-[var(--bg-card)]/82 border-[var(--separator)] text-[var(--label-secondary)] shadow-2xs'
                    }`}
                  >
                    <Bell className="w-3.5 h-3.5" />
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.9 }}
                    onClick={() => {
                      playSoftTap();
                      setComposeContext({ mode: 'discussion' });
                    }}
                    aria-label="Share a new Bit"
                    className={`w-9 h-9 rounded-full flex items-center justify-center shadow-sm cursor-pointer ${
                      currentSlideIsDarkMedia
                        ? 'bg-white text-[#0a0a0a]'
                        : 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    }`}
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                  </motion.button>
                </div>
              </header>

              {/* Non-blocking graceful update reload pill (GC Hub live version_changed pattern) */}
              <AnimatePresence>
                {updateBannerVersion && (
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: -16 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -16 }}
                    onClick={() => window.location.reload()}
                    className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[12px] font-bold flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>New bits v{updateBannerVersion} ready · Tap to reload</span>
                  </motion.button>
                )}
              </AnimatePresence>

              {/* 120Hz Virtualized Detent Feed (only mounts active ± 2 slides!) */}
              <div
                ref={feedRef}
                onScroll={handleFeedScroll}
                className="detent-feed h-full w-full overflow-y-auto no-scrollbar"
              >
                {todayPosts.map((post, idx) => (
                  <div key={post.id} className="detent-slide h-full w-full">
                    {mountedWindow.has(idx) ? (
                      <FeedCard
                        post={post}
                        friendsMap={friendsMap}
                        isActive={activeSlideIndex === idx}
                        covered={feedCovered}
                        dockVisible={dockVisible}
                        showSwipeHint={idx === 0 && activeSlideIndex === 0}
                        onSelectFriend={handleSelectFriend}
                        onOpenComments={handleOpenComments}
                        onOpenOriginalPost={handleOpenOriginalPost}
                        onStartVideoReply={handleStartVideoReply}
                        onShowToast={showToast}
                      />
                    ) : (
                      <div className="h-full w-full bg-[var(--bg-grouped)]" />
                    )}
                  </div>
                ))}

                {/* "You're all caught up" Checkpoint */}
                <div className="detent-slide h-full w-full bg-[var(--bg-grouped)] px-6 pt-20 pb-24 flex flex-col items-center justify-between text-center">
                  <div />
                  <div className="flex flex-col items-center">
                    <div className="w-14 h-14 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center mb-4">
                      <CheckCircle2 className="w-7 h-7" />
                    </div>
                    <h2 className="font-display text-[24px] font-bold tracking-[-0.03em] text-[var(--label-primary)]">
                      You&apos;re all caught up
                    </h2>
                    <p className="text-[14.5px] text-[var(--label-secondary)] leading-relaxed mt-2 max-w-[245px]">
                      {todayPosts.length === 0
                        ? 'Your circle is quiet today. Connect via NFC in Circle or share the first bit.'
                        : `That's all ${todayPosts.length} bits from today. Put your phone down and enjoy the day.`}
                    </p>
                  </div>

                  {olderPosts.length > 0 ? (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.95 }}
                      onClick={() => {
                        playSoftTap();
                        snapToSlide(caughtUpSlideIdx + 1);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[12.5px] font-semibold text-[var(--label-secondary)] cursor-pointer shadow-2xs"
                    >
                      <span>Scroll down for older posts</span>
                      <ChevronDown className="w-3.5 h-3.5" />
                    </motion.button>
                  ) : (
                    <div />
                  )}
                </div>

                {/* Older Posts below "You're all caught up" (also virtualized!) */}
                {olderPosts.map((post, idx) => {
                  const slideIdx = caughtUpSlideIdx + 1 + idx;
                  return (
                    <div key={post.id} className="detent-slide h-full w-full">
                      {mountedWindow.has(slideIdx) ? (
                        <FeedCard
                          post={post}
                          friendsMap={friendsMap}
                          isActive={activeSlideIndex === slideIdx}
                          covered={feedCovered}
                          dockVisible={dockVisible}
                          onSelectFriend={handleSelectFriend}
                          onOpenComments={handleOpenComments}
                          onOpenOriginalPost={handleOpenOriginalPost}
                          onStartVideoReply={handleStartVideoReply}
                          onShowToast={showToast}
                        />
                      ) : (
                        <div className="h-full w-full bg-[var(--bg-grouped)]" />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Right-Edge Mechanical Detent Rail (windowed around active slide for >16 slides! Fixes F19) */}
              <div className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-1.5">
                {(() => {
                  const maxDots = 16;
                  const count = Math.min(totalSlides, maxDots);
                  const start =
                    totalSlides <= maxDots
                      ? 0
                      : Math.max(0, Math.min(totalSlides - maxDots, activeSlideIndex - Math.floor(maxDots / 2)));
                  return Array.from({ length: count }).map((_, offset) => {
                    const idx = start + offset;
                    const active = idx === activeSlideIndex;
                    const isCaughtUp = idx === caughtUpSlideIdx;
                    return (
                      <span
                        key={idx}
                        className={`rounded-full transition-all duration-200 ${
                          active
                            ? currentSlideIsDarkMedia
                              ? 'w-[3.5px] h-5 bg-[var(--warm-accent-dark)]'
                              : 'w-[3.5px] h-5 bg-[var(--warm-accent)]'
                            : isCaughtUp
                              ? 'w-1.5 h-1.5 bg-[var(--sage-accent)]/85'
                              : currentSlideIsDarkMedia
                                ? 'w-1 h-1 bg-white/40'
                                : 'w-1 h-1 bg-[var(--label-tertiary)]/45'
                        }`}
                      />
                    );
                  });
                })()}
              </div>
            </div>
          )}

          {/* TAB 2: CIRCLE (NFC Exclusively Here) */}
          {activeTab === 'circle' && (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <header className="shrink-0 px-5 pt-3 pb-2 flex items-center justify-between safe-top">
                <h1 className="font-display text-[22px] font-bold tracking-[-0.03em] text-[var(--label-primary)]">
                  Circle
                </h1>
                <span className="text-[12px] font-medium text-[var(--label-tertiary)]">
                  {Math.max(0, friends.length - 1)} in person
                </span>
              </header>
              <div
                onScroll={handleCircleScroll}
                className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pb-24"
              >
                <CircleTab
                  friends={friends}
                  friendsMap={friendsMap}
                  onOpenNfc={() => setShowNfcSheet(true)}
                  onSelectFriend={(fid) => setViewingFriendId(fid)}
                />
              </div>
            </div>
          )}

          {/* TAB 3: PERSONAL PROFILE */}
          {activeTab === 'you' && (
            <div className="flex-1 min-h-0 overflow-hidden">
              <ProfileView
                profile={you}
                friendsMap={friendsMap}
                posts={posts}
                isOwnProfile
                onSelectFriend={(fid) => setViewingFriendId(fid)}
                onOpenSettings={() => setShowSettingsSheet(true)}
                onUpdateBio={handleUpdateOwnBio}
                onExportAllData={handleExportAllData}
                onShowToast={showToast}
                onScrollDirection={(dir, atTop) => {
                  if (atTop || dir === 'up') setDockVisible(true);
                  else setDockVisible(false);
                }}
              />
            </div>
          )}

          {/* Floating Icon-Only Bottom Dock (iPhone GPU Liquid Glass / Android Flat) */}
          <nav
            aria-label="Primary navigation"
            className="pointer-events-none absolute bottom-0 left-0 right-0 z-30 flex justify-center safe-bottom"
          >
            <motion.div
              initial={false}
              animate={{
                y: dockVisible ? 0 : 76,
                opacity: dockVisible ? 1 : 0,
                scale: dockVisible ? 1 : 0.9,
              }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="pointer-events-auto glass-pill rounded-full p-1.5 flex items-center gap-1"
            >
              {(
                [
                  { id: 'today', label: 'Feed', icon: Home },
                  { id: 'circle', label: 'Circle', icon: Users },
                  { id: 'you', label: 'Profile', icon: User },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <motion.button
                    key={id}
                    type="button"
                    whileTap={{ scale: 0.9 }}
                    onClick={() => handleTabChange(id)}
                    aria-label={label}
                    className={`relative w-13 h-10 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      active ? 'text-[var(--warm-accent-fg)]' : 'text-[var(--label-secondary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="bits-icon-dock-pill"
                        transition={{ type: 'spring', stiffness: 520, damping: 34 }}
                        className="absolute inset-0 rounded-full bg-[var(--warm-accent)]"
                      />
                    )}
                    <Icon className="relative z-10 w-[20px] h-[20px] stroke-[2.15]" />
                  </motion.button>
                );
              })}
            </motion.div>
          </nav>
        </motion.div>

        {/* Simulated iOS/Android Push Notification Banner (whole bits logo!) */}
        <AnimatePresence>
          {pushBannerVisible && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: -90, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -90, scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              onClick={() => {
                setPushBannerVisible(false);
                setPromptViewerIndex(0);
              }}
              className="absolute top-2.5 left-3 right-3 z-[65] safe-top glass-pill rounded-[24px] px-3.5 py-3 flex items-center gap-3 text-left cursor-pointer"
            >
              <span className="w-11 h-11 rounded-[13px] bg-[#000000] text-[#f2f2f5] border border-white/12 flex items-center justify-center shrink-0 shadow-xs">
                <BitsWordmark logoId="inline-i" fontSize={13.5} accentColor={activePalette.accentDark} />
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-bold text-[var(--label-primary)]">bits</span>
                  <span className="text-[11px] text-[var(--label-tertiary)]">now</span>
                </div>
                <p className="text-[13.5px] text-[var(--label-primary)] leading-snug mt-0.5">
                  Time to share a bit of yourself — 10 minutes left
                </p>
              </div>
            </motion.button>
          )}
        </AnimatePresence>

        {/* Pushed Original Post View when tapping in-circle Video Reply */}
        <AnimatePresence>
          {viewingOriginalPost && (
            <motion.div
              key={viewingOriginalPost.id}
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 380, damping: 36 }}
              className="absolute inset-0 z-[45] bg-[var(--bg-grouped)] shadow-2xl overflow-hidden"
            >
              <div className="pointer-events-none absolute top-0 inset-x-0 z-30 px-3.5 pt-2.5 flex items-center justify-between safe-top">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.92 }}
                  onClick={() => {
                    playSoftTap();
                    setViewingOriginalPost(null);
                  }}
                  className="pointer-events-auto h-9 px-3 rounded-full bg-black/55 backdrop-blur-xl border border-white/18 text-white text-[13.5px] font-semibold flex items-center gap-1 cursor-pointer shadow-md"
                >
                  <ChevronLeft className="w-4 h-4 -ml-1" />
                  <span>Back</span>
                </motion.button>
                <span className="px-3 py-1.5 rounded-full bg-black/45 backdrop-blur-xl border border-white/15 text-white/90 text-[11.5px] font-semibold">
                  Original Bit
                </span>
                <div className="w-14" />
              </div>

              <FeedCard
                post={viewingOriginalPost}
                friendsMap={friendsMap}
                isActive
                covered={originalPostCovered}
                dockVisible={false}
                onSelectFriend={(fid) => setViewingFriendId(fid)}
                onOpenComments={handleOpenComments}
                onOpenOriginalPost={handleOpenOriginalPost}
                onStartVideoReply={(p, authorName) =>
                  setComposeContext({
                    mode: 'video-reply',
                    replyingTo: {
                      postId: p.id,
                      authorId: p.authorId,
                      authorName,
                      snippet: (p.text ?? p.caption ?? 'Bit').slice(0, 62),
                    },
                  })
                }
                onShowToast={showToast}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Pushed Friend Profile */}
        <AnimatePresence>
          {viewingFriendId && friendsMap[viewingFriendId] && (
            <motion.div
              key={viewingFriendId}
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 380, damping: 36 }}
              className="absolute inset-0 z-[46] shadow-2xl"
            >
              <ProfileView
                profile={friendsMap[viewingFriendId]}
                friendsMap={friendsMap}
                posts={posts}
                isOwnProfile={viewingFriendId === currentUser.id}
                onBack={() => setViewingFriendId(null)}
                onSelectFriend={(fid) => setViewingFriendId(fid)}
                onShowToast={showToast}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Frosted Toast */}
        <AnimatePresence>
          {toast && !pushBannerVisible && (
            <motion.div
              initial={{ opacity: 0, y: -18, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -14, scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              className="pointer-events-none absolute top-14 left-4 right-4 z-[70] flex justify-center safe-top"
            >
              <div className="glass-pill rounded-full px-4 py-2 text-[12.5px] font-semibold text-[var(--label-primary)] text-center max-w-[330px]">
                {toast}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Daily Prompt Viewer */}
        <AnimatePresence>
          {promptViewerIndex !== null && (
            <DailyPromptViewer
              prompt={dailyPrompt}
              initialIndex={promptViewerIndex}
              friendsMap={friendsMap}
              hasUserAnswered={hasUserAnsweredPrompt}
              expiresAt={promptExpiresAt}
              covered={promptCaptureCtx !== null}
              onClose={() => setPromptViewerIndex(null)}
              onSelectFriend={(fid) => setViewingFriendId(fid)}
              onOpenPromptAnswer={() => setPromptCaptureCtx({ mode: 'answer' })}
              onOpenVisualReply={(resp, authorFirstName) =>
                setPromptCaptureCtx({
                  mode: 'visual-reply',
                  responseId: resp.id,
                  targetFriendName: authorFirstName,
                })
              }
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Daily Prompt Capture */}
        <AnimatePresence>
          {promptCaptureCtx && (
            <PromptAnswerSheet
              mode={promptCaptureCtx.mode}
              targetFriendName={
                promptCaptureCtx.mode === 'visual-reply'
                  ? promptCaptureCtx.targetFriendName
                  : undefined
              }
              question={dailyPrompt.question}
              expiresAt={promptExpiresAt}
              demoEnabled={demoEnabled}
              onClose={() => setPromptCaptureCtx(null)}
              onCaptureComplete={(payload) => handlePromptCaptureComplete(payload)}
            />
          )}
        </AnimatePresence>

        {/* Hidden 80% Comments Sheet (Lazily Loaded + @Mentions + Official GIPHY/KLIPY Keyboard) */}
        <AnimatePresence>
          {activeCommentsPost && (
            <CommentsSheet
              authorFirstName={
                activeCommentsAuthor?.isYou ? 'your' : activeCommentsAuthor?.firstName ?? 'this'
              }
              replies={activeCommentsPost.replies}
              loading={commentsLoading}
              friendsMap={friendsMap}
              currentUserId={currentUser.id}
              allowVideoReply
              onClose={() => setCommentsPostId(null)}
              onSelectFriend={(fid) => setViewingFriendId(fid)}
              onAddReply={(r) => handleAddFeedReply(activeCommentsPost.id, r)}
              onStartVideoReply={() =>
                setComposeContext({
                  mode: 'video-reply',
                  replyingTo: {
                    postId: activeCommentsPost.id,
                    authorId: activeCommentsPost.authorId,
                    authorName: activeCommentsAuthor?.isYou
                      ? 'Your'
                      : activeCommentsAuthor?.firstName ?? 'Friend',
                    snippet: (activeCommentsPost.text ?? activeCommentsPost.caption ?? 'Bit').slice(0, 62),
                  },
                })
              }
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Real NFC Invite Sheet (iPhone + Android + Non-Account Onboarding) */}
        <AnimatePresence>
          {showNfcSheet && (
            <NfcConnectSheet onClose={() => setShowNfcSheet(false)} onShowToast={showToast} />
          )}
        </AnimatePresence>

        {/* Settings Sheet (Notification Management, Push, PQC, Theme, Graceful Git Updates) */}
        <AnimatePresence>
          {showSettingsSheet && (
            <SettingsSheet
              darkMode={darkMode}
              promptWindowOpen={promptWindowOpen}
              pqcKeyId={pqcKeyId}
              isAdmin={currentUser.role === 'admin'}
              notifPrefs={notifPrefs}
              onUpdateNotifPrefs={(p) => void handleUpdateNotifPrefs(p)}
              onClose={() => setShowSettingsSheet(false)}
              onToggleDark={() => setSurfaceMode((m) => (m === 'light' ? 'oled' : 'light'))}
              onTriggerPrivacyShieldDemo={() => {
                setPrivacyShieldDemo(true);
                window.setTimeout(() => setPrivacyShieldDemo(false), 2600);
              }}
              onSimulatePromptPush={() => void triggerSimulatedPromptPush()}
              onTogglePromptWindowState={() => {
                if (promptWindowOpen) {
                  setPromptExpiresAt(Date.now() - 1000);
                  showToast('10-min window ended — now "See answers" only');
                } else {
                  setPromptExpiresAt(Date.now() + 600_000);
                  showToast('Reset 10:00 Daily Prompt window');
                }
              }}
              onExportAllData={handleExportAllData}
              onLogout={() => void handleLogout()}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Compose Sheet */}
        <AnimatePresence>
          {composeContext && (
            <ComposeSheet
              context={composeContext}
              onClose={() => setComposeContext(null)}
              onPublishDiscussion={handlePublishDiscussion}
              onPublishPhoto={handlePublishPhoto}
              onPublishVideoQuick={handlePublishVideoQuick}
              onOpenVideoStudio={(init) => {
                setComposeContext(null);
                setStudioSession({ ...init });
              }}
            />
          )}
        </AnimatePresence>

        {/* Full-Page Optional Video Studio */}
        <AnimatePresence>
          {studioSession && (
            <VideoStudioPage
              initialMediaUrl={studioSession.mediaUrl}
              initialVideoUrl={studioSession.videoUrl}
              initialIsVideoBlob={studioSession.isVideoBlob}
              initialDurationSec={studioSession.durationSec}
              initialCaption={studioSession.caption}
              onBack={() => setStudioSession(null)}
              onPublish={handleStudioPublish}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Screenshot Protection Privacy Shield Demo */}
        <AnimatePresence>
          {privacyShieldDemo && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-[80] bg-black/75 backdrop-blur-2xl flex flex-col items-center justify-center text-white px-8 text-center"
            >
              <div className="w-16 h-16 rounded-full bg-white/15 flex items-center justify-center mb-4">
                <Shield className="w-8 h-8 text-[var(--warm-accent-dark)]" />
              </div>
              <h3 className="font-display text-[22px] font-bold">Privacy Shield Active</h3>
              <p className="text-[14px] text-white/75 leading-relaxed mt-2">
                Screenshots and unauthorized saves are blocked on your friends&apos; bits.
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MobileShell>
  );
}
export default App;

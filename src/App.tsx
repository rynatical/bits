import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import {
  ArrowUp,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Eye,
  Home,
  Loader2,
  MessagesSquare,
  Plus,
  RefreshCw,
  User,
  Users,
} from 'lucide-react';
import { ApiUser, apiUserToFriend, bitsApi, BitsApiError, isPasswordChanged, onOthersSignedOut } from './api/client';
import { UnreadDot } from './components/ActivitySheet';
import type { AccountPage } from './components/AccountSheet';
import { useAlreadyPosted } from './components/AlreadyPosted';
import { AuthView } from './components/AuthView';
import { BitsWordmark } from './components/BitsLogos';
import { DiscardDialog, Question } from './components/DiscardDialog';
import { FeedEnd } from './components/FeedEnd';
import {
  AccountSheet,
  ActivityTab,
  CircleTab,
  CommentsSheet,
  ComposeSheet,
  DailyPromptViewer,
  EditAvatarSheet,
  FeedCard,
  FriendMenu,
  GifMakerSheet,
  NfcConnectSheet,
  OpenInvitesSheet,
  PostMenu,
  ProfileFeedView,
  ProfileView,
  PromptAnswerSheet,
  SettingsSheet,
  VideoStudioPage,
} from './components/guarded';
import { LandingPage } from './components/LandingPage';
import { MobileShell } from './components/MobileShell';
import { NfcInviteView } from './components/NfcInviteView';
import { NoticeBar } from './components/NoticeBar';
import { PullArea, PullToRefresh, RefreshTitle } from './components/PullToRefresh';
import { TryAgainButton } from './components/TryAgainButton';
import { StudioPublishPayload } from './components/VideoStudioPage';
import type { ProfileFeedContext } from './components/ProfileFeedView';
import {
  applyBitsThemeToRoot,
  DEFAULT_PALETTE_ID,
  detectPlatformStyle,
  getPaletteById,
} from './theme';
import {
  CommentGif,
  ComposeContext,
  DailyPrompt,
  FeedPost,
  Friend,
  NotificationPrefs,
  Reply,
  SentPost,
  TabId,
} from './types';
import { AppLink, parseAppLink } from './utils/appLink';
import { BackLayer, closeSheets, settleAddress } from './utils/backStack';
import { FeedMediaCacheManager, getMountWindow } from './utils/mediaCache';
import { scrollMotion } from './utils/motion';
import { LostPosts, mayBePosted, sendOnce, Settled } from './utils/lostPosts';
import { listenForOpenRequests, OpenRequest, requestFromAddress } from './utils/openRequests';
import {
  checkPushGate,
  clearRegistrationNeedsPush,
  enablePushWithGesture,
  getCurrentEndpoint,
  registerBitsServiceWorker,
  registrationNeedsPushFor,
} from './utils/pushClient';
import { linkPushToSignIn, rememberPushBeforeSignOut } from './utils/pushLink';
import { playDetentClick, playSoftTap } from './utils/sound';
import { codeIsSaved, CodeTrouble, codeTroubleOf } from './utils/unsavedCode';
import { useAppearance } from './utils/useAppearance';
import { readWaitlistClaim } from './utils/waitlistClaim';
import { CapturedVideo } from './utils/captureFile';
import { pause } from './utils/attempt';
import { CommentOutbox, useNotice } from './utils/commentOutbox';
import { clearDrafts, getDraft, openDrafts } from './utils/drafts';
import { clearPostDraft, hasPostDraft, postDraftSlot } from './utils/postDrafts';
import { withoutComments } from './utils/sentPost';
import { freshPosts, freshPrompt, isPostOlder } from './utils/timeLabels';
import { keepTrying, Trying, useTrying } from './utils/tryAgain';
import { uploadLocalMediaIfNeeded } from './utils/uploadMedia';
import { useRefresh } from './utils/useRefresh';
import { SendJob, useSend } from './utils/useSend';
import { pauseVoicePlayback } from './utils/voicePlayback';
import { VoiceRecording } from './utils/useVoiceRecorder';

const noAccess = (err: unknown) => err instanceof BitsApiError && (err.status === 403 || err.status === 404);
const GONE = 'That bit is gone, or not shared with you';

const isSignedOut = (err: unknown) => err instanceof BitsApiError && err.status === 401;
const notAvailable = (what: string) => `This ${what} isn't available any more.`;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const secondsUntil = (time: number) => Math.max(0, Math.floor((time - Date.now()) / 1000));

/**
 * Isolated leaf 1Hz countdown pill so <App> NEVER re-renders every second during 120Hz scrolling (fixes F8!).
 */
const PromptCountdownPill: React.FC<{
  expiresAt: number;
  hasUserAnswered: boolean;
  currentSlideIsDarkMedia: boolean;
  onOpen: () => void;
}> = React.memo(({ expiresAt, hasUserAnswered, currentSlideIsDarkMedia, onOpen }) => {
  const [secLeft, setSecLeft] = useState(() => secondsUntil(expiresAt));

  useEffect(() => {
    const sync = () => setSecLeft(secondsUntil(expiresAt));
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
      className={`tap-area pointer-events-auto h-9 px-3 rounded-full backdrop-blur-xl border flex items-center gap-1.5 text-[12px] font-bold cursor-pointer transition-colors shadow-2xs ${
        hasUserAnswered
          ? currentSlideIsDarkMedia
            ? 'bg-black/48 border-white/20 text-[#9AB38E]'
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

const isWelcomePath = (pathname: string) => /^\/(welcome|about)\/?$/i.test(pathname);

const isAuthOrWelcomePath = (pathname: string) =>
  /^\/(welcome|about|signin|sign-in|login|signup|sign-up|register)\/?$/i.test(pathname);

function parseUnauthedRoute(pathname: string): { screen: 'landing' | 'auth'; mode: 'login' | 'register' } {
  const clean = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  if (clean === '/signup' || clean === '/sign-up' || clean === '/register') {
    return { screen: 'auth', mode: 'register' };
  }
  if (clean === '/signin' || clean === '/sign-in' || clean === '/login') {
    return { screen: 'auth', mode: 'login' };
  }
  if (clean === '/' || clean === '/welcome' || clean === '/about') {
    return { screen: 'landing', mode: 'login' };
  }
  // In-app deep links (/post/:id, /prompt, /friend/:id) go straight to Sign In so they open right after login
  return { screen: 'auth', mode: 'login' };
}

const DEFAULT_PREFS: NotificationPrefs = {
  replies: true,
  mentions: true,
  videoReplies: true,
  nfcConnects: true,
  dailyPrompt: true,
  newPosts: true,
};

/** The prompt is the one the camera was opened for: the next one may start meanwhile. */
type PromptCaptureContext = { promptId: string; question: string; fromActivity?: boolean } & (
  | { mode: 'answer' }
  | { mode: 'visual-reply'; responseId: string; targetFriendName: string }
);

/** A screen over the tabs: somebody's profile, a single post, or a scrollable profile feed. */
type PushedScreen = { key: number; fromActivity?: boolean } & (
  | { friendId: string; postId?: undefined }
  | { postId: string; isOriginal: boolean; friendId?: undefined; profileFeed?: ProfileFeedContext }
);

const lastOf = (screens: PushedScreen[]): PushedScreen | undefined => screens[screens.length - 1];

interface StudioSession extends CapturedVideo {
  caption: string;
  replyingTo?: ComposeContext['replyingTo'];
}

const activePalette = getPaletteById(DEFAULT_PALETTE_ID);

const FEED_PAGE = 15;
const CAUGHT_UP = 'caught-up';
const WAITING = 'waiting-for-older-posts';
const TAB_ORDER: readonly TabId[] = ['activity', 'today', 'circle', 'you'];

export function App() {
  const { appearance, chooseAppearance, surfaceMode } = useAppearance();
  const darkMode = surfaceMode !== 'light';

  useEffect(() => {
    applyBitsThemeToRoot(DEFAULT_PALETTE_ID, surfaceMode, detectPlatformStyle());
  }, [surfaceMode]);

  // Auth & Routing (/, /welcome, /signup, /signin, /connect/:code)
  const [booting, setBooting] = useState(true);
  /** Why the app could not start yet: nothing got through, or bits itself has a problem. */
  const [startProblem, setStartProblem] = useState<'connection' | 'bits' | null>(null);
  const starting = useRef<Trying | null>(null);
  const [firstAccount, setFirstAccount] = useState(false);
  const [writesCaptions, setWritesCaptions] = useState(false);
  const [currentUser, setCurrentUser] = useState<ApiUser | null>(null);
  const [viewingWelcome, setViewingWelcome] = useState<boolean>(() => isWelcomePath(window.location.pathname));
  const [unauthedScreen, setUnauthedScreen] = useState<'landing' | 'auth'>(
    () => parseUnauthedRoute(window.location.pathname).screen
  );
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register'>(
    () => parseUnauthedRoute(window.location.pathname).mode
  );
  const [nfcInviteCode, setNfcInviteCode] = useState<string | null>(() => parseNfcInviteCodeFromPath());
  const [pendingSignupInvite, setPendingSignupInvite] = useState<{
    code: string;
    inviterName: string;
    inviterHandle: string;
  } | null>(null);
  const pendingSignupInviteRef = useRef(pendingSignupInvite);
  pendingSignupInviteRef.current = pendingSignupInvite;
  const lastPathRef = useRef(window.location.pathname);

  const navigatePath = useCallback((path: string, replace = false) => {
    lastPathRef.current = path;
    if (replace) window.history.replaceState({}, '', path);
    else window.history.pushState({}, '', path);
  }, []);

  useEffect(() => {
    const syncFromAddress = () => {
      const { pathname } = window.location;
      // BackLayer pushes state on the same URL to guard dialogs/recovery codes: ignore same-path pops
      if (pathname === lastPathRef.current || pendingSignupInviteRef.current) return;
      lastPathRef.current = pathname;
      setViewingWelcome(isWelcomePath(pathname));
      setNfcInviteCode(parseNfcInviteCodeFromPath());
      const route = parseUnauthedRoute(pathname);
      setUnauthedScreen(route.screen);
      setAuthInitialMode(route.mode);
    };
    window.addEventListener('popstate', syncFromAddress);
    return () => window.removeEventListener('popstate', syncFromAddress);
  }, []);

  // Core App Data (loaded from live backend!)
  const [activeTab, setActiveTab] = useState<TabId>('today');
  const [tabSlideDir, setTabSlideDir] = useState<number>(0);
  const [tabDragX, setTabDragX] = useState<number>(0);
  const tabSwipeRef = useRef<{
    id: number;
    x: number;
    y: number;
    t: number;
    axis: 'x' | 'y' | null;
  } | null>(null);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [feedCursor, setFeedCursor] = useState<number | null>(null);
  const [hasMoreFeed, setHasMoreFeed] = useState(false);
  /** The page of older posts that is wanted: it stays wanted when the person turns back before it is here. */
  const [olderFrom, setOlderFrom] = useState<number | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(DEFAULT_PREFS);
  // null until the server has sent the first prompt
  const [dailyPrompt, setDailyPrompt] = useState<DailyPrompt | null>(null);
  const [promptExpiresAt, setPromptExpiresAt] = useState(0);
  const [updateReady, setUpdateReady] = useState(false);
  const [newBitsReady, setNewBitsReady] = useState(false);
  const [needsRegPush, setNeedsRegPush] = useState(false);

  useEffect(() => {
    if (!currentUser) {
      setNeedsRegPush(false);
      return;
    }
    setNeedsRegPush(registrationNeedsPushFor(currentUser.id) && checkPushGate().status === 'ready');
  }, [currentUser]);

  const handleTurnOnRegPush = () => {
    playSoftTap();
    // Call synchronously in the tap handler to preserve iOS Safari PWA user activation.
    const promise = enablePushWithGesture(
      () => bitsApi.getPushKey().then((r) => r.publicKey),
      (sub) => bitsApi.subscribePush(sub),
      false
    );
    void promise
      .then((res) => {
        if (res === 'enabled') {
          clearRegistrationNeedsPush();
          setNeedsRegPush(false);
          showToast('Notifications are on');
        } else if (res === 'denied') {
          clearRegistrationNeedsPush();
          setNeedsRegPush(false);
          showToast('Notifications were blocked. You can turn them on in settings.');
        } else {
          showToast('Could not turn on notifications right now.');
        }
      })
      .catch(() => {
        showToast('Could not turn on notifications right now.');
      });
  };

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
  const [promptViewer, setPromptViewer] = useState<{
    key: number;
    index: number;
    replyId?: string;
    fromActivity?: boolean;
  } | null>(null);
  const [promptCaptureCtx, setPromptCaptureCtx] = useState<PromptCaptureContext | null>(null);
  const [pushedScreens, setPushedScreens] = useState<PushedScreen[]>([]);
  // The newest state of every post that was opened on its own; null once it is gone
  const [openedPosts, setOpenedPosts] = useState<Record<string, FeedPost | null>>({});
  const [commentsPostId, setCommentsPostId] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  /** Counts how often comments were opened, and which comment a notification was about */
  const [commentsOpening, setCommentsOpening] = useState<{ key: number; commentId?: string }>({ key: 0 });
  /** What a notification or the address asks for, until it can be shown */
  const [wanted, setWanted] = useState<OpenRequest | null>(requestFromAddress);
  const [showNfcSheet, setShowNfcSheet] = useState(false);
  const [showInvites, setShowInvites] = useState(false);
  const [activityVersion, setActivityVersion] = useState(0);
  const [showAccount, setShowAccount] = useState<AccountPage | null>(null);
  const [signInNote, setSignInNote] = useState<string | null>(null);
  const [codeTrouble, setCodeTrouble] = useState<CodeTrouble | null>(null);
  /** The menu of one of your posts, or of a friend */
  const [menu, setMenu] = useState<{ postId: string; friendId?: undefined } | { friendId: string; postId?: undefined } | null>(null);
  /** New entries in the activity list */
  const [unread, setUnread] = useState(0);
  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [showAvatarSheet, setShowAvatarSheet] = useState(false);
  const [composeContext, setComposeContext] = useState<ComposeContext | null>(null);
  const [studioSession, setStudioSession] = useState<StudioSession | null>(null);
  const [savedGifs, setSavedGifs] = useState<CommentGif[]>([]);
  const [gifMakerPost, setGifMakerPost] = useState<FeedPost | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** Asked over everything, before something is lost */
  const [question, setQuestion] = useState<Question | null>(null);
  const { ask: askWhatToDo, callOff, question: alreadyPosted } = useAlreadyPosted();
  const [outbox] = useState(() => new CommentOutbox());
  const [lostPosts] = useState(() => new LostPosts());
  /** Thrown away or changed, and then it turned out that it had been posted */
  const [outAfterAll, setOutAfterAll] = useState<SentPost | null>(null);
  const notice = useNotice(outbox, commentsPostId);
  // One for all: only one of the sheets that send something is open
  const { status: sendStatus, send, stop: stopSending, forget } = useSend();

  const toastTimerRef = useRef<number | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const wheelLockRef = useRef<number>(0);
  const lastCircleScrollRef = useRef<number>(0);
  const prevSlideRef = useRef<number>(0);
  const liveCursorRef = useRef<{ bootId: string; seq: number; version: string } | null>(null);
  const lastRefreshRef = useRef(0);
  const slideIdsRef = useRef<string[]>([]);
  const postsRef = useRef<FeedPost[]>([]);
  postsRef.current = posts;
  const feedCursorRef = useRef<number | null>(null);
  feedCursorRef.current = feedCursor;
  const openCommentsIdRef = useRef<string | null>(null);
  openCommentsIdRef.current = commentsPostId;
  const pushedScreensRef = useRef<PushedScreen[]>([]);
  pushedScreensRef.current = pushedScreens;
  const openedPostsRef = useRef<Record<string, FeedPost | null>>({});
  openedPostsRef.current = openedPosts;
  /** Numbers for everything that opens, so the same thing can open again while it still slides away */
  const screenKeyRef = useRef(0);
  const commentsKeyRef = useRef(0);
  const showingRef = useRef(0);
  const friendsMapRef = useRef<Record<string, Friend>>({});
  const unreadRef = useRef(0);
  unreadRef.current = unread;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  /** Takes everything off the screen that belongs to somebody who is not in the circle (any more). */
  const dropStrangers = useCallback((circle: Set<string>) => {
    const isKnown = (item: { authorId: string }) => circle.has(item.authorId);
    const withoutThem = (post: FeedPost): FeedPost => {
      const originalBy = post.replyingTo?.authorId;
      const hideOriginal = originalBy !== undefined && !circle.has(originalBy);
      const replies = post.replies.filter(isKnown);
      const fewer = post.replies.length - replies.length;
      if (!hideOriginal && fewer === 0) return post;
      return {
        ...post,
        ...(hideOriginal && { replyingTo: { originalInCircle: false } }),
        ...(fewer > 0 && { replies, commentCount: (post.commentCount ?? post.replies.length) - fewer }),
      };
    };
    const isKnownPost = (id: string) => {
      const post = openedPostsRef.current[id] ?? postsRef.current.find((p) => p.id === id);
      return post !== undefined && isKnown(post);
    };
    for (const post of [...postsRef.current, ...Object.values(openedPostsRef.current)]) {
      if (post && !isKnown(post)) outbox.postGone(post.id);
    }
    setPosts((prev) => prev.filter(isKnown).map(withoutThem));
    setOpenedPosts((prev) =>
      Object.fromEntries(Object.entries(prev).map(([id, p]) => [id, p && isKnown(p) ? withoutThem(p) : null]))
    );
    setPushedScreens((prev) =>
      prev.filter((s) => (s.postId !== undefined ? isKnownPost(s.postId) : circle.has(s.friendId)))
    );
    setCommentsPostId((prev) => (prev && isKnownPost(prev) ? prev : null));
    setGifMakerPost((prev) => (prev && isKnownPost(prev.id) ? prev : null));
    setDailyPrompt(
      (prev) =>
        prev && {
          ...prev,
          responses: prev.responses
            .filter(isKnown)
            .map((r) => ({ ...r, visualReplies: r.visualReplies.filter(isKnown) })),
        }
    );
  }, [outbox]);

  const loadCircle = useCallback(async (user: ApiUser) => {
    const { friends: circle } = await bitsApi.getCircle();
    const everyone = [
      apiUserToFriend(user, true),
      ...circle.map((f) => ({
        ...apiUserToFriend(f, false),
        metViaNfcDate: f.metViaNfcDate,
        mutualFriendIds: f.mutualFriendIds,
      })),
    ];
    const ids = new Set(everyone.map((f) => f.id));
    if (Object.keys(friendsMapRef.current).some((id) => !ids.has(id))) dropStrangers(ids);
    setFriends(everyone);
    return ids;
  }, [dropStrangers]);

  const loadPrompt = useCallback(async () => {
    const askedAt = Date.now(); // not when the answer came: on a slow line that would show more time than there is
    const { prompt } = await bitsApi.getTodayPrompt();
    const expiresAt = prompt ? askedAt + prompt.secondsRemaining * 1000 : 0;
    setDailyPrompt(
      prompt && {
        id: prompt.id,
        question: prompt.question,
        locked: prompt.locked,
        answeredBy: prompt.answeredBy,
        responses: prompt.responses,
      }
    );
    setPromptExpiresAt(expiresAt);
    return prompt && { ...prompt, expiresAt };
  }, []);

  /** Puts the newest page on top of what is loaded, keeping comments that were already opened. */
  const applyNewestPage = useCallback((page: Awaited<ReturnType<typeof bitsApi.getFeed>>) => {
    const known = new Map(postsRef.current.map((p) => [p.id, p]));
    const newest = page.posts.map((p) => ({
      ...p,
      isOlder: isPostOlder(p),
      replies: known.get(p.id)?.replies ?? [],
      videoReplies: known.get(p.id)?.videoReplies ?? [],
      commentsLoaded: known.get(p.id)?.commentsLoaded ?? false,
    }));
    if (page.hasMore && page.posts.some((p) => known.has(p.id))) {
      const oldestOnPage = Math.min(...page.posts.map((p) => p.createdAt ?? 0));
      setPosts([...newest, ...postsRef.current.filter((p) => (p.createdAt ?? 0) < oldestOnPage)]);
    } else {
      setPosts(newest);
      setFeedCursor(page.nextCursor);
      setHasMoreFeed(page.hasMore);
    }
    setNewBitsReady(false);
  }, []);

  /** Looks for bits friends shared since. They wait behind a pill, so the feed never jumps under a thumb. */
  const checkForNewBits = useCallback(async () => {
    const page = await bitsApi.getFeed(null, FEED_PAGE);
    const known = new Set(postsRef.current.map((p) => p.id));
    const looksAtEmptyDay = prevSlideRef.current === 0 && !postsRef.current.some((p) => !isPostOlder(p));
    if (looksAtEmptyDay || page.posts.every((p) => known.has(p.id))) {
      applyNewestPage(page);
    } else {
      setNewBitsReady(true);
    }
  }, [applyNewestPage]);

  /** Changes one post wherever it is shown: in the feed and opened on its own. */
  const changePost = useCallback((id: string, change: (post: FeedPost) => FeedPost) => {
    setPosts((prev) => prev.map((p) => (p.id === id ? change(p) : p)));
    setOpenedPosts((prev) => (prev[id] ? { ...prev, [id]: change(prev[id]) } : prev));
  }, []);

  const removePost = useCallback((id: string) => {
    outbox.postGone(id);
    setPosts((prev) => prev.filter((p) => p.id !== id));
    setOpenedPosts((prev) => ({ ...prev, [id]: null }));
    setPushedScreens((prev) => (prev.some((s) => s.postId === id) ? prev.filter((s) => s.postId !== id) : prev));
    setCommentsPostId((prev) => (prev === id ? null : prev));
  }, [outbox]);

  /** Fetches one post again, and its comments while they are open. */
  const reloadPost = useCallback(
    async (id: string) => {
      const [{ post }, open] = await Promise.all([
        bitsApi.getPost(id),
        openCommentsIdRef.current === id ? bitsApi.getComments(id) : null,
      ]).catch((err: unknown) => {
        if (noAccess(err)) removePost(id);
        throw err;
      });
      if (open) {
        outbox.saw(id, open.comments);
        if (openCommentsIdRef.current === id) setCommentsError(null);
      }
      changePost(id, (p) => ({
        ...post,
        isOlder: isPostOlder(post),
        replies: open?.comments ?? p.replies,
        videoReplies: open ? (open.videoReplies ?? []) : p.videoReplies,
        commentsLoaded: open ? true : p.commentsLoaded,
      }));
    },
    [changePost, outbox, removePost]
  );

  /** For somebody who is looking at it and asked for that: says so when it is gone. */
  const refreshPost = useCallback(async (id: string) => {
    try {
      await reloadPost(id);
    } catch (err) {
      if (!noAccess(err)) throw err;
      showToast(GONE); // it is off the screen already
    }
  }, [reloadPost, showToast]);

  const lookForLostPosts = useCallback(async () => {
    const found = await lostPosts.look();
    if (found.length === 0) return;
    setPosts((prev) => {
      const isNew = (p: SentPost) => !prev.some((q) => q.id === p.id);
      return [...prev, ...found.filter(isNew).map(withoutComments)].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    });
    setOutAfterAll(found[0]);
  }, [lostPosts]);

  const refreshAll = useCallback(
    async (user: ApiUser) => {
      lastRefreshRef.current = Date.now();
      await Promise.all([loadCircle(user), loadPrompt(), checkForNewBits()]);
    },
    [loadCircle, loadPrompt, checkForNewBits]
  );

  const hydrateUserData = useCallback(
    async (user: ApiUser) => {
      openDrafts(user.id);
      outbox.open(user.id);
      const [page, { prefs }, gifsRes] = await Promise.all([
        bitsApi.getFeed(null, FEED_PAGE),
        bitsApi.getNotifPrefs(),
        bitsApi.getSavedGifs().catch(() => ({ gifs: [] as CommentGif[] })),
        loadCircle(user),
        loadPrompt(),
      ]);
      applyNewestPage(page);
      setNotifPrefs(prefs);
      setSavedGifs(gifsRes.gifs ?? []);
      lastRefreshRef.current = Date.now();
    },
    [loadCircle, loadPrompt, applyNewestPage, outbox]
  );

  useEffect(() => void registerBitsServiceWorker(), []);

  // Notifications on this phone belong to a sign-in: renewed at every start, and after signing in
  const signedInId = currentUser?.id;
  const signedInAs = currentUser?.handle;
  useEffect(() => setCodeTrouble(signedInAs ? codeTroubleOf(signedInAs) : null), [signedInAs]);
  useEffect(() => {
    if (!signedInId) return;
    const link = () => void linkPushToSignIn(signedInId);
    link();
    onOthersSignedOut(link);
  }, [signedInId]);

  // Fixes H-P2-5: completely clear all user-scoped in-memory state on logout so zero data flashes to next user!
  const endSession = useCallback((keepWords = false) => {
    getMediaCache().clearAll();
    outbox.clear();
    lostPosts.clear();
    callOff();
    setOutAfterAll(null);
    if (!keepWords) {
      clearDrafts();
      codeIsSaved();
    }
    setQuestion(null);
    liveCursorRef.current = null;
    prevSlideRef.current = 0;
    setCurrentUser(null);
    setFriends([]);
    setPosts([]);
    setFeedCursor(null);
    setHasMoreFeed(false);
    setActiveSlideIndex(0);
    setActiveTab('today');
    setPushedScreens([]);
    setOpenedPosts({});
    setCommentsPostId(null);
    setPromptViewer(null);
    setPromptCaptureCtx(null);
    setShowNfcSheet(false);
    setShowInvites(false);
    setShowAccount(null);
    setShowSettingsSheet(false);
    setShowAvatarSheet(false);
    setMenu(null);
    setUnread(0);
    setComposeContext(null);
    setStudioSession(null);
    setSavedGifs([]);
    setGifMakerPost(null);
    forget();
    setNotifPrefs(DEFAULT_PREFS);
    setDailyPrompt(null);
    setPromptExpiresAt(0);
    setUpdateReady(false);
    setNewBitsReady(false);
    setStudioSession(null);
    setViewingWelcome(false);
    setUnauthedScreen('auth');
    setAuthInitialMode('login');
    if (window.location.pathname === '/' || isAuthOrWelcomePath(window.location.pathname)) {
      navigatePath('/signin', true);
    }
  }, [callOff, forget, lostPosts, navigatePath, outbox]);

  /** It was changed here, the answer got lost and nobody sends it again: only the new password helps. */
  const askForNewPassword = useCallback(() => {
    endSession(true);
    setSignInNote('Your password was changed. Sign in with the new one.');
  }, [endSession]);

  // Restore the session. Only the server's own "not signed in" counts as signed out: without a connection
  // the app waits and keeps trying, instead of showing the sign-in screen to someone who is signed in.
  useEffect(() => {
    if (!booting) return;
    let active = true;
    const attempt = async () => {
      try {
        const [health, user] = await Promise.all([
          bitsApi.health().catch(() => null),
          bitsApi
            .me()
            .then((me) => me.user)
            .catch((err: unknown) => {
              if (isSignedOut(err)) return null;
              throw err;
            }),
        ]);
        if (user) await hydrateUserData(user);
        else clearDrafts(); // signed out while the app was closed
        if (!active) return;
        setFirstAccount(health?.firstAccount === true);
        setWritesCaptions(health?.writesCaptions === true);
        setCurrentUser(user);
        setBooting(false);
      } catch (err) {
        if (!active) return;
        if (isPasswordChanged(err)) {
          askForNewPassword();
          setBooting(false);
          return;
        }
        throw err;
      }
    };
    const trying = keepTrying(attempt, {
      // A wifi that wants a sign-in first answers too, but not with an error
      onFail: (err) => setStartProblem(err instanceof BitsApiError && err.status >= 400 ? 'bits' : 'connection'),
    });
    starting.current = trying;
    return () => {
      active = false;
      trying.stop();
    };
  }, [booting, hydrateUserData, askForNewPassword]);

  // "Just now" stops being true while the app stays open
  useEffect(() => {
    const id = window.setInterval(() => {
      setPosts(freshPosts);
      setOpenedPosts((prev) => {
        const opened = Object.values(prev).filter((p): p is FeedPost => p !== null);
        const fresh = freshPosts(opened);
        return fresh === opened ? prev : { ...prev, ...Object.fromEntries(fresh.map((p) => [p.id, p])) };
      });
      setDailyPrompt(freshPrompt);
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // GC Hub-style background /api/live poller for graceful update & version-change detection
  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    let timer = 0;
    let asking: Trying | null = null;

    const poll = async () => {
      try {
        const since = liveCursorRef.current
          ? `${liveCursorRef.current.bootId}:${liveCursorRef.current.seq}`
          : undefined;
        const res = await bitsApi.pollLive(since);
        if (!active) return;

        const before = liveCursorRef.current;
        if (
          (before && before.version !== res.version) ||
          res.events.some((e) => e.type === 'hub.update_ready')
        ) {
          setUpdateReady(true);
        }
        const happened = new Set(res.events.map((e) => e.type));
        const newFriend = happened.has('circle.connected');
        setUnread(res.unread);
        if (
          res.events.some((e) =>
            ['feed.new_post', 'post.comments', 'post.updated', 'post.deleted', 'circle.connected', 'circle.disconnected', 'prompt.triggered', 'prompt.answers'].includes(e.type)
          )
        ) {
          setActivityVersion((v) => v + 1);
        }
        const changed = new Set<string>();
        for (const { type, payload } of res.events) {
          const postId = String(payload?.postId);
          if (type === 'post.deleted') {
            if (openCommentsIdRef.current === postId || lastOf(pushedScreensRef.current)?.postId === postId) {
              showToast('This post was deleted');
            }
            removePost(postId);
          }
          if (type === 'post.updated' || type === 'post.comments') changed.add(postId);
        }
        // Somebody changed their name or picture, perhaps you on another device
        const profileChanged = happened.has('profile.updated');
        const me = profileChanged || (before && res.reset) ? (await bitsApi.me()).user : currentUser;
        if ((before && res.reset) || happened.has('circle.disconnected')) {
          await refreshAll(me);
          const open = openCommentsIdRef.current;
          if (open) await reloadPost(open).catch(() => {});
        } else {
          const shown = new Set([...postsRef.current.map((p) => p.id), ...Object.keys(openedPostsRef.current)]);
          await Promise.allSettled([...shown].filter((id) => changed.has(id)).map(reloadPost));
          if (newFriend || profileChanged) await loadCircle(me);
          if (newFriend || res.events.some((e) => e.type === 'feed.new_post' && e.payload?.authorId !== currentUser.id)) {
            await checkForNewBits();
          }
          if (happened.has('prompt.triggered')) {
            const prompt = await loadPrompt();
            const left = prompt?.locked ? secondsUntil(prompt.expiresAt) : 0; // it can be over, or answered elsewhere
            if (left > 0) showToast(`Daily Prompt · ${formatCountdown(left)} to answer`);
          } else if (happened.has('prompt.answers')) await loadPrompt();
        }
        if (outbox.hasQuestions()) void outbox.check();
        lookForLostPosts().catch(() => {}); // next time then
        // Only now: after a failed request the same events are handled again
        liveCursorRef.current = { bootId: res.bootId, seq: res.seq, version: res.version };
        // Last, because it starts this effect over: any earlier, and while a request above keeps failing
        // the app would ask again and again without a pause
        if (active) setCurrentUser(me);
      } catch (err) {
        if (active && isSignedOut(err)) {
          endSession(); // signed out on another phone, or the password changed
          showToast('You were signed out');
          return;
        }
        if (active && isPasswordChanged(err)) return askForNewPassword();
        throw err; // no connection or a restart: try again quietly
      }
      if (active) {
        const delay = document.visibilityState === 'visible' ? 5000 : 30000;
        timer = window.setTimeout(ask, delay);
      }
    };
    const ask = () => void (asking = keepTrying(poll, { shortestMs: 5000 }));
    ask();

    // Coming back to the app after a while: re-check today's cutoff immediately, then catch up from server
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setPosts(freshPosts);
      setDailyPrompt(freshPrompt);
      if (Date.now() - lastRefreshRef.current < 20_000) return;
      refreshAll(currentUser).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      asking?.stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [currentUser, loadCircle, loadPrompt, checkForNewBits, refreshAll, reloadPost, removePost, endSession, askForNewPassword, showToast, outbox, lookForLostPosts]);

  // Once the 10 minutes are up the answers open for everybody, also while the app stays open
  const lockedUntil = dailyPrompt?.locked ? promptExpiresAt : null;
  useEffect(() => {
    if (lockedUntil === null) return;
    let opening: Trying | null = null;
    const timer = window.setTimeout(
      () => (opening = keepTrying(loadPrompt)),
      Math.max(0, lockedUntil - Date.now()) + 1000 // the time that is left comes in whole seconds
    );
    return () => {
      window.clearTimeout(timer);
      opening?.stop();
    };
  }, [lockedUntil, loadPrompt]);

  const friendsMap = useMemo(() => {
    const map: Record<string, Friend> = {};
    for (const f of friends) map[f.id] = f;
    return map;
  }, [friends]);
  friendsMapRef.current = friendsMap;

  const you = currentUser ? friendsMap[currentUser.id] ?? apiUserToFriend(currentUser, true) : null;
  const todayPosts = useMemo(() => posts.filter((p) => !isPostOlder(p)), [posts]);
  const olderPosts = useMemo(() => posts.filter((p) => isPostOlder(p)), [posts]);

  // Feed slides: [Today's bits] -> ["You're all caught up" checkpoint] -> [Older posts]
  const caughtUpSlideIdx = todayPosts.length;
  /** There may be more from today on the next page: then nobody is caught up yet. */
  const todayIsComplete = !hasMoreFeed || olderPosts.length > 0;

  // Posts can appear or vanish above the one in view: keep that one in place
  useLayoutEffect(() => {
    const before = slideIdsRef.current;
    const slideIds = [...todayPosts.map((p) => p.id), todayIsComplete ? CAUGHT_UP : WAITING, ...olderPosts.map((p) => p.id)];
    if (todayIsComplete && hasMoreFeed) slideIds.push(WAITING);
    slideIdsRef.current = slideIds;
    const el = feedRef.current;
    const at = prevSlideRef.current;
    if (!el) return;
    const isFirstOfTheDay = at === 0 && before[0] === CAUGHT_UP && slideIds[0] !== CAUGHT_UP;
    // The one in view may be gone itself: then the next one that is still there, or else the last
    const next = before.slice(at).find((id) => slideIds.includes(id)) ?? slideIds[todayPosts.length];
    // Whoever waits for older posts gets to see the first one that comes
    const waitedFor = before[at] === WAITING ? slideIds.findIndex((id) => !before.includes(id)) : -1;
    const now =
      before.length === 0 ? at : isFirstOfTheDay ? 0 : waitedFor >= 0 ? waitedFor : slideIds.indexOf(next);
    // Left alone, the browser would hold on to the slide that has moved down, and hide what came above it
    if (now === at && !isFirstOfTheDay && waitedFor < 0) return;
    prevSlideRef.current = now;
    setActiveSlideIndex(now);
    el.scrollTo({ top: now * el.clientHeight, behavior: 'instant' });
  }, [todayPosts, olderPosts, hasMoreFeed, todayIsComplete]);

  // The feed starts at the top again after another tab
  useEffect(() => {
    if (activeTab === 'today') return;
    prevSlideRef.current = 0;
    setActiveSlideIndex(0);
  }, [activeTab]);
  const totalSlides = todayPosts.length + 1 + olderPosts.length;
  const lastSlide = hasMoreFeed && todayIsComplete ? totalSlides : totalSlides - 1; // one more, where the older ones are waited for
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
    if (activeSlideIndex >= totalSlides - 3) setOlderFrom(feedCursor);
  }, [activeSlideIndex, todayPosts, olderPosts, feedCursor, totalSlides]);

  const older = useTrying(hasMoreFeed && olderFrom === feedCursor ? feedCursor : null, async () => {
    const page = await bitsApi.getFeed(feedCursor, FEED_PAGE);
    if (feedCursorRef.current !== feedCursor) return; // signed out, or the feed began anew meanwhile
    setPosts((prev) => {
      const seen = new Set(prev.map((x) => x.id));
      return [...prev, ...page.posts.filter((p) => !seen.has(p.id)).map(withoutComments)];
    });
    setFeedCursor(page.nextCursor);
    setHasMoreFeed(page.hasMore);
  });
  const feedEnd = (
    <div className="detent-slide h-full w-full bg-[var(--bg-grouped)]">
      <FeedEnd failed={older.failed} onTry={older.tryNow} />
    </div>
  );

  const hasUserAnsweredPrompt = currentUser
    ? Boolean(dailyPrompt?.responses.some((r) => r.authorId === currentUser.id))
    : false;

  // Stable memoized callbacks so React.memo(FeedCard) avoids re-renders at 120Hz (Fixes M-P2-2!)
  const openProfile = useCallback((fid: string, fromActivity = false) => {
    const screens = pushedScreensRef.current;
    if (lastOf(screens)?.friendId === fid) return;
    pauseVoicePlayback();
    // From a post back to the profile it was opened from, instead of the same profile twice
    const isBelow =
      screens.length > 1
        ? screens[screens.length - 2].friendId === fid
        : screens.length === 1 && activeTab === 'you' && friendsMapRef.current[fid]?.isYou;
    setPushedScreens(
      isBelow ? screens.slice(0, -1) : [...screens, { key: ++screenKeyRef.current, friendId: fid, fromActivity }]
    );
  }, [activeTab]);
  const handleSelectFriend = useCallback((fid: string) => {
    if (friendsMapRef.current[fid]) openProfile(fid);
  }, [openProfile]);

  const openPostMenu = useCallback((postId: string) => setMenu({ postId }), []);

  const handleStartVideoReply = useCallback((p: FeedPost, authorName: string) => {
    setComposeContext({
      mode: 'video-reply',
      replyingTo: {
        postId: p.id,
        authorId: p.authorId,
        authorName: authorName === 'Your' ? 'yourself' : authorName,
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
    const clamped = Math.max(0, Math.min(lastSlide, targetIdx));
    el.scrollTo({ top: clamped * el.clientHeight, behavior: scrollMotion() });
  }, [lastSlide]);

  // Non-passive wheel listener for desktop mouse testing (avoids React passive onWheel warning! Fixes F8)
  useEffect(() => {
    const el = feedRef.current;
    if (!el || activeTab !== 'today') return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 18) return;
      const talk = (e.target as Element).closest('[data-talk-text]');
      const unread = !talk ? 0 : e.deltaY > 0 ? talk.scrollHeight - talk.clientHeight - talk.scrollTop : talk.scrollTop;
      if (unread > 1) return; // a long Talk is read to its end first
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
    const clamped = Math.max(0, Math.min(lastSlide, idx));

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

  /** Up to the newest bit. From there the same tap looks for newer ones. */
  const goToTop = () => {
    if (activeSlideIndex === 0) feedRefresh.refresh();
    else snapToSlide(0);
  };

  const handleTabChange = (next: TabId) => {
    playSoftTap();
    const wasToday = activeTab === 'today';
    if (next !== activeTab) {
      pauseVoicePlayback();
      const prevIdx = TAB_ORDER.indexOf(activeTab);
      const nextIdx = TAB_ORDER.indexOf(next);
      setTabSlideDir(nextIdx > prevIdx ? 1 : -1);
    }
    setActiveTab(next);
    setDockVisible(true);
    if (next === 'today' && wasToday) goToTop();
  };

  const handleTabSwipeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || hasSheetOpen || visibleScreens.length > 0) return;
    if (e.pointerType === 'touch' && e.clientX < 18) return; // preserve iOS edge back-swipe
    const target = e.target as HTMLElement | null;
    if (target?.closest('[role="slider"], input, textarea, [data-no-tab-swipe="true"]')) return;
    tabSwipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), axis: null };
  };

  const handleTabSwipeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = tabSwipeRef.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.axis === null) {
      if (Math.hypot(dx, dy) < 12) return;
      s.axis = Math.abs(dx) > Math.abs(dy) * 1.35 ? 'x' : 'y';
    }
    if (s.axis !== 'x') return;
    const idx = TAB_ORDER.indexOf(activeTab);
    const atEdge = (idx === 0 && dx > 0) || (idx === TAB_ORDER.length - 1 && dx < 0);
    const nextDrag = atEdge
      ? Math.max(-36, Math.min(36, dx * 0.2))
      : Math.max(-110, Math.min(110, dx * 0.65));
    setTabDragX(nextDrag);
  };

  const finishTabSwipe = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const s = tabSwipeRef.current;
    if (!s || s.id !== e.pointerId) return;
    tabSwipeRef.current = null;
    setTabDragX(0);
    if (cancelled || s.axis !== 'x') return;
    const dx = e.clientX - s.x;
    const dt = Math.max(1, Date.now() - s.t);
    const vx = Math.abs(dx) / dt;
    if (Math.abs(dx) < 56 && !(Math.abs(dx) >= 28 && vx >= 0.35)) return;
    const dir = dx < 0 ? 1 : -1;
    const nextIdx = TAB_ORDER.indexOf(activeTab) + dir;
    if (nextIdx >= 0 && nextIdx < TAB_ORDER.length) {
      handleTabChange(TAB_ORDER[nextIdx]);
    }
  };

  // Lazy-load comments ONLY when user taps the comments button (supports pushed Original Bit too! Fixes F10)
  const handleOpenComments = useCallback(async (post: SentPost & { commentsLoaded?: boolean }, commentId?: string) => {
    const key = ++screenKeyRef.current;
    const isOpen = () => commentsKeyRef.current === key;
    commentsKeyRef.current = key;
    setCommentsPostId(post.id);
    setCommentsOpening({ key, commentId });
    setCommentsLoading(!post.commentsLoaded || commentId !== undefined);
    setCommentsError(null);
    if (unreadRef.current > 0) {
      bitsApi.markActivityRead({ postId: post.id }).then((res) => setUnread(res.unread), () => {});
    }
    try {
      const { comments, videoReplies } = await bitsApi.getComments(post.id);
      outbox.saw(post.id, comments);
      const nextVideoReplies = videoReplies ?? [];
      changePost(post.id, (p) => ({
        ...p,
        replies: comments,
        videoReplies: nextVideoReplies,
        commentCount: comments.length + nextVideoReplies.length,
        commentsLoaded: true,
      }));
    } catch (err) {
      if (noAccess(err)) {
        removePost(post.id);
        showToast(GONE);
      } else if (isOpen()) setCommentsError(messageOf(err));
    } finally {
      if (isOpen()) setCommentsLoading(false);
    }
  }, [changePost, outbox, removePost, showToast]);

  outbox.events = {
    listed: (postId, comments, videoReplies) =>
      changePost(postId, (p) => {
        const nextVideoReplies = videoReplies ?? p.videoReplies ?? [];
        return {
          ...p,
          replies: comments,
          videoReplies: nextVideoReplies,
          commentCount: comments.length + nextVideoReplies.length,
          commentsLoaded: true,
        };
      }),
    posted: (postId, comment, { name, standsAlone }) => {
      changePost(postId, (p) => {
        if (!p.commentsLoaded || p.replies.some((r) => r.id === comment.id)) return p; // the live update was faster
        const replies = [...p.replies, comment];
        const vrCount = p.videoReplies?.length ?? 0;
        return { ...p, replies, commentCount: Math.max(p.commentCount ?? 0, replies.length + vrCount) };
      });
      if (standsAlone) showToast('The comment you answered was just deleted, so yours stands on its own.');
      else if (commentsPostId !== postId) showToast(`Your ${name} is posted`);
      if (commentsPostId !== postId) reloadPost(postId).catch(() => {}); // how many there are now
    },
    deleted: (postId, commentId) => handleCommentDeleted(postId, commentId),
    gone: removePost,
  };

  const handleCommentDeleted = (postId: string, commentId: string, commentCount?: number) =>
    changePost(postId, (p) => {
      const replies = p.replies.filter((r) => r.id !== commentId);
      const vrCount = p.videoReplies?.length ?? 0;
      return { ...p, replies, commentCount: commentCount ?? replies.length + vrCount };
    });

  /** Puts a post that was just shared at the top of the feed and shows it. */
  const showOwnNewPost = (post: SentPost, message: string | null) => {
    setPosts((prev) => [withoutComments(post), ...prev.filter((p) => p.id !== post.id)]);
    if (post.type === 'video-reply' && post.replyingTo?.postId) {
      reloadPost(post.replyingTo.postId).catch(() => {});
    }
    setPushedScreens([]);
    setActiveTab('today');
    setDockVisible(true);
    window.setTimeout(() => snapToSlide(0), 60);
    if (message) showToast(message);
  };

  /** Uploads what exists only on this phone: once, also when sending has to be tried again. */
  const uploadOnce = (job: SendJob, url: string | undefined, kind: 'photo' | 'video' | 'audio', more: {
    proxyDataUrl?: string;
    onProgress?: (fraction: number) => void;
  } = {}) =>
    job.once(`${kind} ${url}`, () => uploadLocalMediaIfNeeded(url, kind, more.proxyDataUrl, more.onProgress, job.signal));

  /** What was made is thrown away, also what could not be sent. */
  const discardSending = () => {
    forget();
    lostPosts.giveUp();
    if (!currentUser || !lostPosts.hasQuestions()) return;
    pause(1000).then(lookForLostPosts).catch(() => {}); // it may still be on its way
  };

  const createPost = async (job: SendJob, post: Parameters<typeof lostPosts.create>[0], posted: string) => {
    const { item, choice, deletedId }: Settled<SentPost> = await lostPosts.create(post, job, askWhatToDo);
    if (deletedId) removePost(deletedId);
    showOwnNewPost(
      item,
      choice === 'words' ? `${post.type === 'discussion' ? 'Words' : 'Caption'} changed` : choice === 'leave' ? null : posted
    );
  };

  // Each of these resolves to whether it went out. If not, the open sheet says why and offers to try again.
  const handlePublishDiscussion = (text: string, voiceMemo?: VoiceRecording) =>
    send({ type: 'discussion', made: voiceMemo?.audioUrl, words: text }, async (job) => {
      const audio = await uploadOnce(job, voiceMemo?.audioUrl, 'audio', job);
      await createPost(job, {
        type: 'discussion',
        text: text || undefined,
        voiceMemo: voiceMemo && {
          audioKey: audio.mediaKey,
          durationSec: voiceMemo.durationSec,
          bars: voiceMemo.bars,
        },
      }, 'Posted Talk to your circle');
    });

  const handlePublishPhoto = (mediaUrl: string, caption: string, proxyDataUrl?: string) =>
    send({ type: 'photo', made: mediaUrl, words: caption }, async (job) => {
      const uploaded = await uploadOnce(job, mediaUrl, 'photo', { proxyDataUrl, onProgress: job.onProgress });
      await createPost(job, {
        type: 'photo',
        mediaKey: uploaded.mediaKey,
        proxyDataUrl,
        caption: caption || undefined,
      }, 'Posted photo');
    });

  const handlePublishVideoQuick = (
    video: CapturedVideo,
    caption: string,
    replyingTo?: ComposeContext['replyingTo']
  ) =>
    send({ type: `video ${replyingTo?.postId}`, made: { video: video.videoUrl }, words: caption }, async (job) => {
      const [posterUp, videoUp] = await Promise.all([
        uploadOnce(job, video.posterUrl, 'photo'),
        uploadOnce(job, video.videoUrl, 'video', job),
      ]);
      await createPost(job, {
        type: replyingTo ? 'video-reply' : 'video',
        mediaKey: posterUp.mediaKey,
        videoKey: videoUp.mediaKey,
        durationSec: video.durationSec,
        caption: caption || undefined,
        replyingToPostId: replyingTo?.postId,
      }, replyingTo ? 'Posted video reply' : 'Posted video');
    });

  // The edits are already in the finished video, so no videoEdit goes along for the feed to add again.
  const handleStudioPublish = async (finished: StudioPublishPayload): Promise<boolean> => {
    if (!studioSession) return false;
    const { videoUrl, posterUrl, durationSec, caption } = finished;
    const { replyingTo } = studioSession;
    const posted = await send(
      { type: `video ${replyingTo?.postId}`, made: { video: videoUrl, poster: posterUrl, durationSec }, words: caption },
      async (job) => {
        const [posterUp, videoUp] = await Promise.all([
          uploadOnce(job, posterUrl, 'photo'),
          uploadOnce(job, videoUrl, 'video', job),
        ]);
        await createPost(
          job,
          {
            type: replyingTo ? 'video-reply' : 'video',
            mediaKey: posterUp.mediaKey,
            videoKey: videoUp.mediaKey,
            durationSec,
            caption: caption || undefined,
            replyingToPostId: replyingTo?.postId,
          },
          'Posted video'
        );
      }
    );
    if (posted) {
      if (currentUser) void clearPostDraft(currentUser.id, postDraftSlot(replyingTo));
      setStudioSession(null);
      setComposeContext(null);
    }
    return posted;
  };

  const commentsRefresh = useRefresh(async () => {
    const id = openCommentsIdRef.current;
    if (id) await refreshPost(id);
  });

  const feedRefresh = useRefresh(async () => {
    if (!currentUser) return;
    const [page] = await Promise.all([bitsApi.getFeed(null, FEED_PAGE), loadCircle(currentUser), loadPrompt()]);
    const isAtTop = prevSlideRef.current === 0; // if not, they went on to another post meanwhile
    applyNewestPage(page);
    if (isAtTop) window.setTimeout(() => snapToSlide(0), 60); // the post in view would stay in view otherwise
  });

  const circleRefresh = useRefresh(async () => currentUser && loadCircle(currentUser));
  const circleRef = useRef<HTMLDivElement>(null);

  const handlePostEdited = (post: SentPost) =>
    changePost(post.id, (p) => ({
      ...post,
      isOlder: isPostOlder(post),
      replies: p.replies,
      videoReplies: p.videoReplies,
      commentsLoaded: p.commentsLoaded,
    }));

  /** You are no longer friends: straight back to the circle, with nothing of theirs left anywhere. */
  const handleFriendRemoved = (friend: Friend) => {
    const others = friends.filter((f) => f.id !== friend.id);
    setMenu(null);
    setPushedScreens([]);
    setPromptViewer(null);
    setActiveTab('circle');
    setDockVisible(true);
    setFriends(others);
    dropStrangers(new Set(others.map((f) => f.id)));
    showToast(`${friend.firstName} is no longer in your circle`);
    if (currentUser) refreshAll(currentUser).catch(() => {}); // comment counts and shared friends changed too
  };

  const handlePromptItemDeleted = (id: string) => {
    setDailyPrompt(
      (prev) =>
        prev && {
          ...prev,
          responses: prev.responses
            .filter((r) => r.id !== id)
            .map((r) => ({ ...r, visualReplies: r.visualReplies.filter((v) => v.id !== id) })),
        }
    );
    loadPrompt().catch(() => {});
  };

  const closeScreen = ({ key }: PushedScreen) => {
    setPushedScreens((prev) => prev.filter((s) => s.key !== key));
  };

  /** Opens one post (or a scrollable profile feed starting on it) over whatever is on the screen; Back returns there. */
  const openPost = useCallback((
    post: FeedPost,
    {
      isOriginal = false,
      isNewest = false,
      fromActivity = false,
      profileFeed,
    }: {
      isOriginal?: boolean;
      isNewest?: boolean;
      fromActivity?: boolean;
      profileFeed?: ProfileFeedContext;
    } = {}
  ) => {
    const screens = pushedScreensRef.current;
    const known = postsRef.current.find((p) => p.id === post.id) ?? openedPostsRef.current[post.id];
    const newest = isNewest && known ? { ...post, replies: known.replies, commentsLoaded: known.commentsLoaded } : null;
    if (newest) changePost(post.id, () => newest);
    if (lastOf(screens)?.postId === post.id) return; // a double tap
    pauseVoicePlayback();
    setOpenedPosts((prev) => {
      const next = { ...prev };
      if (profileFeed) {
        for (const p of profileFeed.posts) {
          if (next[p.id] === undefined) {
            next[p.id] = postsRef.current.find((k) => k.id === p.id) ?? p;
          }
        }
      }
      next[post.id] = newest ?? known ?? post;
      return next;
    });
    setPushedScreens([
      ...screens,
      { key: ++screenKeyRef.current, postId: post.id, isOriginal, fromActivity, profileFeed },
    ]);
  }, [changePost]);

  const registerOpenedPosts = useCallback((incoming: FeedPost[]) => {
    setOpenedPosts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of incoming) {
        if (next[p.id] === undefined) {
          next[p.id] = postsRef.current.find((k) => k.id === p.id) ?? p;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const handleOpenPost = useCallback((post: FeedPost, profileFeed?: ProfileFeedContext) => {
    openPost(post, { profileFeed });
    // The profile may have been open for a while. Without a connection, what is on the phone will do.
    refreshPost(post.id).catch(() => {});
  }, [openPost, refreshPost]);

  const handleOpenOriginalPost = useCallback(async (postId: string) => {
    const existing = postsRef.current.find((p) => p.id === postId);
    if (existing) {
      openPost(existing, { isOriginal: true });
      return;
    }
    const screens = pushedScreensRef.current;
    try {
      const res = await bitsApi.getPost(postId);
      if (pushedScreensRef.current !== screens) return; // they went somewhere else meanwhile
      openPost(withoutComments(res.post), { isOriginal: true });
    } catch (err) {
      showToast(noAccess(err) ? GONE : messageOf(err));
    }
  }, [openPost, showToast]);

  const handleOpenVideoReply = useCallback(async (postId: string) => {
    const existing = postsRef.current.find((p) => p.id === postId) ?? openedPostsRef.current[postId];
    if (existing) {
      openPost(existing);
      refreshPost(postId).catch(() => {});
      return;
    }
    const screens = pushedScreensRef.current;
    try {
      const res = await bitsApi.getPost(postId);
      if (pushedScreensRef.current !== screens) return;
      openPost(withoutComments(res.post));
    } catch (err) {
      showToast(noAccess(err) ? GONE : messageOf(err));
    }
  }, [openPost, refreshPost, showToast]);

  /** What is opened from a notification is no longer new in the activity list. */
  const markSeen = useCallback(async (link: AppLink) => {
    if (link.kind === 'post') {
      setUnread((await bitsApi.markActivityRead({ postId: link.postId })).unread);
      return;
    }
    const wanted = JSON.stringify(link);
    const { notifications } = await bitsApi.getActivity();
    const ids = notifications
      .filter((n) => n.readAt === null && JSON.stringify(parseAppLink(n.url)) === wanted)
      .map((n) => n.id);
    if (ids.length > 0) setUnread((await bitsApi.markActivityRead({ ids })).unread);
  }, []);

  /** Shows what a notification, the activity list or the address asks for, over where the person is. */
  const show = useCallback(
    async ({ link, account, fromActivity }: OpenRequest, user: ApiUser) => {
      const key = ++screenKeyRef.current;
      showingRef.current = key;
      const isLatest = () => showingRef.current === key;
      const showFeed = (message?: string) => {
        setPushedScreens([]);
        setActiveTab('today');
        setDockVisible(true);
        if (message) showToast(message);
      };

      try {
        if (account && account !== user.id) {
          showToast('That was for another account on this phone.');
          return;
        }
        if (!(await closeSheets()) || !isLatest()) return;
        if (link) markSeen(link).catch(() => {}); // the number simply stays until next time
        if (!link) {
          showFeed();
        } else if (link.kind === 'post') {
          const { post } = await bitsApi.getPost(link.postId);
          if (!friendsMapRef.current[post.authorId]) await loadCircle(user); // a new friend
          if (!isLatest()) return;
          openPost(withoutComments(post), { isNewest: true, fromActivity });
          if (link.commentId || link.comments) void handleOpenComments(post, link.commentId);
        } else if (link.kind === 'friend') {
          const isKnown = friendsMapRef.current[link.friendId] || (await loadCircle(user)).has(link.friendId);
          if (!isLatest()) return;
          if (isKnown) openProfile(link.friendId, fromActivity);
          else showFeed(notAvailable('profile'));
        } else {
          const prompt = await loadPrompt();
          if (!isLatest()) return;
          const answers = prompt?.responses ?? [];
          const index = link.answerId ? answers.findIndex((r) => r.id === link.answerId) : 0;
          if (!prompt || index === -1) {
            showFeed(notAvailable(prompt ? 'answer' : 'Daily Prompt'));
          } else if (prompt.secondsRemaining > 0 && !answers.some((r) => r.authorId === user.id)) {
            setPromptCaptureCtx({ mode: 'answer', promptId: prompt.id, question: prompt.question, fromActivity });
          } else {
            setPromptViewer({ key, index, replyId: link.replyId, fromActivity });
            if (link.replyId && !answers[index].visualReplies.some((r) => r.id === link.replyId)) {
              showToast(notAvailable('reply'));
            }
          }
        }
      } catch (err) {
        if (!isLatest()) return;
        if (noAccess(err)) showFeed(notAvailable('post'));
        else showToast(messageOf(err));
      } finally {
        settleAddress(); // also when nothing opened: then it is the feed's again
      }
    },
    [handleOpenComments, loadCircle, loadPrompt, markSeen, openPost, openProfile, showToast]
  );

  useEffect(() => listenForOpenRequests(setWanted), []);
  useEffect(() => {
    if (!wanted || !currentUser || booting || nfcInviteCode) return;
    setWanted(null);
    void show(wanted, currentUser);
  }, [wanted, currentUser, booting, nfcInviteCode, show]);

  /** Back to the words or the recording that could not be posted, also without a connection. */
  const openUnsent = async (postId: string) => {
    const known = postsRef.current.find((p) => p.id === postId) ?? openedPostsRef.current[postId];
    if (!known) return setWanted({ link: { kind: 'post', postId, comments: true } });
    if (!(await closeSheets())) return;
    openPost(known);
    void handleOpenComments(known);
  };

  const openAfterAll = async (post: SentPost) => {
    if (!(await closeSheets())) return;
    setOutAfterAll(null);
    openPost(withoutComments(post));
  };

  const openPromptViewer = () => {
    playSoftTap();
    setPromptViewer({ key: ++screenKeyRef.current, index: 0 });
    loadPrompt().catch(() => {}); // friends may have answered since
  };

  const showNewBits = async () => {
    playSoftTap();
    try {
      applyNewestPage(await bitsApi.getFeed(null, FEED_PAGE));
      window.setTimeout(() => snapToSlide(0), 60);
    } catch {
      showToast('Could not load the new bits');
    }
  };

  // Fixes F2 & H-P2-3: upload real captured media & persist Daily Prompt answer/reply to server!
  const handlePromptCaptureComplete = async (payload: {
    mediaType: 'photo' | 'video';
    mediaUrl?: string;
    videoUrl?: string;
    durationSec?: number;
  }): Promise<boolean> => {
    if (!promptCaptureCtx) return false;
    const { promptId } = promptCaptureCtx;
    const target = promptCaptureCtx.mode === 'answer' ? null : promptCaptureCtx.responseId;
    const sent = await send({ type: `prompt ${promptId} ${target}`, made: payload }, async (job) => {
      const [photoUp, videoUp] = await Promise.all([
        uploadOnce(job, payload.mediaUrl, 'photo', payload.videoUrl ? {} : job),
        uploadOnce(job, payload.videoUrl, 'video', job),
      ]);
      const media = {
        mediaType: payload.mediaType,
        mediaKey: photoUp.mediaKey,
        videoKey: videoUp.mediaKey,
        clientId: job.clientId,
      };
      if (target === null) {
        const { response } = await bitsApi.postPromptResponse(promptId, {
          ...media,
          durationSec: payload.durationSec && Math.max(1, Math.round(payload.durationSec)),
        }).catch(mayBePosted);
        setDailyPrompt(
          (prev) =>
            prev && prev.id === promptId
              ? { ...prev, locked: false, responses: [response, ...prev.responses.filter((r) => r.id !== response.id)] }
              : prev
        );
        loadPrompt().catch(() => {}); // what friends answered is open now
        setPromptViewer({ key: ++screenKeyRef.current, index: 0 });
        showToast('Moment posted · Not added to your profile');
      } else {
        const { item: reply, choice, deletedId } = await sendOnce(job, askWhatToDo, {
          name: 'reply',
          create: async () => {
            const { reply: item, sentAs } = await bitsApi.postPromptVisualReply(target, media).catch(mayBePosted);
            return { item, sentAs };
          },
          remove: bitsApi.deletePromptReply,
        });
        const isOther = (v: { id: string }) => v.id !== reply.id && v.id !== deletedId;
        setDailyPrompt(
          (prev) =>
            prev && {
              ...prev,
              responses: prev.responses.map((r) =>
                r.id === target
                  ? { ...r, visualReplies: [...r.visualReplies.filter(isOther), reply] }
                  : r
              ),
            }
        );
        if (choice !== 'leave') showToast('Reply sent · Deleted when the next prompt drops');
      }
    });
    if (!sent) loadPrompt().catch(() => {}); // it may be closed, or an answer may be gone
    return sent;
  };

  const showOwnProfile = (user: ApiUser) => {
    setCurrentUser(user);
    setFriends((prev) => prev.map((f) => (f.id === user.id ? apiUserToFriend(user, true) : f)));
  };

  const handleUpdateOwnProfile = async (changes: { bio: string; currentVibe: string }): Promise<boolean> => {
    try {
      const { user } = await bitsApi.updateProfile(changes);
      showOwnProfile(user);
      showToast('Profile updated');
      return true;
    } catch {
      showToast('Could not update your profile');
      return false;
    }
  };

  const handleAvatarSaved = (user: ApiUser) => {
    showOwnProfile(user);
    setShowAvatarSheet(false);
    showToast(user.avatarUrl ? 'Profile picture saved' : 'Profile picture removed');
  };

  const handleUpdateNotifPrefs = async (patch: Partial<NotificationPrefs>) => {
    const before = notifPrefs;
    setNotifPrefs({ ...before, ...patch });
    try {
      const { prefs } = await bitsApi.updateNotifPrefs(patch);
      setNotifPrefs(prefs);
    } catch {
      setNotifPrefs(before);
      showToast('Could not save notification preference');
    }
  };

  const handleExportAllData = async () => {
    if (!currentUser) return;
    showToast('Collecting your data…');
    const yourPosts: SentPost[] = [];
    try {
      let cursor: number | null = null;
      do {
        const page = await bitsApi.getPostsBy(currentUser.id, cursor, 30);
        yourPosts.push(...page.posts);
        cursor = page.nextCursor;
      } while (cursor);
    } catch {
      showToast('Could not download your data. Try again.');
      return;
    }
    const bundle = {
      app: 'bits',
      exportedAt: new Date().toISOString(),
      account: currentUser,
      circle: friends.filter((f) => !f.isYou).map((f) => ({ name: f.name, handle: f.handle })),
      yourPosts,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bits-data-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      `Downloaded your account and ${yourPosts.length} ${yourPosts.length === 1 ? 'post' : 'posts'}. Photos and videos aren't in the file.`
    );
  };

  const handleLogout = () => {
    const comments = outbox.count();
    const lost = [
      comments > 0 && `${comments} ${comments === 1 ? "comment isn't" : "comments aren't"} posted yet`,
      hasPostDraft(currentUser?.id) && "a post draft isn't posted yet",
      getDraft('profile') !== undefined && "the changes to your profile aren't saved",
    ].filter(Boolean);
    if (lost.length === 0) return void signOut();
    const text = `${lost.join(', and ')}. Signing out throws that away.`;
    setQuestion({
      title: 'Sign out?',
      text: text[0].toUpperCase() + text.slice(1),
      confirmLabel: 'Sign out',
      cancelLabel: 'Stay signed in',
      onConfirm: () => void signOut(),
    });
  };

  const signOut = async () => {
    try {
      // Whoever holds this phone next must not see this account's notifications
      if (currentUser) await rememberPushBeforeSignOut(currentUser.id);
      const endpoint = await getCurrentEndpoint();
      if (endpoint) await bitsApi.unsubscribePush({ endpoint });
      await bitsApi.logout();
      endSession();
    } catch (err) {
      showToast(messageOf(err)); // still signed in: the server never heard about it
    }
  };

  /** The new version of bits. Words are kept on the phone meanwhile, a recording can't be. */
  const loadNewVersion = () => {
    if (!outbox.hasRecording()) return window.location.reload();
    setQuestion({
      title: 'Reload now?',
      text: "Your voice comment isn't posted yet, and reloading throws it away.",
      confirmLabel: 'Reload',
      cancelLabel: 'Not now',
      onConfirm: () => {
        outbox.forgetRecordings();
        window.location.reload();
      },
    });
  };

  // Fixes F10: resolve comments for BOTH feed posts AND posts opened on their own!
  const activeCommentsPost = commentsPostId
    ? posts.find((p) => p.id === commentsPostId) ?? openedPosts[commentsPostId] ?? null
    : null;
  const activeCommentsAuthor = activeCommentsPost ? friendsMap[activeCommentsPost.authorId] : null;

  const menuPost =
    menu?.postId !== undefined ? posts.find((p) => p.id === menu.postId) ?? openedPosts[menu.postId] : null;
  const menuFriend = menu?.friendId !== undefined ? friendsMap[menu.friendId] : null;

  const handleOpenGifMaker = useCallback((post: FeedPost) => {
    if (!post.videoUrl) return;
    setGifMakerPost(post);
  }, []);

  const handleGifCreated = useCallback(
    (gif: CommentGif, openComments: boolean) => {
      const targetPost = gifMakerPost;
      setSavedGifs((prev) => [gif, ...prev.filter((g) => g.id !== gif.id)]);
      setGifMakerPost(null);
      if (openComments && targetPost) {
        outbox.attach(targetPost.id, { type: 'gif', gif });
        void handleOpenComments(targetPost);
      } else {
        showToast('Saved to My GIFs');
      }
    },
    [gifMakerPost, outbox, handleOpenComments, showToast]
  );

  const handleDeleteSavedGif = useCallback(
    (gifId: string) => {
      setSavedGifs((prev) => prev.filter((g) => g.id !== gifId));
      void bitsApi
        .deleteSavedGif(gifId)
        .then(() => showToast('Removed from My GIFs'))
        .catch(() => {
          void bitsApi
            .getSavedGifs()
            .then(({ gifs }) => setSavedGifs(gifs))
            .catch(() => {});
          showToast('Could not remove GIF');
        });
    },
    [showToast]
  );

  const handleSaveCommentGif = useCallback(
    async (postId: string, commentId: string): Promise<boolean> => {
      try {
        const { gif } = await bitsApi.saveGifFromComment(postId, commentId);
        setSavedGifs((prev) => [gif, ...prev.filter((g) => g.id !== gif.id)]);
        showToast('Saved to My GIFs');
        return true;
      } catch (err: unknown) {
        showToast(err instanceof BitsApiError ? err.message : 'Could not save GIF');
        return false;
      }
    },
    [showToast]
  );

  const hasSheetOpen =
    showNfcSheet ||
    showInvites ||
    showAccount !== null ||
    Boolean(menuPost ?? menuFriend) ||
    composeContext !== null ||
    gifMakerPost !== null ||
    showSettingsSheet ||
    showAvatarSheet ||
    promptCaptureCtx !== null ||
    commentsPostId !== null;

  // Whatever lies under another screen must not play or make sound
  const screensCovered = hasSheetOpen || promptViewer !== null || studioSession !== null;
  const visibleScreens = pushedScreens.filter((s) =>
    s.postId !== undefined ? openedPosts[s.postId] : friendsMap[s.friendId]
  );
  const feedCovered = screensCovered || visibleScreens.length > 0;

  // Over everything, sheets and the sign-in screen included. Solid, as it may lie on a picture or on text
  const toastLayer = createPortal(
    <div className="pointer-events-none fixed top-14 inset-x-0 mx-auto w-full max-w-app px-4 z-[90] flex flex-col items-center gap-2 safe-top">
      <AnimatePresence>
        {toast && (
          <motion.div
            key="toast"
            initial={{ opacity: 0, y: -18, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -14, scale: 0.94 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            role="status"
            className="rounded-[20px] bg-[var(--bg-card)] border border-[var(--separator)] shadow-[var(--shadow-float)] px-4 py-2 text-[13px] font-semibold text-[var(--label-primary)] text-center max-w-[330px]"
          >
            {toast}
          </motion.div>
        )}
        {notice && currentUser && (
          <NoticeBar
            key={notice.id}
            text={notice.text}
            action={notice.postId ? { label: 'Open', onTap: () => void openUnsent(notice.postId!) } : undefined}
            onDismiss={() => outbox.dismiss(notice)}
          />
        )}
        {outAfterAll && !notice && (
          <NoticeBar
            key="after-all"
            text="Your post went out after all, although no answer came back. Friends can see it."
            action={{ label: 'Open', onTap: () => void openAfterAll(outAfterAll) }}
            onDismiss={() => setOutAfterAll(null)}
          />
        )}
        {codeTrouble && !notice && !outAfterAll && currentUser && (
          <NoticeBar
            key="code"
            text={
              codeTrouble === 'missing'
                ? 'You have no saved recovery code. Without one nobody can let you back in if you forget your password.'
                : 'Your old recovery code may not work any more. Make a new one.'
            }
            action={{
              label: 'Make one',
              onTap: () => {
                setCodeTrouble(null);
                setShowAccount('code');
              },
            }}
            onDismiss={() => setCodeTrouble(null)}
          />
        )}
      </AnimatePresence>
    </div>,
    document.body
  );

  // ===========================================================================
  // BOOT / NFC INVITE / LANDING / AUTH GATES
  // ===========================================================================
  if (booting) {
    return (
      <MobileShell surfaceMode={surfaceMode}>
        <div className="h-full w-full flex flex-col items-center justify-center gap-3 bg-[var(--bg-grouped)]">
          <BitsWordmark
            fontSize={36}
            accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
          />
          {startProblem ? (
            <div className="px-8 text-center space-y-1.5">
              <p className="text-[16px] font-semibold text-[var(--label-primary)]">
                {startProblem === 'bits' ? 'bits has a problem right now' : "bits can't connect"}
              </p>
              <p className="text-[13.5px] leading-snug text-[var(--label-secondary)]">
                {startProblem === 'bits' ? "It's not your internet." : 'Check your internet.'} bits keeps trying by itself.
              </p>
              <TryAgainButton
                onTry={() => starting.current?.now() ?? Promise.resolve()}
                className="mt-3 h-11 px-6 bg-[var(--accent)] text-[var(--accent-fg)] text-[14.5px]"
              />
            </div>
          ) : (
            <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
          )}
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
          myId={currentUser?.id ?? null}
          isFriend={(id) => Boolean(friendsMap[id])}
          onProceedToSignup={(inv, mode) => {
            setPendingSignupInvite(inv);
            setUnauthedScreen('auth');
            setAuthInitialMode(mode);
          }}
          onConnected={async (friendName) => {
            window.history.replaceState({}, '', '/');
            setNfcInviteCode(null);
            if (currentUser) await hydrateUserData(currentUser).catch(() => {}); // they are friends; the rest comes later
            showToast(`${friendName} is in your circle now`);
          }}
          onCancel={() => {
            navigatePath('/', true);
            setNfcInviteCode(null);
            setUnauthedScreen('landing');
          }}
        />
      </MobileShell>
    );
  }

  // Signed-in user visiting /welcome or /about explicitly -> show full Welcome website with "Open bits" CTA
  if (currentUser && you && viewingWelcome) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="fixed inset-0 w-full h-full overflow-y-auto overflow-x-hidden bg-[var(--bg-grouped)] text-[var(--label-primary)]">
          {toastLayer}
          <LandingPage
            accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
            signedIn
            onOpenApp={() => {
              navigatePath('/');
              setViewingWelcome(false);
            }}
            onGetStarted={() => {
              navigatePath('/');
              setViewingWelcome(false);
            }}
            onSignIn={() => {
              navigatePath('/');
              setViewingWelcome(false);
            }}
          />
        </div>
      </MotionConfig>
    );
  }

  // Unauthenticated -> Full Responsive Welcome Website (/ , /welcome) OR Sign Up (/signup) / Sign In (/signin)
  if (!currentUser || !you) {
    if (unauthedScreen === 'landing' && !pendingSignupInvite) {
      return (
        <MotionConfig reducedMotion="user">
          <div className="fixed inset-0 w-full h-full overflow-y-auto overflow-x-hidden bg-[var(--bg-grouped)] text-[var(--label-primary)]">
            {toastLayer}
            <LandingPage
              accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
              canCreateAccount={firstAccount || readWaitlistClaim() !== null}
              onGetStarted={() => {
                navigatePath('/signup');
                setAuthInitialMode('register');
                setUnauthedScreen('auth');
              }}
              onSignIn={() => {
                navigatePath('/signin');
                setAuthInitialMode('login');
                setUnauthedScreen('auth');
              }}
            />
          </div>
        </MotionConfig>
      );
    }
    return (
      <MobileShell surfaceMode={surfaceMode}>
        {toastLayer}
        <AuthView
          initialMode={authInitialMode}
          accentColor={darkMode ? activePalette.accentDark : activePalette.accentLight}
          firstAccount={firstAccount}
          inviteContext={pendingSignupInvite}
          note={signInNote}
          onModeChange={(nextMode) => {
            if (pendingSignupInvite || !isAuthOrWelcomePath(window.location.pathname)) return;
            const nextPath = nextMode === 'register' ? '/signup' : '/signin';
            if (window.location.pathname !== nextPath) navigatePath(nextPath, true);
          }}
          onBackToLanding={() => {
            if (pendingSignupInvite) {
              setPendingSignupInvite(null);
              return;
            }
            navigatePath('/');
            setUnauthedScreen('landing');
          }}
          onAuthComplete={async (user, connectedWith, pushResult) => {
            // Hydrate User B's data BEFORE rendering authenticated shell (zero cross-user flash! Fixes H-P2-5)
            await hydrateUserData(user);
            setCurrentUser(user);
            setSignInNote(null);
            setPendingSignupInvite(null);
            setViewingWelcome(false);
            if (connectedWith) {
              navigatePath('/', true);
              setNfcInviteCode(null);
              showToast(
                pushResult === 'enabled'
                  ? `You and ${connectedWith.displayName} are friends now · Notifications on`
                  : `You and ${connectedWith.displayName} are friends now`
              );
            } else {
              if (isAuthOrWelcomePath(window.location.pathname)) navigatePath('/', true);
              if (pushResult === 'enabled') showToast('Notifications are on');
            }
          }}
        />
      </MobileShell>
    );
  }

  return (
    <MobileShell surfaceMode={surfaceMode}>
      {/* Going back from another tab leads to the feed, and only from there out of the app */}
      {activeTab !== 'today' && (
        <BackLayer
          screen
          onBack={() => {
            setActiveTab('today');
            setDockVisible(true);
          }}
        />
      )}
      <div className="relative h-full w-full flex flex-col overflow-hidden bg-[var(--bg-grouped)]">
        <motion.div
          data-testid="tab-swipe-surface"
          onPointerDown={handleTabSwipeDown}
          onPointerMove={handleTabSwipeMove}
          onPointerUp={(e) => finishTabSwipe(e, false)}
          onPointerCancel={(e) => finishTabSwipe(e, true)}
          animate={{
            scale: hasSheetOpen ? 0.96 : 1,
            borderRadius: hasSheetOpen ? 24 : 0,
          }}
          transition={{ type: 'spring', stiffness: 380, damping: 34 }}
          className="relative flex-1 min-h-0 flex flex-col overflow-hidden origin-top"
        >
          <motion.div
            key={activeTab}
            initial={tabSlideDir !== 0 ? { x: tabSlideDir * 44, opacity: 0.88 } : false}
            animate={{ x: tabDragX, opacity: 1 }}
            transition={tabDragX !== 0 ? { duration: 0 } : { type: 'spring', stiffness: 460, damping: 36 }}
            className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
          >
          {/* TAB 0: ACTIVITY — Chronological Group-Chat Timeline (to the left of Feed) */}
          {activeTab === 'activity' && (
            <div className="flex-1 min-h-0 overflow-hidden">
              <ActivityTab
                friendsMap={friendsMap}
                liveVersion={activityVersion}
                onOpen={(link) => setWanted({ link, fromActivity: true })}
                onUnreadChange={setUnread}
                onScrollDirection={(dir, atTop) => {
                  if (atTop || dir === 'up') setDockVisible(true);
                  else setDockVisible(false);
                }}
              />
            </div>
          )}

          {/* TAB 1: TODAY — 120Hz Virtualized Full-Screen Detent Feed */}
          {activeTab === 'today' && (
            <div className="relative flex-1 min-h-0 w-full overflow-hidden">
              <header className="pointer-events-none absolute top-0 inset-x-0 z-20 px-3.5 pt-2.5 pb-2 flex items-center justify-between gap-2 safe-top">
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    goToTop();
                  }}
                  aria-label={activeSlideIndex === 0 ? 'bits, refresh' : 'bits, scroll to top'}
                  className={`tap-area pointer-events-auto h-9 pl-3.5 pr-3 rounded-full backdrop-blur-xl border flex items-center gap-2 cursor-pointer transition-colors ${
                    currentSlideIsDarkMedia
                      ? 'bg-black/42 border-white/15 text-white'
                      : 'bg-[var(--bg-card)]/84 border-[var(--separator)] text-[var(--label-primary)] shadow-2xs'
                  }`}
                >
                  <BitsWordmark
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
                        ? todayIsComplete ? 'Done' : `${todayPosts.length}+`
                        : 'Earlier'}
                  </span>
                </button>

                {dailyPrompt && (
                  <PromptCountdownPill
                    expiresAt={promptExpiresAt}
                    hasUserAnswered={hasUserAnsweredPrompt}
                    currentSlideIsDarkMedia={currentSlideIsDarkMedia}
                    onOpen={openPromptViewer}
                  />
                )}

                <div className="pointer-events-auto flex items-center gap-1.5">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.9 }}
                    onClick={() => {
                      playSoftTap();
                      setComposeContext({ mode: 'discussion' });
                    }}
                    aria-label="Share a new Bit"
                    className={`tap-area w-9 h-9 rounded-full flex items-center justify-center shadow-sm cursor-pointer ${
                      currentSlideIsDarkMedia
                        ? 'bg-[#f2ede3] text-[#1b1a17]'
                        : 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    }`}
                  >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                  </motion.button>
                </div>
              </header>

              {/* Non-blocking graceful update reload pill (GC Hub live version_changed pattern) */}
              <AnimatePresence>
                {(updateReady || newBitsReady || needsRegPush) && (
                  <motion.button
                    key={updateReady ? 'update' : newBitsReady ? 'new-bits' : 'reg-push'}
                    type="button"
                    initial={{ opacity: 0, y: -16 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -16 }}
                    onClick={() =>
                      updateReady
                        ? loadNewVersion()
                        : newBitsReady
                          ? void showNewBits()
                          : handleTurnOnRegPush()
                    }
                    className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[12px] font-bold flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
                  >
                    {updateReady ? (
                      <RefreshCw className="w-3.5 h-3.5" />
                    ) : newBitsReady ? (
                      <ArrowUp className="w-3.5 h-3.5" />
                    ) : (
                      <Bell className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {updateReady
                        ? 'New version · Tap to reload'
                        : newBitsReady
                          ? 'New bits'
                          : 'Turn on notifications'}
                    </span>
                  </motion.button>
                )}
              </AnimatePresence>

              <PullToRefresh refresh={feedRefresh} scrollRef={feedRef} />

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
                        onMakeGif={handleOpenGifMaker}
                        onOpenMenu={openPostMenu}
                        onShowToast={showToast}
                      />
                    ) : (
                      <div className="h-full w-full bg-[var(--bg-grouped)]" />
                    )}
                  </div>
                ))}

                {/* "You're all caught up" Checkpoint */}
                {!todayIsComplete && feedEnd}
                {todayIsComplete && (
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
                          ? friends.length > 1
                            ? 'Your circle is quiet today. Share the first bit.'
                            : 'No one is in your circle yet. Add a friend in Circle, or share your first bit.'
                          : `That's ${
                              todayPosts.length === 1 ? 'the one bit' : `all ${todayPosts.length} bits`
                            } from today. Put your phone down and enjoy the day.`}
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
                )}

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
                          onMakeGif={handleOpenGifMaker}
                          onOpenMenu={openPostMenu}
                          onShowToast={showToast}
                        />
                      ) : (
                        <div className="h-full w-full bg-[var(--bg-grouped)]" />
                      )}
                    </div>
                  );
                })}

                {todayIsComplete && hasMoreFeed && feedEnd}
              </div>
            </div>
          )}

          {/* TAB 2: CIRCLE (NFC Exclusively Here) */}
          {activeTab === 'circle' && (
            <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
              <PullToRefresh
                refresh={circleRefresh}
                scrollRef={circleRef}
                top="calc(env(safe-area-inset-top, 0px) + 51px)"
              />
              <header className="shrink-0 px-5 pt-3 pb-2 flex items-center justify-between safe-top">
                <RefreshTitle
                  as="h1"
                  refresh={circleRefresh}
                  className="font-display text-[22px] font-bold tracking-[-0.03em] text-[var(--label-primary)]"
                >
                  Circle
                </RefreshTitle>
                <span className="text-[12px] font-medium text-[var(--label-tertiary)]">
                  {friends.length === 2 ? '1 friend' : `${Math.max(0, friends.length - 1)} friends`}
                </span>
              </header>
              <div
                ref={circleRef}
                onScroll={handleCircleScroll}
                className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pb-24"
              >
                <CircleTab
                  friends={friends}
                  friendsMap={friendsMap}
                  onOpenNfc={() => setShowNfcSheet(true)}
                  onOpenInvites={() => setShowInvites(true)}
                  onSelectFriend={handleSelectFriend}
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
                isOwnProfile
                openedPosts={openedPosts}
                onOpenPost={handleOpenPost}
                onSelectFriend={handleSelectFriend}
                onOpenSettings={() => setShowSettingsSheet(true)}
                onRefresh={() => loadCircle(currentUser)}
                onEditAvatar={() => setShowAvatarSheet(true)}
                onUpdateProfile={handleUpdateOwnProfile}
                onExportAllData={() => void handleExportAllData()}
                onShowToast={showToast}
                onScrollDirection={(dir, atTop) => {
                  if (atTop || dir === 'up') setDockVisible(true);
                  else setDockVisible(false);
                }}
              />
            </div>
          )}
          </motion.div>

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
                  { id: 'activity', label: unread > 0 ? `Activity, ${unread} new` : 'Activity', icon: MessagesSquare },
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
                    className={`tap-area relative w-13 h-10 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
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
                    {id === 'activity' && <UnreadDot unread={unread} />}
                  </motion.button>
                );
              })}
            </motion.div>
          </nav>
        </motion.div>

        {/* Profiles and single posts pushed over the tabs, each on top of the one it was opened from */}
        <AnimatePresence>
          {visibleScreens.map((screen, i) => (
            <motion.div
              key={screen.key}
              data-testid="pushed-screen"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 380, damping: 36 }}
              className="absolute inset-0 z-[45] bg-[var(--bg-grouped)] shadow-2xl overflow-hidden"
            >
              <BackLayer
                screen
                path={screen.postId !== undefined ? `/post/${screen.postId}` : `/friend/${screen.friendId}`}
                onBack={() => closeScreen(screen)}
              />
              {screen.postId !== undefined ? (
                screen.profileFeed ? (
                  <ProfileFeedView
                    context={screen.profileFeed}
                    initialPostId={screen.postId}
                    authorFirstName={
                      friendsMap[screen.profileFeed.authorId]?.firstName ?? 'Friend'
                    }
                    isOwnProfile={screen.profileFeed.authorId === currentUser.id}
                    openedPosts={openedPosts}
                    friendsMap={friendsMap}
                    covered={screensCovered || i < visibleScreens.length - 1}
                    onActivePostChange={(nextPost) => {
                      setPushedScreens((prev) =>
                        prev.map((s) =>
                          s.key === screen.key && s.postId !== undefined ? { ...s, postId: nextPost.id } : s
                        )
                      );
                      refreshPost(nextPost.id).catch(() => {});
                    }}
                    onRegisterPosts={registerOpenedPosts}
                    onRefreshPost={refreshPost}
                    onBack={() => closeScreen(screen)}
                    onSelectFriend={handleSelectFriend}
                    onOpenComments={handleOpenComments}
                    onOpenOriginalPost={handleOpenOriginalPost}
                    onStartVideoReply={handleStartVideoReply}
                    onMakeGif={handleOpenGifMaker}
                    onOpenMenu={openPostMenu}
                    onShowToast={showToast}
                  />
                ) : (
                  <>
                    <div className="pointer-events-none absolute top-0 inset-x-0 z-30 px-3.5 pt-2.5 flex items-center justify-between safe-top">
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.92 }}
                        onClick={() => {
                          playSoftTap();
                          closeScreen(screen);
                        }}
                        className="pointer-events-auto tap-area h-9 px-3 rounded-full bg-black/55 backdrop-blur-xl border border-white/18 text-white text-[13.5px] font-semibold flex items-center gap-1 cursor-pointer shadow-md"
                      >
                        <ChevronLeft className="w-4 h-4 -ml-1" />
                        <span>Back</span>
                      </motion.button>
                      {screen.isOriginal && (
                        <span className="px-3 py-1.5 rounded-full bg-black/45 backdrop-blur-xl border border-white/15 text-white/90 text-[11.5px] font-semibold">
                          Original Bit
                        </span>
                      )}
                      <div className="w-14" />
                    </div>

                    <PullArea load={() => refreshPost(screen.postId)} top="calc(env(safe-area-inset-top, 0px) + 44px)">
                      <FeedCard
                        post={openedPosts[screen.postId]!}
                        friendsMap={friendsMap}
                        isActive
                        covered={screensCovered || i < visibleScreens.length - 1}
                        dockVisible={false}
                        onSelectFriend={handleSelectFriend}
                        onOpenComments={handleOpenComments}
                        onOpenOriginalPost={handleOpenOriginalPost}
                        onStartVideoReply={handleStartVideoReply}
                        onMakeGif={handleOpenGifMaker}
                        onOpenMenu={openPostMenu}
                        onShowToast={showToast}
                      />
                    </PullArea>
                  </>
                )
              ) : (
                <ProfileView
                  profile={friendsMap[screen.friendId]}
                  friendsMap={friendsMap}
                  isOwnProfile={screen.friendId === currentUser.id}
                  openedPosts={openedPosts}
                  onOpenPost={handleOpenPost}
                  onBack={() => closeScreen(screen)}
                  onOpenMenu={() => setMenu({ friendId: screen.friendId })}
                  onRefresh={() => loadCircle(currentUser)}
                  onEditAvatar={() => setShowAvatarSheet(true)}
                  onSelectFriend={handleSelectFriend}
                  onShowToast={showToast}
                />
              )}
            </motion.div>
          ))}
        </AnimatePresence>

        {toastLayer}

        {/* Daily Prompt Viewer */}
        <AnimatePresence>
          {promptViewer && dailyPrompt && (
            <DailyPromptViewer
              key={promptViewer.key}
              prompt={dailyPrompt}
              initialIndex={promptViewer.index}
              initialReplyId={promptViewer.replyId}
              friendsMap={friendsMap}
              hasUserAnswered={hasUserAnsweredPrompt}
              expiresAt={promptExpiresAt}
              covered={promptCaptureCtx !== null}
              onClose={() => {
                setPromptViewer(null);
              }}
              onSelectFriend={handleSelectFriend}
              onOpenPromptAnswer={() =>
                setPromptCaptureCtx({ mode: 'answer', promptId: dailyPrompt.id, question: dailyPrompt.question })
              }
              onOpenVisualReply={(resp, authorFirstName) =>
                setPromptCaptureCtx({
                  mode: 'visual-reply',
                  promptId: dailyPrompt.id,
                  question: dailyPrompt.question,
                  responseId: resp.id,
                  targetFriendName: authorFirstName,
                })
              }
              onDeleted={handlePromptItemDeleted}
              onRefresh={loadPrompt}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Daily Prompt Capture */}
        <AnimatePresence>
          {promptCaptureCtx && dailyPrompt && (
            <PromptAnswerSheet
              mode={promptCaptureCtx.mode}
              targetFriendName={
                promptCaptureCtx.mode === 'visual-reply'
                  ? promptCaptureCtx.targetFriendName
                  : undefined
              }
              question={promptCaptureCtx.question}
              expiresAt={promptExpiresAt}
              replaced={dailyPrompt.id !== promptCaptureCtx.promptId}
              sendStatus={sendStatus}
              onClose={() => {
                setPromptCaptureCtx(null);
                forget();
              }}
              onSeeAnswers={() => {
                setPromptCaptureCtx(null);
                forget();
                openPromptViewer();
              }}
              onCaptureComplete={(payload) => handlePromptCaptureComplete(payload)}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        {/* Hidden 80% Comments Sheet (Lazily Loaded + @Mentions + Official GIPHY/KLIPY Keyboard) */}
        <AnimatePresence>
          {gifMakerPost && (
            <GifMakerSheet
              key={gifMakerPost.id}
              post={gifMakerPost}
              authorName={
                friendsMap[gifMakerPost.authorId]?.isYou
                  ? 'You'
                  : friendsMap[gifMakerPost.authorId]?.firstName ?? 'Friend'
              }
              onCreated={handleGifCreated}
              onClose={() => setGifMakerPost(null)}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {activeCommentsPost && (
            <CommentsSheet
              key={commentsOpening.key}
              postId={activeCommentsPost.id}
              outbox={outbox}
              authorFirstName={
                activeCommentsAuthor?.isYou ? 'your' : activeCommentsAuthor?.firstName ?? 'your friend'
              }
              replies={activeCommentsPost.replies}
              videoReplies={activeCommentsPost.videoReplies}
              loading={commentsLoading}
              loadError={commentsError}
              onRetryLoad={() => void handleOpenComments(activeCommentsPost, commentsOpening.commentId)}
              refresh={commentsRefresh}
              showCommentId={commentsOpening.commentId}
              friendsMap={friendsMap}
              currentUserId={currentUser.id}
              allowVideoReply
              savedGifs={savedGifs}
              onDeleteSavedGif={handleDeleteSavedGif}
              onSaveCommentGif={(commentId) => handleSaveCommentGif(activeCommentsPost.id, commentId)}
              onMakeGif={
                activeCommentsPost.videoUrl &&
                (activeCommentsPost.type === 'video' || activeCommentsPost.type === 'video-reply')
                  ? () => handleOpenGifMaker(activeCommentsPost)
                  : undefined
              }
              onClose={() => setCommentsPostId(null)}
              onSelectFriend={handleSelectFriend}
              onOpenVideoReply={(replyPostId) => void handleOpenVideoReply(replyPostId)}
              onDeleted={(id, count) => handleCommentDeleted(activeCommentsPost.id, id, count)}
              onStartVideoReply={() =>
                handleStartVideoReply(
                  activeCommentsPost,
                  activeCommentsAuthor?.isYou ? 'Your' : activeCommentsAuthor?.firstName ?? 'Friend'
                )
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
              appearance={appearance}
              isAdmin={currentUser.role === 'admin'}
              notifPrefs={notifPrefs}
              friendsMap={friendsMap}
              onOpenAccount={() => setShowAccount('home')}
              onUpdateNotifPrefs={(p) => void handleUpdateNotifPrefs(p)}
              onClose={() => setShowSettingsSheet(false)}
              onChooseAppearance={chooseAppearance}
              onExportAllData={() => void handleExportAllData()}
              onLogout={handleLogout}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {menuPost && (
            <PostMenu
              key={menuPost.id}
              post={menuPost}
              onClose={() => setMenu(null)}
              onEdited={handlePostEdited}
              onDeleted={(id) => {
                const parentId = menuPost.type === 'video-reply' ? menuPost.replyingTo?.postId : undefined;
                outbox.postGone(id, true);
                removePost(id);
                if (parentId) reloadPost(parentId).catch(() => {});
                showToast('Deleted');
              }}
              onShowToast={showToast}
            />
          )}
          {menuFriend && (
            <FriendMenu
              key={menuFriend.id}
              friend={menuFriend}
              onClose={() => setMenu(null)}
              onRemoved={() => handleFriendRemoved(menuFriend)}
            />
          )}
          {showInvites && <OpenInvitesSheet key="invites" onClose={() => setShowInvites(false)} />}
          {showAccount && (
            <AccountSheet
              key="account"
              user={{ handle: you.handle, name: you.name }}
              firstPage={showAccount}
              onClose={() => setShowAccount(null)}
              onRenamed={showOwnProfile}
              onAccountDeleted={() => {
                endSession();
                showToast('Your account was deleted');
              }}
              onShowToast={showToast}
            />
          )}
          {showAvatarSheet && (
            <EditAvatarSheet
              key="avatar"
              person={you}
              onClose={() => setShowAvatarSheet(false)}
              onSaved={handleAvatarSaved}
            />
          )}
        </AnimatePresence>

        {/* Compose Sheet */}
        <AnimatePresence>
          {composeContext && (
            <ComposeSheet
              context={composeContext}
              userId={currentUser.id}
              covered={studioSession !== null}
              onClose={() => {
                setComposeContext(null);
                discardSending();
              }}
              sendStatus={studioSession ? undefined : sendStatus}
              writesCaptions={writesCaptions}
              onPublishDiscussion={handlePublishDiscussion}
              onPublishPhoto={handlePublishPhoto}
              onPublishVideoQuick={handlePublishVideoQuick}
              // The sheet stays underneath, so going back still has the clip and caption.
              onOpenVideoStudio={setStudioSession}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {question && (
            <DiscardDialog
              key="question"
              {...question}
              onConfirm={() => {
                setQuestion(null);
                question.onConfirm();
              }}
              onCancel={() => setQuestion(null)}
            />
          )}
        </AnimatePresence>

        {alreadyPosted}

        {/* Full-Page Optional Video Studio */}
        <AnimatePresence>
          {studioSession && (
            <VideoStudioPage
              videoUrl={studioSession.videoUrl}
              file={studioSession.file}
              posterUrl={studioSession.posterUrl}
              initialCaption={studioSession.caption}
              isReply={studioSession.replyingTo !== undefined}
              onBack={() => {
                if (currentUser) void clearPostDraft(currentUser.id, postDraftSlot(studioSession.replyingTo));
                setStudioSession(null);
                discardSending();
              }}
              sendStatus={sendStatus}
              onPublish={handleStudioPublish}
              onStopSending={stopSending}
              onShowToast={showToast}
            />
          )}
        </AnimatePresence>

      </div>
    </MobileShell>
  );
}
export default App;

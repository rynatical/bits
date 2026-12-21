export type TabId = 'activity' | 'today' | 'circle' | 'you';

export interface NotificationPrefs {
  replies: boolean;
  mentions: boolean;
  videoReplies: boolean;
  nfcConnects: boolean;
  dailyPrompt: boolean;
  newPosts: boolean;
}

export interface Friend {
  id: string;
  handle: string;
  name: string;
  firstName: string;
  initials: string;
  bio: string;
  currentVibe?: string;
  avatarGradient: string;
  /** Profile picture. Missing when the person shows initials. */
  avatarUrl?: string;
  metViaNfcDate: string;
  /** IDs of friends in your circle that this person ALSO knows (followers are never exposed) */
  mutualFriendIds: string[];
  role?: string;
  notifPrefs?: NotificationPrefs;
  isYou?: boolean;
}

export type ReplyType = 'text' | 'audio' | 'gif';

export interface CommentGif {
  provider: 'giphy' | 'klipy' | 'bits';
  id: string;
  mp4Url?: string;
  webpUrl?: string;
  width: number;
  height: number;
  title: string;
  createdAt?: number;
}

export interface Reply {
  id: string;
  authorId: string;
  type: ReplyType;
  text?: string;
  mentions?: string[];
  /** Comments with the same threadId belong together, at the place of the first of them */
  threadId?: string;
  /** Who is being answered. "hidden" is somebody outside your circle: there is no name to show, only "someone" */
  replyTo?: { kind: 'visible'; commentId: string; authorId: string } | { kind: 'hidden' } | { kind: 'deleted' };
  /** Root parent comment ID for Instagram-style nested replies */
  replyToCommentId?: string;
  replyToName?: string;
  /** The voice comment's recording. Missing on voice comments made before recording was real. */
  audioUrl?: string;
  audioDurationSec?: number;
  audioBars?: number[];
  /** Official verified GIPHY / KLIPY inline autoplaying GIF */
  gif?: CommentGif;
  timestamp: string;
  createdAt?: number;
}

/** A circle-visible video reply shown inline inside the original post's Comments sheet. */
export interface VideoReplySummary {
  id: string;
  authorId: string;
  mediaUrl?: string;
  proxyDataUrl?: string;
  videoUrl?: string;
  durationSec?: number;
  caption?: string;
  mentions?: string[];
  timestamp: string;
  createdAt: number;
}

export type AuthSource = 'bits-camera' | 'phone-camera' | 'bits-draft';

export interface VideoEditMeta {
  brightness: number; // -40 to +40 (0 = neutral)
  contrast: number; // -40 to +40 (0 = neutral)
  overlayText?: string;
  overlayTextY?: number; // percentage 15..85
  secondLayerUrl?: string;
}

export interface PromptVisualReply {
  id: string;
  authorId: string;
  mediaType: 'photo' | 'video';
  mediaUrl: string;
  videoUrl?: string;
  timestamp: string;
  createdAt?: number;
}

/** A circle-visible video reply shown inline inside the original post's Comments sheet. */
export interface VideoReplySummary {
  id: string;
  authorId: string;
  mediaUrl?: string;
  proxyDataUrl?: string;
  videoUrl?: string;
  durationSec?: number;
  caption?: string;
  mentions?: string[];
  timestamp: string;
  createdAt: number;
}

export interface PromptResponse {
  id: string;
  authorId: string;
  mediaType: 'photo' | 'video';
  /** The photo, or the video's poster */
  mediaUrl: string;
  /** The video */
  videoUrl?: string;
  durationSec?: number;
  timestamp: string;
  createdAt?: number;
  /** Strictly photo or video replies — ephemeral (deleted at next prompt) & never shown on your account */
  visualReplies: PromptVisualReply[];
  isOwnPost?: boolean;
}

export interface DailyPrompt {
  id: string;
  question: string;
  /** The 10 minutes run and you have not answered: then you learn who has, and `responses` stays empty. */
  locked: boolean;
  /** Who in your circle has answered, you included, by name */
  answeredBy: string[];
  responses: PromptResponse[];
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export type PostType = 'photo' | 'video' | 'discussion' | 'video-reply';

export interface FeedPost {
  id: string;
  authorId: string;
  type: PostType;
  timestamp: string;
  createdAt?: number;
  /** When the words were last changed. Missing if they never were */
  editedAt?: number;
  isOlder?: boolean;
  /** The photo, or the video's poster */
  mediaUrl?: string;
  /** Low-res inline micro-proxy (~1.2 KB) rendered immediately while the photo loads */
  proxyDataUrl?: string;
  /** The video */
  videoUrl?: string;
  durationSec?: number;
  /** Always-on faint timed subtitles generated lazily in the background on the server. */
  subtitles?: SubtitleCue[];
  text?: string;
  /** Optional voice memo attached to a Talk (discussion) post (capped at 60s) */
  voiceMemo?: {
    /** The recording. Missing on voice memos made before recording was real. */
    audioUrl?: string;
    durationSec: number;
    bars: number[];
    /** Auto-transcribed caption strictly for audio-only Talk posts (never on audio replies!) */
    autoCaption?: string;
  };
  caption?: string;
  videoEdit?: VideoEditMeta;
  replyingTo?: {
    /** Only sent when the original is by somebody in your circle */
    postId?: string;
    authorId?: string;
    authorName?: string;
    snippet?: string;
    originalInCircle?: boolean;
    originalDeleted?: boolean;
  };
  /** Instant comment count delivered on feed even before comments are lazily fetched */
  commentCount?: number;
  /** Lazily loaded comments when the user opens the Comments Sheet */
  replies: Reply[];
  /** Lazily loaded video replies to this post shown inside the Comments Sheet */
  videoReplies?: VideoReplySummary[];
  commentsLoaded?: boolean;
  isOwnPost?: boolean;
}

/** A post the way the server sends it. Its comments are a request of their own, so they are never in here. */
export type SentPost = Omit<FeedPost, 'replies' | 'videoReplies' | 'commentsLoaded'>;

export type ComposeMode = 'discussion' | 'photo' | 'video' | 'video-reply';

export interface ComposeContext {
  mode: ComposeMode;
  replyingTo?: {
    postId: string;
    authorId?: string;
    authorName: string;
    snippet: string;
  };
}

export interface PushDeviceInfo {
  id: string;
  endpointKey: string;
  service: string;
  label: string;
  createdAt: number;
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  testOkAt: number | null;
  fails: number;
}

/** One entry of the activity list */
export interface ActivityItem {
  id: string;
  kind: 'comment_reply' | 'mention' | 'video_reply' | 'nfc_connect' | 'daily_prompt';
  actorId: string | null;
  targetPostId: string | null;
  targetCommentId: string | null;
  targetResponseId: string | null;
  targetReplyId: string | null;
  title: string;
  body: string;
  /** Where a tap leads: /post/<id>?comment=<id>, /prompt?answer=<id>&reply=<id> or /friend/<id> */
  url: string;
  readAt: number | null;
  createdAt: number;
}

export interface ActivityReplyTarget {
  postId: string;
  postAuthorId?: string;
  postType: PostType;
  thumbUrl?: string;
  proxyDataUrl?: string;
  snippet: string;
  parentAuthorId?: string;
  parentSnippet?: string;
  hidden?: boolean;
}

export type ActivityTimelineEntry =
  | {
      kind: 'post';
      id: string;
      postId: string;
      authorId: string;
      isYou: boolean;
      postType: PostType;
      mediaUrl?: string;
      proxyDataUrl?: string;
      videoUrl?: string;
      durationSec?: number;
      text?: string;
      caption?: string;
      hasVoiceMemo?: boolean;
      voiceDurationSec?: number;
      replyTo?: ActivityReplyTarget;
      commentCount: number;
      url: string;
      createdAt: number;
      isUnread: boolean;
    }
  | {
      kind: 'comment';
      id: string;
      commentId: string;
      postId: string;
      authorId: string;
      isYou: boolean;
      commentType: ReplyType;
      text?: string;
      audioDurationSec?: number;
      gif?: CommentGif;
      target: ActivityReplyTarget;
      url: string;
      createdAt: number;
      isUnread: boolean;
    }
  | {
      kind: 'prompt_reply';
      id: string;
      actorId: string;
      isYou: boolean;
      mediaType: 'photo' | 'video';
      thumbUrl?: string;
      body: string;
      url: string;
      createdAt: number;
      isUnread: boolean;
    }
  | {
      kind: 'system';
      id: string;
      eventKind: 'nfc_connect' | 'daily_prompt';
      actorId?: string | null;
      body: string;
      url: string;
      createdAt: number;
      isUnread: boolean;
    };

export interface SignedInDevice {
  id: string;
  name: string;
  current: boolean;
  createdAt: number;
  lastSeenAt: number;
}

export interface OpenInvite {
  code: string;
  label: string;
  url: string;
  path: string;
  uses: number;
  maxUses: number;
  /** People who left their email address under this invite and can still join with it */
  waiting: number;
  createdAt: number;
  expiresAt: number;
}

export interface UpdateStatusInfo {
  currentVersion: string;
  currentSha: string | null;
  branch: string | null;
  dirty: boolean;
  updateAvailable: boolean;
  commitsBehind: number;
  remoteSha: string | null;
  repoAuthMode: string;
  lastCheckedAt: number | null;
  lastError: string | null;
  busy: string[];
  blocking: string[];
  updateInProgress: boolean;
}

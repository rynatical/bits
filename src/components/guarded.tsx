import React from 'react';
import { PageGuard, PostGuard, SheetGuard } from './Guard';
import * as account from './AccountSheet';
import * as activity from './ActivitySheet';
import * as activityTab from './ActivityTab';
import * as avatar from './EditAvatarSheet';
import * as circle from './CircleTab';
import * as comments from './CommentsSheet';
import * as compose from './ComposeSheet';
import * as feed from './FeedCard';
import * as friend from './FriendMenu';
import * as gifMaker from './GifMakerSheet';
import * as invites from './OpenInvitesSheet';
import * as nfc from './NfcConnectSheet';
import * as notificationGate from './NotificationGate';
import * as post from './PostMenu';
import * as profile from './ProfileView';
import * as profileFeed from './ProfileFeedView';
import * as prompt from './DailyPromptViewer';
import * as promptAnswer from './PromptAnswerSheet';
import * as settings from './SettingsSheet';
import * as studio from './VideoStudioPage';

/**
 * Everything App puts on the screen, each in its own guard: a fault in one of them leaves the others,
 * and what is typed or recorded there, as they are.
 */
const guarded = <P extends object>(
  Inner: React.ComponentType<P>,
  around: (props: P, inner: React.ReactElement) => React.ReactElement
): React.FC<P> => (props) => around(props, <Inner {...props} />);

const guardedSheet = <P extends { onClose: () => void }>(Inner: React.ComponentType<P>, of?: (props: P) => unknown) =>
  guarded(Inner, (props, inner) => (
    <SheetGuard of={of?.(props)} onClose={props.onClose}>
      {inner}
    </SheetGuard>
  ));

export const FeedCard = guarded(feed.FeedCard, (props, card) => <PostGuard post={props.post}>{card}</PostGuard>);
export const ActivityTab = guarded(activityTab.ActivityTab, (props, tab) => (
  <PageGuard of={props.friendsMap}>{tab}</PageGuard>
));
export const CircleTab = guarded(circle.CircleTab, (props, tab) => <PageGuard of={props.friends}>{tab}</PageGuard>);
export const ProfileView = guarded(profile.ProfileView, (props, page) => (
  <PageGuard of={props.profile} onBack={props.onBack}>
    {page}
  </PageGuard>
));
export const ProfileFeedView = guarded(profileFeed.ProfileFeedView, (props, page) => (
  <PageGuard of={props.context.posts} onBack={props.onBack}>
    {page}
  </PageGuard>
));
export const VideoStudioPage = guarded(studio.VideoStudioPage, (props, page) => (
  <SheetGuard onClose={props.onBack}>{page}</SheetGuard>
));

export const AccountSheet = guardedSheet(account.AccountSheet);
export const ActivitySheet = guardedSheet(activity.ActivitySheet);
export const CommentsSheet = guardedSheet(comments.CommentsSheet, (props) => props.replies);
export const ComposeSheet = guardedSheet(compose.ComposeSheet);
export const DailyPromptViewer = guardedSheet(prompt.DailyPromptViewer, (props) => props.prompt);
export const EditAvatarSheet = guardedSheet(avatar.EditAvatarSheet);
export const FriendMenu = guardedSheet(friend.FriendMenu);
export const GifMakerSheet = guardedSheet(gifMaker.GifMakerSheet);
export const NfcConnectSheet = guardedSheet(nfc.NfcConnectSheet);
export const NotificationGate = guardedSheet(notificationGate.NotificationGate);
export const OpenInvitesSheet = guardedSheet(invites.OpenInvitesSheet);
export const PostMenu = guardedSheet(post.PostMenu);
export const PromptAnswerSheet = guardedSheet(promptAnswer.PromptAnswerSheet);
export const SettingsSheet = guardedSheet(settings.SettingsSheet);

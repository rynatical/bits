import { FeedPost, SentPost } from '../types';
import { isPostOlder } from './timeLabels';

/** A post as it comes from the server, ready for the screens: nobody has opened its comments yet. */
export const withoutComments = (post: SentPost): FeedPost => ({
  ...post,
  isOlder: isPostOlder(post),
  replies: [],
  videoReplies: [],
  commentsLoaded: false,
});

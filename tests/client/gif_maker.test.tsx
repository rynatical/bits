// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { GifKeyboardDrawer } from '../../src/components/GifKeyboardDrawer.tsx';
import { GifMakerSheet } from '../../src/components/GifMakerSheet.tsx';
import { CommentGif, FeedPost, Friend, Reply } from '../../src/types.ts';
import * as gifMaker from '../../src/utils/gifMaker.ts';
import { verifyMediaAuthenticity } from '../../src/utils/mediaAuth.ts';
import { testOutbox } from './outbox.ts';

beforeAll(() => void (MotionGlobalConfig.skipAnimations = true));
afterAll(() => void (MotionGlobalConfig.skipAnimations = false));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('gifDimensions & clampGifRange pure helpers', () => {
  it('scales dimensions to <= 360px with even sides while preserving aspect ratio', () => {
    expect(gifMaker.gifDimensions(1080, 1920)).toEqual({ width: 202, height: 360 });
    expect(gifMaker.gifDimensions(1280, 720)).toEqual({ width: 360, height: 202 });
    expect(gifMaker.gifDimensions(201, 201)).toEqual({ width: 202, height: 202 });
  });

  it('clamps trim ranges cleanly to [0.5s, 4.0s] within video duration', () => {
    expect(gifMaker.clampGifRange(0, 10, 12, 'end')).toEqual({ start: 0, end: 4 });
    expect(gifMaker.clampGifRange(2, 2.1, 12, 'end')).toEqual({ start: 2, end: 2.5 });
    expect(gifMaker.clampGifRange(0, 6, 12, 'start')).toEqual({ start: 2, end: 6 });
    expect(gifMaker.clampGifRange(11, 13.5, 12, 'move')).toEqual({ start: 9.5, end: 12 });
    expect(gifMaker.clampGifRange(0, 2, 1.2, 'end')).toEqual({ start: 0, end: 1.2 });
  });
});

describe('renderVideoClipToGif (fast WebCodecs path)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '#000',
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==');
    vi.stubGlobal('VideoEncoder', class {});
    vi.stubGlobal('VideoDecoder', class {});
  });

  it('renders a silent 15fps MP4 stamped with Bits authenticity signature and disposes resources', async () => {
    const state = {
      timestamps: [] as number[],
      framesAdded: 0,
      disposed: false,
      closed: false,
    };
    const ftyp = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]);
    const mockMb = {
      MP4: 'MP4',
      QTFF: 'QTFF',
      WEBM: 'WEBM',
      MATROSKA: 'MATROSKA',
      BlobSource: class {
        constructor(readonly b: Blob) {}
      },
      BufferTarget: class {
        buffer: ArrayBuffer | null = null;
      },
      Mp4OutputFormat: class {},
      Input: class {
        dispose() {
          state.disposed = true;
        }
        async getPrimaryVideoTrack() {
          return {
            displayWidth: 720,
            displayHeight: 1280,
            canDecode: async () => true,
            computeDuration: async () => 10,
            getFirstTimestampOrNull: async () => 0,
          };
        }
      },
      CanvasSink: class {
        canvasesAtTimestamps(ts: Iterable<number>) {
          state.timestamps = Array.from(ts);
          const fc = document.createElement('canvas');
          let i = 0;
          return {
            async next() {
              if (i >= state.timestamps.length) return { value: undefined, done: true };
              i++;
              return { value: { canvas: fc }, done: false };
            },
            async return() {
              state.closed = true;
              return { value: undefined, done: true };
            },
          };
        }
      },
      CanvasSource: class {
        async add() {
          state.framesAdded++;
        }
        close() {}
      },
      Output: class {
        constructor(readonly opts: { target: { buffer: ArrayBuffer | null } }) {}
        addVideoTrack() {}
        async start() {}
        async finalize() {
          this.opts.target.buffer = ftyp.slice().buffer;
        }
        async cancel() {}
      },
      canEncodeVideo: async () => true,
    } as unknown as typeof import('mediabunny');

    const res = await gifMaker.renderVideoClipToGif({
      videoBlob: new Blob([ftyp], { type: 'video/mp4' }),
      startSec: 2,
      endSec: 4,
      loadMediabunny: async () => mockMb,
    });

    expect(res.width).toBe(202);
    expect(res.height).toBe(360);
    expect(res.durationSec).toBe(2);
    expect(state.framesAdded).toBe(30); // 2.0s @ 15fps
    expect(state.timestamps[0]).toBeCloseTo(2, 2);
    expect(state.disposed).toBe(true);
    expect(state.closed).toBe(true);

    const check = await verifyMediaAuthenticity(new File([res.videoBlob], 'clip.mp4', { type: 'video/mp4' }));
    expect(check.ok).toBe(true);
    expect(res.posterDataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
  });
});

describe('GifMakerSheet, GifKeyboardDrawer (My GIFs) & FeedCard GIF button', () => {
  const savedGif: CommentGif = {
    provider: 'bits',
    id: 'gif_1234567890abcdef',
    mp4Url: '/media/aabbccdd.mp4',
    webpUrl: '/media/aabbccdd.jpg',
    width: 240,
    height: 320,
    title: 'Maya laugh',
  };

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
  });

  it('trims, renders, uploads, and calls onCreated for Save & Comment vs Save GIF', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['vid'], { type: 'video/mp4' }),
    });
    vi.stubGlobal('fetch', fetchSpy);
    const renderSpy = vi.spyOn(gifMaker, 'renderVideoClipToGif').mockResolvedValue({
      videoBlob: new Blob(['gifmp4'], { type: 'video/mp4' }),
      posterDataUrl: 'data:image/jpeg;base64,abc',
      width: 240,
      height: 320,
      durationSec: 2.5,
    });
    const uploadSpy = vi.spyOn(gifMaker, 'uploadAndSaveGif').mockResolvedValue(savedGif);

    const onCreated = vi.fn();
    const post: FeedPost = {
      id: 'post_1',
      authorId: 'maya',
      type: 'video',
      timestamp: '2m ago',
      videoUrl: '/media/source.mp4',
      mediaUrl: '/media/source.jpg',
      durationSec: 10,
      replies: [],
    };

    render(
      <GifMakerSheet
        post={post}
        authorName="Maya"
        onCreated={onCreated}
        onClose={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    const nameInput = screen.getByLabelText('GIF name') as HTMLInputElement;
    expect(nameInput.value).toBe("Maya's clip");
    fireEvent.change(nameInput, { target: { value: 'Maya laugh' } });

    // Drag start trim handle rightward by 20% of bar width -> start moves from 0s to 2s
    const bar = screen.getByTestId('gif-range-bar');
    Object.defineProperty(bar, 'clientWidth', { value: 200, configurable: true });
    const startHandle = screen.getByLabelText('Trim GIF start');
    fireEvent.pointerDown(startHandle, { pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(startHandle, { pointerId: 1, clientX: 40 });
    fireEvent.pointerUp(startHandle, { pointerId: 1, clientX: 40 });

    expect(screen.getByText(/0:02\.0 to 0:02\.5/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save & Comment/i }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(savedGif, true));
    expect(renderSpy).toHaveBeenCalledWith(expect.objectContaining({ startSec: 2, endSec: 2.5 }));
    expect(uploadSpy).toHaveBeenCalledWith(expect.objectContaining({ sourcePostId: 'post_1', title: 'Maya laugh' }));
  });

  it('opens directly to My GIFs when no external provider key is configured and supports selecting & deleting', () => {
    const onSelectGif = vi.fn();
    const onDeleteSavedGif = vi.fn();
    const onMakeGifFromPost = vi.fn();

    render(
      <GifKeyboardDrawer
        savedGifs={[savedGif]}
        onSelectGif={onSelectGif}
        onDeleteSavedGif={onDeleteSavedGif}
        onMakeGifFromPost={onMakeGifFromPost}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('My GIFs (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Maya laugh'));
    expect(onSelectGif).toHaveBeenCalledWith(savedGif);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Maya laugh' }));
    expect(onDeleteSavedGif).toHaveBeenCalledWith(savedGif.id);

    fireEvent.click(screen.getByRole('button', { name: /Make from video/i }));
    expect(onMakeGifFromPost).toHaveBeenCalledTimes(1);
  });

  it('shows the Make GIF button on video posts in FeedCard and hides it on photo/Talk posts', () => {
    const friendsMap: Record<string, Friend> = {
      maya: {
        id: 'maya',
        handle: 'maya',
        name: 'Maya Lin',
        firstName: 'Maya',
        initials: 'ML',
        bio: '',
        avatarGradient: '#333',
        metViaNfcDate: '',
        mutualFriendIds: [],
      },
    };
    const onMakeGif = vi.fn();
    const videoPost: FeedPost = {
      id: 'p_vid',
      authorId: 'maya',
      type: 'video',
      timestamp: '3m ago',
      videoUrl: '/media/v.mp4',
      mediaUrl: '/media/p.jpg',
      durationSec: 6,
      replies: [],
    };
    const photoPost: FeedPost = {
      id: 'p_img',
      authorId: 'maya',
      type: 'photo',
      timestamp: '5m ago',
      mediaUrl: '/media/p.jpg',
      replies: [],
    };

    const { rerender } = render(
      <FeedCard
        post={videoPost}
        friendsMap={friendsMap}
        isActive
        dockVisible={false}
        onSelectFriend={vi.fn()}
        onOpenComments={vi.fn()}
        onMakeGif={onMakeGif}
        onShowToast={vi.fn()}
      />
    );

    const gifBtn = screen.getByRole('button', { name: 'Make a GIF from this video' });
    fireEvent.click(gifBtn);
    expect(onMakeGif).toHaveBeenCalledWith(videoPost);

    rerender(
      <FeedCard
        post={photoPost}
        friendsMap={friendsMap}
        isActive
        dockVisible={false}
        onSelectFriend={vi.fn()}
        onOpenComments={vi.fn()}
        onMakeGif={onMakeGif}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Make a GIF from this video' })).toBeNull();
  });

  it('shows Save GIF only on Bits GIF comments in CommentsSheet and updates to Saved on click', async () => {
    const friendsMap: Record<string, Friend> = {
      me: {
        id: 'me',
        handle: 'ryan',
        name: 'Ryan',
        firstName: 'Ryan',
        initials: 'RY',
        bio: '',
        avatarGradient: '#333',
        metViaNfcDate: '',
        mutualFriendIds: [],
        isYou: true,
      },
      maya: {
        id: 'maya',
        handle: 'maya',
        name: 'Maya Lin',
        firstName: 'Maya',
        initials: 'ML',
        bio: '',
        avatarGradient: '#333',
        metViaNfcDate: '',
        mutualFriendIds: [],
      },
    };
    const replies: Reply[] = [
      {
        id: 'c_bits',
        authorId: 'maya',
        type: 'gif',
        gif: savedGif,
        timestamp: '2m ago',
        threadId: 'c_bits',
      },
      {
        id: 'c_giphy',
        authorId: 'maya',
        type: 'gif',
        gif: {
          provider: 'giphy',
          id: 'g99',
          mp4Url: 'https://media.giphy.com/media/g99/200w.mp4',
          width: 200,
          height: 150,
          title: 'Wave',
        },
        timestamp: '1m ago',
        threadId: 'c_giphy',
      },
    ];
    const onSaveCommentGif = vi.fn().mockResolvedValue(true);

    render(
      <CommentsSheet
        postId="p1"
        outbox={testOutbox()}
        authorFirstName="Maya"
        replies={replies}
        friendsMap={friendsMap}
        currentUserId="me"
        savedGifs={[]}
        onSaveCommentGif={onSaveCommentGif}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        onShowToast={vi.fn()}
      />
    );

    // Exactly ONE Save GIF button (for the Bits GIF, NOT for the GIPHY GIF!)
    const saveBtns = screen.getAllByRole('button', { name: 'Save GIF' });
    expect(saveBtns).toHaveLength(1);
    fireEvent.click(saveBtns[0]);

    await waitFor(() => expect(onSaveCommentGif).toHaveBeenCalledWith('c_bits'));
    expect(await screen.findByRole('button', { name: 'Saved' })).toBeDisabled();
  });
});

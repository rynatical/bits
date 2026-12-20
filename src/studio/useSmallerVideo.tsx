import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CapturedVideo } from '../utils/captureFile';
import { MakeError, MakeProblem, RefusedFile } from './engine';
import { makeSmaller } from './makeSmaller';
import { StudioPanel } from './StudioPanel';
import { BrokenPart } from './timeline';

type Panel =
  | { kind: 'making'; done: number }
  | { kind: 'silent'; answer: (goOn: boolean) => void }
  | { kind: 'problem'; detail: string };

const PROBLEMS: Record<Exclude<MakeProblem, 'cancelled' | 'broken'>, string> = {
  left: 'bits has to stay open on your screen while it gets your video ready. Your video is still here.',
  sound: 'Another app is using the sound. Close it and try again. Your video is still here.',
  incomplete:
    'A part of the picture or the sound was missing in the smaller one, so bits did not use it. Close other apps and try again.',
  failed: 'Something went wrong on this phone. Your video is still here, so you can try again.',
};
const aboutBroken = ({ goodSec }: BrokenPart) =>
  `The file is damaged after ${goodSec.toFixed(1)} seconds. Open it in the Video Studio to keep the good part.`;

/**
 * Makes a chosen video that is too large to post smaller, when it is posted. `question` shows how far it
 * is; it belongs on the screen that posts.
 */
export function useSmallerVideo() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Kept, so trying to post again is quick.
  const madeRef = useRef<{ from: Blob; video: CapturedVideo } | null>(null);

  const forget = () => {
    if (madeRef.current) URL.revokeObjectURL(madeRef.current.video.videoUrl);
    madeRef.current = null;
  };
  useEffect(
    () => () => {
      abortRef.current?.abort();
      forget();
    },
    []
  );

  /** Call from a tap. Null when the person cancelled, or was told why it did not work. */
  const getSmaller = async (file: Blob): Promise<CapturedVideo | null> => {
    if (madeRef.current?.from === file) return madeRef.current.video;
    forget();
    const abort = new AbortController();
    abortRef.current = abort;
    setPanel({ kind: 'making', done: 0 });
    try {
      const made = await makeSmaller(file, {
        signal: abort.signal,
        onProgress: (done) => setPanel((p) => (p?.kind === 'making' ? { kind: 'making', done } : p)),
        goOnWithoutSound: () =>
          new Promise((resolve) => {
            const answer = (goOn: boolean) => {
              setPanel({ kind: 'making', done: 0 });
              resolve(goOn);
            };
            setPanel({ kind: 'silent', answer });
          }),
      });
      if (abort.signal.aborted) return null;
      const video = {
        videoUrl: URL.createObjectURL(made.file),
        posterUrl: made.posterUrl,
        durationSec: Math.max(1, Math.round(made.durationSec)),
      };
      madeRef.current = { from: file, video };
      setPanel(null);
      return video;
    } catch (err) {
      if (err instanceof RefusedFile) setPanel({ kind: 'problem', detail: err.message });
      else {
        const problem = err instanceof MakeError ? err.problem : 'failed';
        if (problem === 'cancelled') setPanel(null);
        else setPanel({ kind: 'problem', detail: problem === 'broken' ? aboutBroken((err as MakeError).broken!) : PROBLEMS[problem] });
      }
      return null;
    }
  };

  const progress = (
    <AnimatePresence>
      {panel?.kind === 'making' && (
        <StudioPanel
          key="making"
          title="Getting your video ready"
          detail="It is large, so bits makes it smaller first. This takes about as long as the video plays. Keep bits open until it is done."
          progress={panel.done}
          buttons={[{ label: 'Cancel', onClick: () => abortRef.current?.abort() }]}
        />
      )}
      {panel?.kind === 'silent' && (
        <StudioPanel
          key="silent"
          title="This phone can't play the sound of your video"
          detail="bits can still post the picture, but without any sound."
          buttons={[
            { label: 'Cancel', onClick: () => panel.answer(false) },
            { label: 'Post without sound', onClick: () => panel.answer(true), primary: true },
          ]}
        />
      )}
      {panel?.kind === 'problem' && (
        <StudioPanel
          key="problem"
          title="Your video is not ready yet"
          isProblem
          detail={panel.detail}
          buttons={[{ label: 'OK', onClick: () => setPanel(null), primary: true }]}
        />
      )}
    </AnimatePresence>
  );

  return { getSmaller, progress };
}

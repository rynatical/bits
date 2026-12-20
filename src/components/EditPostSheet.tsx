import React, { useRef, useState } from 'react';
import { bitsApi } from '../api/client';
import { FeedPost, SentPost } from '../types';
import { isUnclear } from '../utils/attempt';
import { plainError } from '../utils/plainError';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { ConfirmDialog, ErrorNote } from './ConfirmDialog';
import { CharactersLeft, PrimaryButton } from './FormParts';
import { Sheet } from './Sheet';

interface EditPostSheetProps {
  post: FeedPost;
  onClose: () => void;
  onEdited: (post: SentPost) => void;
}

/** Changes the text of your Talk, or the caption of your photo or video. */
export const EditPostSheet: React.FC<EditPostSheetProps> = ({ post, onClose, onEdited }) => {
  const isTalk = post.type === 'discussion';
  const before = (isTalk ? post.text : post.caption) ?? '';
  const [words, setWords] = useState(before);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** No answer came back, so it may be saved or not */
  const [unsure, setUnsure] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const sending = useRef(false);

  const changed = words.trim() !== before.trim();
  const max = isTalk ? TEXT_LIMITS.talk : TEXT_LIMITS.caption;
  const canSave = changed && !isTooLong(words, max) && (!isTalk || Boolean(words.trim()) || Boolean(post.voiceMemo));

  const save = async () => {
    if (!canSave || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const text = words.trim();
      const res = await bitsApi.editPost(post.id, isTalk ? { text } : { caption: text });
      onEdited(res.post);
      onClose();
    } catch (err) {
      setUnsure(isUnclear(err));
      setError(plainError(err));
      setBusy(false);
    } finally {
      sending.current = false;
    }
  };

  return (
    <>
      <Sheet
        tall
        title={isTalk ? 'Edit text' : 'Edit caption'}
        onClose={busy ? undefined : () => (changed ? setLeaving(true) : onClose())}
      >
        <div className="space-y-3 pb-4">
          <textarea
            aria-label={isTalk ? 'Text' : 'Caption'}
            autoFocus
            value={words}
            readOnly={busy}
            rows={isTalk ? 7 : 4}
            onChange={(e) => setWords(e.target.value)}
            placeholder={isTalk ? 'What do you want to say?' : 'Add a caption'}
            className="w-full p-4 rounded-[22px] ios-card text-[16px] leading-relaxed text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] resize-none outline-none"
          />
          <CharactersLeft text={words} max={max} />
          {error && <ErrorNote>{error}</ErrorNote>}
          <p className="px-1 text-[12.5px] text-[var(--label-secondary)]">Friends will see that it was edited.</p>
          <PrimaryButton busy={busy} disabled={!canSave} onClick={() => void save()}>
            Save
          </PrimaryButton>
        </div>
      </Sheet>
      {leaving && (
        <ConfirmDialog
          title="Discard your changes?"
          text={unsure ? 'They may not be saved.' : 'Your post stays as it was.'}
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onConfirm={onClose}
          onClose={() => setLeaving(false)}
        />
      )}
    </>
  );
};

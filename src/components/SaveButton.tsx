import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Download, Loader2 } from 'lucide-react';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { useSaveToPhone } from '../utils/useSaveToPhone';

interface SaveButtonProps {
  url: string;
  kind: 'photo' | 'video';
  madeAt?: number;
  onShowToast: (message: string) => void;
  /** It is on the phone now, or in the hands of the app it was shared to. */
  onSaved?: () => void;
  /** For a button without words */
  label?: string;
  className: string;
  iconClass: string;
  children?: React.ReactNode;
}

/** Puts your own photo or video on this phone. */
export const SaveButton: React.FC<SaveButtonProps> = ({
  url,
  kind,
  madeAt,
  onShowToast,
  onSaved,
  label,
  className,
  iconClass,
  children,
}) => {
  const { save } = useSaveToPhone(url, madeAt);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  const tap = async () => {
    if (saving.current) return;
    playSoftTap();
    saving.current = true;
    setBusy(true);
    try {
      const result = await save();
      if (result === 'saved' || result === 'shared') onSaved?.();
      if (result === 'saved') onShowToast(kind === 'video' ? 'Video saved' : 'Photo saved');
      if (result === 'tap-again') onShowToast('It is ready. Tap Save again.');
    } catch (err) {
      onShowToast(plainError(err));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const Icon = busy ? Loader2 : Download;
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.9 }}
      onClick={() => void tap()}
      aria-label={label}
      aria-busy={busy}
      title="Save a copy"
      className={className}
    >
      <Icon className={`${iconClass} ${busy ? 'animate-spin' : ''}`} aria-hidden />
      {children}
    </motion.button>
  );
};

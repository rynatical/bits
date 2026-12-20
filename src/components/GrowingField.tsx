import React from 'react';

interface GrowingFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter. With Shift it starts a new line instead. */
  onEnter: () => void;
  placeholder: string;
  fieldRef: React.RefObject<HTMLTextAreaElement | null>;
}

/**
 * A field that grows upwards with its words, to four lines, and scrolls from there. The same words
 * behind it give it its height: measuring the field would make it small for a moment on every letter,
 * and move the list above it.
 */
export const GrowingField: React.FC<GrowingFieldProps> = ({ value, onChange, onEnter, placeholder, fieldRef }) => (
  <div
    data-words={value}
    className="relative flex-1 min-w-0 rounded-[18px] bg-[var(--bg-secondary)] text-[16px] leading-[22px] after:block after:invisible after:min-h-9 after:max-h-[102px] after:overflow-hidden after:px-3.5 after:py-[7px] after:whitespace-pre-wrap after:break-words after:content-[attr(data-words)_'_']"
  >
    <textarea
      ref={fieldRef}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // 229: a word is still being put together, as Safari says it
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        onEnter();
      }}
      enterKeyHint="send"
      placeholder={placeholder}
      // iPhones add 3 px on each side of the words in a field with several lines
      className="absolute inset-0 w-full h-full resize-none overflow-x-hidden no-scrollbar bg-transparent px-3.5 py-[7px] supports-[-webkit-touch-callout:none]:px-[11px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] placeholder:truncate outline-none"
    />
  </div>
);

import React from 'react';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import { Sheet } from './Sheet';

interface GuardProps {
  /** Shown instead of something that cannot be drawn. `again` tries once more. */
  instead: (again: () => void) => React.ReactNode;
  /** What is drawn. Another post, or the same one with news, gets another try by itself. */
  of?: unknown;
  children: React.ReactNode;
}

/** Keeps a fault in one part of the app from taking down everything around it. */
export class Guard extends React.Component<GuardProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before: GuardProps) {
    if (this.state.failed && before.of !== this.props.of) this.again();
  }

  again = () => this.setState({ failed: false });

  render() {
    return this.state.failed ? this.props.instead(this.again) : this.props.children;
  }
}

const AgainButton: React.FC<{ onClick: () => void; children?: string }> = ({ onClick, children = 'Try again' }) => (
  <button
    type="button"
    onClick={onClick}
    className="h-11 px-5 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[14.5px] font-semibold inline-flex items-center gap-2 cursor-pointer"
  >
    <RefreshCw className="w-4 h-4" />
    {children}
  </button>
);

const Note: React.FC<{ again: () => void; children: string }> = ({ again, children }) => (
  <div className="h-full w-full p-6 flex flex-col items-center justify-center gap-4 text-center bg-[var(--bg-grouped)]">
    <p className="text-[15px] leading-snug text-[var(--label-secondary)]">{children}</p>
    <AgainButton onClick={again} />
  </div>
);

/** Around one post, in the feed or opened on its own. */
export const PostGuard: React.FC<{ post: unknown; children: React.ReactNode }> = ({ post, children }) => (
  <Guard of={post} instead={(again) => <Note again={again}>This post can&apos;t be shown right now.</Note>}>
    {children}
  </Guard>
);

/** Around a tab or a profile. A profile brings its own way back, so this has one too. */
export const PageGuard: React.FC<{ of?: unknown; onBack?: () => void; children: React.ReactNode }> = ({
  of,
  onBack,
  children,
}) => (
  <Guard
    of={of}
    instead={(again) => (
      <div className="relative h-full w-full">
        <Note again={again}>This page can&apos;t be shown right now.</Note>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="tap-area absolute top-0 left-3.5 mt-[calc(env(safe-area-inset-top,0px)+10px)] h-9 px-3 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13.5px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 -ml-1" />
            Back
          </button>
        )}
      </div>
    )}
  >
    {children}
  </Guard>
);

/** Around everything that opens over the screens. */
export const SheetGuard: React.FC<{ of?: unknown; onClose: () => void; children: React.ReactNode }> = ({
  of,
  onClose,
  children,
}) => (
  <Guard
    of={of}
    instead={(again) => (
      <Sheet title="Something went wrong" onClose={onClose}>
        <div className="px-2 pt-1 pb-4 flex flex-col items-center gap-4 text-center">
          <p className="text-[15px] leading-snug text-[var(--label-secondary)]">
            This can&apos;t be shown right now. Everything else still works.
          </p>
          <AgainButton onClick={again} />
        </div>
      </Sheet>
    )}
  >
    {children}
  </Guard>
);

/** Around the whole app, for what nothing inside has caught. */
export const AppGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const tries = React.useRef(0);
  // Starting over on the same page keeps what was typed. Only when that does not help is the page loaded anew.
  const reload = (again: () => void) => (tries.current++ === 0 ? again() : window.location.reload());
  return (
    <Guard
      instead={(again) => (
        <div
          role="alert"
          className="fixed inset-0 px-8 flex flex-col items-center justify-center gap-2 text-center bg-[var(--bg-grouped)] text-[var(--label-primary)]"
        >
          <p className="text-[17px] font-semibold">Something went wrong</p>
          <p className="mb-3 text-[14px] leading-snug text-[var(--label-secondary)]">
            bits has to start again. Everything you have shared is still there.
          </p>
          <AgainButton onClick={() => reload(again)}>Reload</AgainButton>
        </div>
      )}
    >
      {children}
    </Guard>
  );
};

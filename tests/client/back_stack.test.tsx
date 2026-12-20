// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useAskBeforeLeaving } from '../../src/components/DiscardDialog.tsx';
import { EditAvatarSheet } from '../../src/components/EditAvatarSheet.tsx';
import { Sheet } from '../../src/components/Sheet.tsx';
import { BackLayer, closeSheets, settleAddress, useBackLayer } from '../../src/utils/backStack.tsx';

beforeAll(() => void (MotionGlobalConfig.skipAnimations = true));
afterAll(() => void (MotionGlobalConfig.skipAnimations = false));

const depth = () => window.history.state?.bits ?? 0;
const address = () => window.location.pathname + window.location.search;
/** Until the browser's history has one step for each thing that is open. However long that takes. */
const openAre = (count: number) => waitFor(() => expect(depth()).toBe(count), { timeout: 4000 });
const stepped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
/** What Android's back button and the back swipe do. `left` is how many things are open after it. */
const goBack = async (left: number) => {
  await act(async () => {
    const arrived = stepped();
    window.history.back();
    await arrived;
  });
  await openAre(left);
};
const tap = async (name: string, open: number) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await openAre(open);
};

const Draft: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { leave, question } = useAskBeforeLeaving(true, 'Not sent yet.');
  return (
    <div>
      <BackLayer onBack={() => leave(onClose)} />
      <p>A draft</p>
      {question}
    </div>
  );
};

/** A post, a sheet on it, and a sheet with something unsaved. */
const Demo: React.FC = () => {
  const [open, setOpen] = useState<string[]>([]);
  const show = (name: string) => setOpen((now) => [...now, name]);
  const hide = (name: string) => setOpen((now) => now.filter((n) => n !== name));
  return (
    <>
      {['post', 'sheet', 'draft'].map((name) => (
        <button key={name} onClick={() => show(name)}>{`open ${name}`}</button>
      ))}
      <button onClick={() => setOpen(['post', 'draft'])}>swap</button>
      {open.includes('post') && (
        <div>
          <BackLayer onBack={() => hide('post')} path="/post/p1" screen />
          <p>The post</p>
        </div>
      )}
      {open.includes('sheet') && (
        <Sheet title="The sheet" onClose={() => hide('sheet')}>
          words
        </Sheet>
      )}
      {open.includes('draft') && <Draft onClose={() => hide('draft')} />}
    </>
  );
};

afterEach(async () => {
  cleanup();
  await openAre(0); // nothing may stay behind for the next one
});

describe('going back', () => {
  it('closes what lies on top, one at a time, and the address follows', async () => {
    render(<Demo />);
    await tap('open post', 1);
    expect(address()).toBe('/post/p1');
    await tap('open sheet', 2);
    expect(address()).toBe('/post/p1');

    await goBack(1);
    expect(screen.queryByText('words')).toBeNull();
    expect(screen.getByText('The post')).toBeInTheDocument();
    await goBack(0);
    expect(screen.queryByText('The post')).toBeNull();
    expect(address()).toBe('/'); // no step is left, so the next one leaves the app
  });

  it('leaves no steps behind when something is closed with its own button', async () => {
    render(<Demo />);
    await tap('open post', 1);
    await tap('open sheet', 2);
    await tap('Close', 1);
    await goBack(0);
    expect(screen.queryByText('The post')).toBeNull();
  });

  it('does not lose a step back that comes while a closed sheet is still being taken out', async () => {
    render(<Demo />);
    await tap('open post', 1);
    await tap('open sheet', 2);
    // Chrome makes one jump out of two steps that come right after each other
    const go = vi.spyOn(window.history, 'go').mockImplementationOnce(() => {
      go.mockRestore();
      window.history.go(-2);
    });
    await tap('Close', 0);
    expect(screen.queryByText('words')).toBeNull();
    expect(screen.queryByText('The post')).toBeNull();
    expect(address()).toBe('/');
  });

  it('asks before something unsaved is lost, and a second step back keeps it', async () => {
    render(<Demo />);
    await tap('open draft', 1);
    await goBack(2);
    expect(screen.getByText('A draft')).toBeInTheDocument();
    expect(screen.getByText('Not sent yet.')).toBeInTheDocument();
    await goBack(1);
    expect(screen.queryByText('Not sent yet.')).toBeNull();
    expect(screen.getByText('A draft')).toBeInTheDocument();
    await goBack(2);
    await tap('Discard', 0);
    expect(screen.queryByText('A draft')).toBeNull();
  });

  it('closes the sheet for your profile picture, and asks before a photo that is being placed is lost', async () => {
    URL.createObjectURL = () => 'blob:http://localhost/photo';
    URL.revokeObjectURL = () => {};
    const me = { id: 'sam', handle: 'sam', name: 'Sam', initials: 'SA', avatarGradient: '#333', mutualFriendIds: [] };
    const Page: React.FC = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>your picture</button>
          {open && <EditAvatarSheet person={me as never} onClose={() => setOpen(false)} onSaved={vi.fn()} />}
        </>
      );
    };
    render(<Page />);
    await tap('your picture', 1);
    await goBack(0);
    expect(screen.queryByRole('dialog')).toBeNull();

    await tap('your picture', 1);
    fireEvent.change(document.querySelector('input[capture]')!, { target: { files: [new File(['x'], 'IMG_1.jpg')] } });
    await goBack(2);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/isn't saved yet/);
    await goBack(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByAltText('The photo you chose')).toBeInTheDocument();
    await goBack(2);
    await tap('Discard', 0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('takes one step for one sheet that makes way for another', async () => {
    render(<Demo />);
    await tap('open post', 1);
    await tap('open sheet', 2);
    await tap('swap', 2);
    expect(screen.queryByText('words')).toBeNull();
    await tap('open sheet', 3);
  });

  it('goes from a page inside a sheet to its first page, and only then closes it', async () => {
    const Pages: React.FC = () => {
      const [page, setPage] = useState('none');
      if (page === 'none') return <button onClick={() => setPage('first')}>open</button>;
      return page === 'first' ? (
        <Sheet key="first" title="First" onClose={() => setPage('none')}>
          <button onClick={() => setPage('inner')}>further</button>
        </Sheet>
      ) : (
        <Sheet key="inner" title="Inner" onClose={() => setPage('none')} onBack={() => setPage('first')}>
          inside
        </Sheet>
      );
    };
    render(<Pages />);
    await tap('open', 1);
    await tap('further', 2);
    const pushes = vi.spyOn(window.history, 'pushState');
    await goBack(1);
    expect(screen.getByRole('dialog', { name: 'First' })).toBeInTheDocument();
    // Chrome skips pages that were added without a tap, and a second step back would leave the app
    expect(pushes).not.toHaveBeenCalled();
    pushes.mockRestore();
    await goBack(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the inner one first when both open at the same moment', async () => {
    const Outer: React.FC<{ onClose: () => void }> = ({ onClose }) => {
      useBackLayer(onClose);
      const [inner, setInner] = useState(true);
      return inner ? <Draft2 onClose={() => setInner(false)} /> : <p>Only the outer one</p>;
    };
    const Draft2: React.FC<{ onClose: () => void }> = ({ onClose }) => {
      useBackLayer(onClose);
      return <p>The inner one</p>;
    };
    const Both: React.FC = () => {
      const [open, setOpen] = useState(false);
      return open ? <Outer onClose={() => setOpen(false)} /> : <button onClick={() => setOpen(true)}>open both</button>;
    };
    render(<Both />);
    await tap('open both', 2);
    await goBack(1);
    expect(screen.getByText('Only the outer one')).toBeInTheDocument();
    await goBack(0);
    expect(screen.getByRole('button', { name: 'open both' })).toBeInTheDocument();
  });

  it('puts the steps right after a reload in the middle of something', async () => {
    window.history.pushState({ bits: 1 }, '', '/friend/f1');
    window.history.pushState({ bits: 2 }, '', '/post/p1');
    render(<Demo />);
    await tap('open post', 1);
    await waitFor(() => expect(address()).toBe('/post/p1'));
    await goBack(0);
    expect(address()).toBe('/');
  });

  it('shows the address of the feed when there was nothing to open', async () => {
    window.history.replaceState(null, '', '/post/gone');
    settleAddress();
    await waitFor(() => expect(address()).toBe('/'));
  });
});

describe('making room for what a notification opens', () => {
  it('closes the sheets and leaves the screens under them', async () => {
    render(<Demo />);
    await tap('open post', 1);
    await tap('open sheet', 2);
    let done: boolean | undefined;
    void closeSheets().then((closed) => (done = closed));
    await waitFor(() => expect(done).toBe(true));
    expect(screen.queryByText('words')).toBeNull();
    expect(screen.getByText('The post')).toBeInTheDocument();
  });

  it.each([
    ['Keep editing', false],
    ['Discard', true],
  ])('asks first when something is unsaved: "%s"', async (answer, closes) => {
    render(<Demo />);
    await tap('open draft', 1);
    await tap('open sheet', 2);
    let done: boolean | undefined;
    void closeSheets().then((closed) => (done = closed));
    expect(await screen.findByText('Not sent yet.')).toBeInTheDocument();
    expect(done).toBeUndefined();
    await tap(answer, closes ? 0 : 1);
    await waitFor(() => expect(done).toBe(closes));
    expect(screen.queryByText('A draft') === null).toBe(closes);
  });
});

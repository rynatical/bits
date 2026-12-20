// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import { PromptAnswerSheet } from '../../src/components/PromptAnswerSheet.tsx';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';
import * as mediaCache from '../../src/utils/mediaCache.ts';

const REFUSED = /doesn't look like it came from a phone camera or from bits/;
const onPhone = () => Object.defineProperty(HTMLInputElement.prototype, 'capture', { value: '', writable: true, configurable: true });

const picture = (...words: string[]) => new File([new Uint8Array([0xff, 0xd8, 0xff]), words.join(' ')], 'a.jpg', { type: 'image/jpeg' });
const FROM_A_CAMERA = picture('Exif', 'Apple', 'iPhone');
const WITHOUT_CAMERA_DATA = picture('just a picture');

const compose = () =>
  render(
    <ComposeSheet
      context={{ mode: 'photo' }}
      onClose={vi.fn()}
      onPublishDiscussion={vi.fn()}
      onPublishPhoto={vi.fn()}
      onPublishVideoQuick={vi.fn()}
      onOpenVideoStudio={vi.fn()}
    />
  );
const prompt = () =>
  render(
    <PromptAnswerSheet
      mode="answer"
      question="What is in front of you?"
      expiresAt={Date.now() + 60_000}
      onClose={vi.fn()}
      onSeeAnswers={vi.fn()}
      onCaptureComplete={vi.fn()}
      onShowToast={vi.fn()}
    />
  );

/** Gives a file to the button that opens the phone's camera. */
const takeWithPhoneCamera = async (container: HTMLElement, file: File) => {
  const input = container.querySelector('input[type="file"][capture="environment"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
    await new Promise((done) => setTimeout(done, 20));
  });
};

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/fake');
  URL.revokeObjectURL = vi.fn();
  // jsdom can't draw. Like the real one, this marks whatever it gets as made in bits
  vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/BITS');
  vi.spyOn(mediaCache, 'generateLowResProxyDataUrl').mockResolvedValue('data:image/jpeg;base64,/9j/small');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLInputElement.prototype as { capture?: string }).capture;
});

describe.each([
  ['a post', compose],
  ['an answer to the Daily Prompt', prompt],
])('the phone camera button of %s', (_, open) => {
  it('on a computer, where it only picks a file, takes no more than a camera makes', async () => {
    const { container } = open();
    await takeWithPhoneCamera(container, WITHOUT_CAMERA_DATA);
    expect(screen.queryByAltText('Your photo')).toBeNull();
    expect(screen.getByText(REFUSED)).toBeInTheDocument();
    expect(mediaAuth.downscaleImageTo720p).not.toHaveBeenCalled();
    cleanup();

    const again = open();
    await takeWithPhoneCamera(again.container, FROM_A_CAMERA);
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
  });

  it('on a phone takes what its camera made, also without camera data', async () => {
    onPhone();
    const { container } = open();
    await takeWithPhoneCamera(container, WITHOUT_CAMERA_DATA);
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
    expect(screen.queryByText(REFUSED)).toBeNull();
  });
});

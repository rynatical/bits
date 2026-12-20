// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoStudioPage } from '../../src/components/VideoStudioPage.tsx';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';

const CLIP = 'blob:http://localhost/my-clip';

function renderStudio(onPublish = vi.fn().mockResolvedValue(true)) {
  const onShowToast = vi.fn();
  const view = render(
    <VideoStudioPage
      videoUrl={CLIP}
      posterUrl="data:image/jpeg;base64,/9j/poster"
      durationSec={7}
      initialCaption="Evening"
      onBack={vi.fn()}
      onPublish={onPublish}
      onShowToast={onShowToast}
    />
  );
  return { ...view, onPublish, onShowToast };
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/layer');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('VideoStudioPage', () => {
  it('opens with only the captured clip and offers nothing it cannot publish', () => {
    const { container } = renderStudio();

    expect([...container.querySelectorAll('video')].map((v) => v.getAttribute('src'))).toEqual([CLIP]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).not.toMatch(/voiceover|room tone|overlay|duplicate|trim|720p|LUT|iPhone/i);
  });

  it('publishes exactly what the preview shows: light, text and the added layer', async () => {
    vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'phone-camera' });
    vi.spyOn(mediaAuth, 'downscaleImageTo720p').mockResolvedValue('data:image/jpeg;base64,/9j/layer');
    const { container, onPublish } = renderStudio();

    const layerInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(layerInput, { target: { files: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    fireEvent.change(screen.getByLabelText('Brightness'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Contrast'), { target: { value: '-5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: ' Sunday ' } });
    fireEvent.change(screen.getByLabelText('Vertical position'), { target: { value: '70' } });

    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
    expect(onPublish).toHaveBeenCalledWith({
      caption: 'Evening',
      brightness: 12,
      contrast: -5,
      overlayText: 'Sunday',
      overlayTextY: 70,
      secondLayer: { url: 'data:image/jpeg;base64,/9j/layer', kind: 'photo' },
    });
  });

  it('refuses a layer that is not a camera capture, with the reason', async () => {
    const { container, onShowToast } = renderStudio();
    const layerInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(layerInput, {
      target: { files: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])], 'shot.png', { type: 'image/png' })] },
    });

    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith(expect.stringMatching(/Screenshots/)));
    expect(container.querySelector('img')).toBeNull();
  });
});

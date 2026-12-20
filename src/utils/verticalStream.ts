import { isVertical, verticalCrop } from './pictureShape';

export interface VerticalStream {
  stream: MediaStream;
  /** The camera's own stream, which changes shape when the phone is turned. */
  direct: boolean;
  stop: () => void;
}

/**
 * What to record so the video is upright 9:16: the camera itself when it already is, otherwise its middle,
 * redrawn for every camera picture. `preview` is the playing <video> that shows the camera.
 */
export function openVerticalStream(preview: HTMLVideoElement, camera: MediaStream): VerticalStream {
  const pictureSize = () => ({ width: preview.videoWidth, height: preview.videoHeight });
  if (isVertical(pictureSize())) return { stream: camera, direct: true, stop: () => {} };

  const canvas = document.createElement('canvas');
  const { width, height } = verticalCrop(pictureSize());
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  const draw = () => {
    if (!preview.videoWidth || !preview.videoHeight) return;
    // Measured each time: the phone may be turned while recording
    const crop = verticalCrop(pictureSize());
    ctx?.drawImage(preview, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  };

  // Once per camera picture where the browser can tell, so no picture is drawn twice or skipped
  const perPicture = typeof preview.requestVideoFrameCallback === 'function';
  let handle = 0;
  const loop = () => {
    draw();
    handle = perPicture ? preview.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
  };
  loop();

  const [picture] = canvas.captureStream(30).getVideoTracks();
  return {
    stream: new MediaStream([picture, ...camera.getAudioTracks()]),
    direct: false,
    stop: () => {
      if (perPicture) preview.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      picture.stop();
    },
  };
}

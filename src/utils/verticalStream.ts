import { isVertical, verticalCrop } from './pictureShape';

export interface VerticalStream {
  stream: MediaStream;
  /** The camera's own stream, which changes shape when the phone is turned. */
  direct: boolean;
  stop: () => void;
}

/** Whether this browser can record a picture that bits draws itself. */
export const canRedraw = (): boolean => typeof HTMLCanvasElement.prototype.captureStream === 'function';

/**
 * What to record so the video is upright 9:16: the camera itself when it already is, otherwise its middle,
 * redrawn for every camera picture. `preview` is the playing <video> that shows the camera.
 * `mirrored` turns the picture around, the way a viewfinder shows the front camera; that always needs redrawing.
 */
export function openVerticalStream(preview: HTMLVideoElement, camera: MediaStream, mirrored: boolean): VerticalStream {
  const pictureSize = () => ({ width: preview.videoWidth, height: preview.videoHeight });
  if (!mirrored && isVertical(pictureSize())) return { stream: camera, direct: true, stop: () => {} };

  const canvas = document.createElement('canvas');
  const { width, height } = verticalCrop(pictureSize());
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (mirrored) {
    ctx?.translate(width, 0);
    ctx?.scale(-1, 1);
  }

  const draw = () => {
    if (!preview.videoWidth || !preview.videoHeight) return;
    // Measured each time: the phone may be turned while recording
    const crop = verticalCrop(pictureSize());
    ctx?.drawImage(preview, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  };

  // Once per camera picture where the browser can tell, so no picture is drawn twice or skipped. Every drawing is
  // recorded then: a limit of 30 keeps its own time and lost up to one picture in seven of a 30 fps camera.
  const perPicture = typeof preview.requestVideoFrameCallback === 'function';
  const [picture] = (perPicture ? canvas.captureStream() : canvas.captureStream(30)).getVideoTracks();
  let handle = 0;
  const loop = () => {
    draw();
    handle = perPicture ? preview.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
  };
  loop();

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

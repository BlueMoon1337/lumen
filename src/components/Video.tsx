import type { ComponentProps } from 'react';
import { useFreed } from './useFreed';

/** Lets go of a video's player, with its file and the pictures it has read ahead: hundreds of megabytes after a few videos. */
function stop(video: HTMLVideoElement) {
  video.pause();
  video.srcObject = null;
  video.removeAttribute('src');
  video.load();
}

/** A video on the page. Once it's off the page its player goes too. */
export function Video({ ref, ...props }: ComponentProps<'video'>) {
  return <video ref={useFreed(ref, stop)} {...props} />;
}

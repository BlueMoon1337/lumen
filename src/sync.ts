import { isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';
import { reloadMedia } from './media';
import type { OutputFrame } from './types';

// The control window sends OutputFrames to output windows: over the desktop app's own
// events in Lumen's desktop app, and over a BroadcastChannel in a browser.

const CHANNEL = 'lumen-output';

// Frames are numbered by the control window that sent them (`from`, new each time it opens), so an
// output window can tell a frame that arrives after a newer one, and keep the newer: the desktop
// app delivers each event in a task of its own, so two sent together can arrive the other way round.
type ChannelMessage =
  | { type: 'frame'; frame: OutputFrame; from?: string; n?: number }
  // A media item plays from another file now: it was reconnected, or replaced in Finder.
  | { type: 'media'; id: string }
  | { type: 'hello' };

interface Channel {
  post(message: ChannelMessage): void;
  close(): void;
}

function openChannel(onMessage: (message: ChannelMessage) => void): Channel {
  if (isTauri()) {
    let stop: (() => void) | undefined;
    let closed = false;
    let ready = false;
    const listening = listen<ChannelMessage>(CHANNEL, (e) => onMessage(e.payload)).then((unlisten) => {
      ready = true;
      if (closed) unlisten();
      else stop = unlisten;
    });
    return {
      // Only speak once listening, so a new output window can't miss the reply to its hello. Then at
      // once: waited for again, a new slide went to the screens after the operator window's redraw.
      post: (message) => void (ready ? emit(CHANNEL, message) : listening.then(() => emit(CHANNEL, message))),
      close: () => {
        closed = true;
        stop?.();
      },
    };
  }
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e: MessageEvent<ChannelMessage>) => e.data && onMessage(e.data);
  return { post: (message) => channel.postMessage(message), close: () => channel.close() };
}

/** Control window: answers new output windows and pushes every change. */
export function startBroadcasting(getFrame: () => OutputFrame) {
  const from = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let n = 0;
  const channel = openChannel((message) => {
    // The frame showing now: the last one sent.
    if (message.type === 'hello') channel.post({ type: 'frame', frame: getFrame(), from, n });
  });
  return {
    send: (frame: OutputFrame) => channel.post({ type: 'frame', frame, from, n: ++n }),
    mediaChanged: (id: string) => channel.post({ type: 'media', id }),
    close: () => channel.close(),
  };
}

/** Whether a frame (`n` from the control window `from`) is older than, or the same as, the last one shown. */
export const newerSeen = (last: { from: string; n: number } | null, from: string, n: number) => !!last && last.from === from && n <= last.n;

/** Output windows: the latest frame from the control window. */
export function useRemoteFrame(): OutputFrame | null {
  const [frame, setFrame] = useState<OutputFrame | null>(null);
  useEffect(() => {
    let last: { from: string; n: number } | null = null;
    const channel = openChannel((message) => {
      // Not the file this window showed it from before.
      if (message.type === 'media') reloadMedia(message.id);
      if (message.type !== 'frame') return;
      if (message.from !== undefined && message.n !== undefined) {
        if (newerSeen(last, message.from, message.n)) return;
        last = { from: message.from, n: message.n };
      }
      setFrame(message.frame);
    });
    channel.post({ type: 'hello' });
    return () => channel.close();
  }, []);
  return frame;
}

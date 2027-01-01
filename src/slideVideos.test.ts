import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seekTo, setLiveVideoElement } from './liveVideo';
import { getSequence } from './lyrics';
import { useStore } from './store';

const s = () => useStore.getState();
const video = (id: string) => ({ id, name: id, kind: 'video' as const, mime: 'video/mp4', playback: 'stop' as const });
/** The video on the Media layer has played to its end, and holds its last frame. */
const ended = (yes = true) => setLiveVideoElement({ ended: yes } as HTMLMediaElement);
/** How often the live video has been started over. */
let before = 0;
const startedOver = () => {
  const times = s().live.mediaRestart - before;
  before = s().live.mediaRestart;
  return times;
};
/** A presentation of these slides, each with its video, if it has one. */
const make = (...videos: (string | null)[]) => {
  const id = s().createPresentation({ title: 'Sermon' }, videos.map((_, i) => `Slide ${i + 1}`).join('\n\n'));
  getSequence(s().presentations[id]).forEach(({ slide }, i) => videos[i] && s().updateSlide(id, slide.id, { media: videos[i] }));
  s().select(id);
  return id;
};

beforeEach(() => {
  s().clearAll();
  useStore.setState({ media: [video('testimony'), video('background')], sidebar: 'library', mode: 'show' });
  ended(false);
  startedOver();
});
afterEach(() => setLiveVideoElement(null));

describe('a slide’s video', () => {
  it('starts with its slide, and plays on when the slide is shown again', () => {
    const id = make(null, 'testimony', null);
    s().goLive(id, 1);
    expect(s().live.mediaId).toBe('testimony');
    s().goLive(id, 1);
    s().goLive(id, 2);
    s().goLive(id, 1);
    expect(startedOver()).toBe(0);
  });

  it('plays again once it has ended, or was paused', () => {
    const id = make(null, 'testimony', null);
    s().goLive(id, 1);
    for (const stop of [() => ended(), () => s().setMediaPaused(true)]) {
      stop();
      s().goLive(id, 1);
      expect([startedOver(), s().live.mediaPaused]).toEqual([1, false]);
      // Back from another slide
      s().goLive(id, 2);
      expect(startedOver()).toBe(0);
      stop();
      s().goLive(id, 1);
      expect([startedOver(), s().live.mediaPaused]).toEqual([1, false]);
      ended(false);
    }
  });

  it('holds its last frame through the next slides with the same one', () => {
    const id = make('background', 'background', 'background', null);
    s().goLive(id, 0);
    ended();
    s().next();
    s().next();
    s().prev();
    expect(startedOver()).toBe(0);
    // After a clear too
    s().clearSlide();
    s().next();
    expect([startedOver(), s().live.slide?.index]).toEqual([0, 2]);
    // The song from the top, after a slide without it
    s().next();
    s().goLive(id, 0);
    expect(startedOver()).toBe(1);
  });

  it('makes way for another slide’s, and starts again after it', () => {
    const id = make('testimony', 'background');
    s().goLive(id, 0);
    ended();
    s().goLive(id, 1);
    expect([s().live.mediaId, startedOver()]).toEqual(['background', 0]);
    ended(false);
    s().goLive(id, 0);
    expect([s().live.mediaId, startedOver()]).toEqual(['testimony', 0]);
  });

  it('plays again with an announcement that comes round again', () => {
    const id = make('testimony', null);
    s().updatePresentation(id, { destination: 'announcements', autoAdvance: { seconds: 5, loop: true } });
    s().goLive(id, 0);
    ended();
    s().advanceLayer('announcement');
    expect(startedOver()).toBe(0);
    s().advanceLayer('announcement');
    expect([s().live.announcement?.index, startedOver()]).toEqual([0, 1]);
  });
});

it('shows a video again that has ended, from its slide’s menu or as a random countdown', () => {
  s().setLiveMedia('testimony');
  s().setLiveMedia('testimony');
  expect(startedOver()).toBe(0);
  ended();
  s().setLiveMedia('testimony');
  expect(startedOver()).toBe(1);
  s().setLiveMedia('background');
  expect(startedOver()).toBe(0);
});

it('plays on from where it’s moved to, unless it’s paused or at its end', () => {
  const at = (paused: boolean, to: number, still = true) => {
    let played = 0;
    const v = { currentTime: 60, duration: 60, paused: still, play: () => (played++, Promise.resolve()) };
    seekTo(v as unknown as HTMLMediaElement, to, paused);
    return [v.currentTime, played];
  };
  expect(at(false, 50)).toEqual([50, 1]);
  expect(at(true, 50)).toEqual([50, 0]);
  expect(at(false, 60)).toEqual([60, 0]);
  // Playing already
  expect(at(false, 50, false)).toEqual([50, 0]);
});

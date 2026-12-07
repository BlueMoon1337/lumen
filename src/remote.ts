import { FADE_OUT_SECONDS, fadeOutMusic } from './components/AudioPlayer';
import { useStore, type AppState } from './store';

/**
 * Lumen Remote: Player (github.com/BlueMoon1337/Player), on this computer or another one on the
 * local network, can play a random countdown or the outro, from boxes at either end of its song
 * list, and fade out the music on the Audio layer and clear the screen to the logo. The desktop app answers Player (src-tauri/src/remote.rs); this side tells it what there is
 * to play, and plays it when asked, as the buttons here do. Settings ▸ Player ▸ "Player can play the
 * countdown and outro, and fade the music" turns it off.
 */

/** What Player can ask for. */
export type RemoteCommand = 'random-countdown' | 'outro' | 'fade-music';
const COMMANDS: RemoteCommand[] = ['random-countdown', 'outro', 'fade-music'];

/** What Player is told it can play. */
export interface RemoteStatus {
  allowed: boolean;
  /** How many countdown videos there are. */
  countdowns: number;
  /** The active outro's name, if there is one. */
  outro: string | null;
  /** The track on the Audio layer, if any. */
  music: string | null;
  /** More for Player's boxes, passed on as it is by the desktop app: the active logo's name. */
  details: { logo: string | null };
  /**
   * Each command Player can send: null when it can be done now, else why not. The desktop app
   * answers by this, so a new command needs only the interface (an interface update).
   */
  can: Record<RemoteCommand, string | null>;
}

export function remoteStatus(s: Pick<AppState, 'media' | 'settings' | 'live'>): RemoteStatus {
  const outro = s.media.find((m) => m.id === s.settings.outroMediaId);
  const music = s.live.audioId ? (s.media.find((m) => m.id === s.live.audioId)?.name ?? 'Music') : null;
  const countdowns = s.media.filter((m) => m.kind === 'video' && m.countdown).length;
  const logo = s.media.find((m) => m.id === s.settings.logoMediaId);
  return {
    allowed: s.settings.playerRemote !== false,
    countdowns,
    outro: outro ? outro.name : null,
    music,
    details: { logo: logo ? logo.name : null },
    can: {
      'random-countdown': countdowns ? null : 'Lumen has no countdown videos (Media ▸ Countdowns).',
      outro: outro ? null : 'Lumen has no outro (Media ▸ Outro).',
      // Fades the music (if any) and clears the screen to the logo: always something to do.
      'fade-music': null,
    },
  };
}

/** The operator window is told to show a pairing code (`code`), or to take it down. */
export interface PairPrompt {
  code: string | null;
  /** The Player's computer. */
  name: string;
  /** How long the code works. */
  seconds: number;
  /** Taken down because the Player is now paired. */
  paired: boolean;
}

/** How long a pairing code still works, as the card says it: "1:30", "45 seconds", "1 second". */
export function pairingTimeLeft(left: number): string {
  if (left >= 60) return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return `${left} second${left === 1 ? '' : 's'}`;
}

/** A Player paired with this Lumen (Settings ▸ Player). */
export interface PairedPlayer {
  id: string;
  name: string;
  /** When, in milliseconds since 1970. */
  pairedAt: number;
}

/** What Player asked for: a command, and for a fade, how long it takes. */
export interface RemoteRequest {
  what: string;
  seconds?: number | null;
}

/** Does what Player asked for, if it's allowed. */
export function playForRemote({ what, seconds }: RemoteRequest) {
  const s = useStore.getState();
  if (s.settings.playerRemote === false || !COMMANDS.includes(what as RemoteCommand)) return;
  if (what === 'random-countdown') s.playRandomCountdown();
  else if (what === 'outro') s.playOutro();
  else if (what === 'fade-music') {
    // The music fades out over Player's Fade Length; everything else clears now, and the logo comes up.
    fadeOutMusic(seconds ?? FADE_OUT_SECONDS);
    useStore.getState().clearToLogo();
  }
}

/** In the desktop app's operator window: keeps the desktop app told, and plays what Player asks for. */
export function startPlayerRemote(): () => void {
  const bridge = window.lumenDesktop;
  if (!bridge?.setRemoteStatus) return () => {};
  let sent = '';
  const send = () => {
    const status = remoteStatus(useStore.getState());
    const json = JSON.stringify(status);
    if (json === sent) return;
    sent = json;
    bridge.setRemoteStatus(status);
  };
  send();
  const stopStore = useStore.subscribe(send);
  const stopPlay = bridge.onRemotePlay(playForRemote);
  return () => {
    stopStore();
    stopPlay();
  };
}

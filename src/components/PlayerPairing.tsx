import { useEffect, useState } from 'react';
import { notify } from '../notices';
import { pairingTimeLeft, type PairedPlayer, type PairPrompt } from '../remote';
import { useStore } from '../store';

/**
 * Lumen Remote pairing (src-tauri/src/remote.rs). When Player on another computer asks to pair,
 * the operator window shows a six-digit code to type into Player; once it's typed, that Player can
 * play the countdown and outro and fade the music. Closing the code stops it working (and Lumen
 * turns down new requests for a minute).
 *
 * It's a card in the corner, not a dialog: anyone on the network can ask, and during a service the
 * slides and buttons have to stay usable underneath.
 */
export function PairingPrompt() {
  const [prompt, setPrompt] = useState<(PairPrompt & { until: number }) | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const allowed = useStore((s) => s.settings.playerRemote !== false);
  const close = () => {
    setPrompt(null);
    void window.lumenDesktop?.remoteCancelPairing?.();
  };
  useEffect(
    () =>
      window.lumenDesktop?.onRemotePair?.((p) => {
        if (p.code) {
          // The countdown starts from now, not from when the last prompt's timer stopped.
          setNow(Date.now());
          return setPrompt({ ...p, until: Date.now() + p.seconds * 1000 });
        }
        setPrompt(null);
        if (p.paired) notify(`Player on “${p.name}” is paired: it can play the countdown and outro, and fade the music.`, 'success');
      }),
    [],
  );
  useEffect(() => {
    if (!prompt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [prompt]);
  const left = prompt ? Math.max(0, Math.ceil((prompt.until - now) / 1000)) : 0;
  useEffect(() => {
    if (prompt && !left) setPrompt(null);
  }, [prompt, left]);
  // Player turned off in Settings: its code can't pair it any more, so it comes down and stops working.
  useEffect(() => {
    if (prompt && !allowed) close();
  }, [prompt, allowed]);
  if (!prompt?.code) return null;
  return (
    <div className="pairing-card" role="dialog" aria-modal="false" aria-labelledby="pairing-card-title">
      <h3 id="pairing-card-title">Pair Player</h3>
      <p>Player on “{prompt.name}” wants to play the countdown and outro, and fade the music, here. To let it, type this code in Player:</p>
      <div className="pairing-code" aria-label={`Code ${prompt.code.split('').join(' ')}`}>
        {prompt.code.slice(0, 3)} {prompt.code.slice(3)}
      </div>
      <p className="muted small-print">
        The code works for {pairingTimeLeft(left)} more. If you didn’t expect this, close it: nothing changes.
      </p>
      <div className="dialog-actions">
        <button className="btn" onClick={close}>
          Don’t Pair
        </button>
      </div>
    </div>
  );
}

/** Settings ▸ Player: the Players paired with this Lumen, each with Remove. */
export function PairedPlayers() {
  const bridge = window.lumenDesktop;
  const [players, setPlayers] = useState<PairedPlayer[] | null>(null);
  useEffect(() => {
    if (!bridge?.remotePlayers) return;
    const load = () =>
      void bridge.remotePlayers!()
        .then(setPlayers)
        .catch(() => setPlayers([]));
    load();
    // A Player paired while Settings is open shows up.
    return bridge.onRemotePair?.((p) => p.paired && load());
  }, [bridge]);
  if (!bridge?.remotePlayers || !players) return null;
  const remove = async (p: PairedPlayer) => {
    try {
      await bridge.remoteUnpair!(p.id);
      setPlayers((list) => list?.filter((x) => x.id !== p.id) ?? null);
    } catch (e) {
      notify(`Couldn’t remove “${p.name}”: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };
  return (
    <div className="paired-players">
      <p className="muted small-print">
        {players.length
          ? 'Paired Players on other computers (Player on this computer needs no pairing):'
          : 'Player on another computer has to be paired first: in Player, Settings ▸ Connections ▸ Lumen ▸ Pair, then type the code Lumen shows. Player on this computer needs no pairing.'}
      </p>
      {players.map((p) => (
        <div key={p.id} className="paired-player">
          <span>
            {p.name}
            <span className="muted"> · paired {new Date(p.pairedAt).toLocaleDateString()}</span>
          </span>
          <button className="btn small" onClick={() => void remove(p)}>
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { biblesByLanguage, offlineBibles, ONLINE_BIBLES, ONLINE_LANGUAGE } from '../bible';
import { useStore } from '../store';
import { closeVerse, showVerse, useVerse, verseBibles, type VersePart } from '../verseOfDay';
import { isAsking } from './Ask';
import { useKeyboardInside } from './keyboardInside';
import { IconButton } from './ui';

/**
 * The verse of the day (src/verseOfDay.ts), over the operator's window. It stays until it's closed:
 * with Close, the ✕, Return or Escape, but not by a click beside it. Mount once, in the control window.
 */
export function VerseOfDay() {
  const shown = useVerse((s) => s.shown);
  return shown && <VerseWindow parts={shown} />;
}

function VerseWindow({ parts }: { parts: VersePart[] }) {
  // The window itself has the focus, not Close: Space, which changes slides, would close it unread.
  const box = useRef<HTMLDivElement>(null);
  useKeyboardInside(box);
  // It keeps it when another window opens under it (a file opened with Lumen asks which library it goes in).
  useEffect(() => {
    const onFocus = (e: FocusEvent) =>
      (e.target as Element).closest('.dialog-backdrop:not(.verse-backdrop, .ask-backdrop)') && box.current?.focus({ preventScroll: true });
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  // Closed, the focus goes back to where it was, or to the window under it.
  const [from] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      const under = document.querySelector<HTMLElement>('.dialog');
      const back = from instanceof HTMLElement && from !== document.body && from.isConnected && (!under || under.contains(from));
      (back ? from : under)?.focus({ preventScroll: true });
    },
    [from],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'Escape' && e.key !== 'Enter') || isAsking()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeVerse();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div
      className="dialog-backdrop verse-backdrop"
      // Keep the focus in the window, and keys from reaching the slides behind it.
      onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div
        ref={box}
        className={`dialog verse-window ${parts.length > 1 ? 'two' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Verse of the Day"
        tabIndex={-1}
      >
        <header className="dialog-header">
          <h2>Verse of the Day</h2>
          <IconButton icon="close" title="Close" onClick={closeVerse} />
        </header>
        <div className="dialog-body">
          <div className="verse-parts">
            {parts.map((p, i) => (
              <figure key={i} dir="auto">
                {p.text ? <blockquote>{p.text}</blockquote> : <p className="muted">{p.problem}</p>}
                <figcaption>
                  {p.reference && <b>{p.reference}</b>} <span className="muted">{p.bible}</span>
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="dialog-actions">
            <button className="btn primary" onClick={closeVerse}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Settings ▸ Verse of the Day: on or off, and the Bible, or two, it's read from. */
export function VerseOfDaySection() {
  const settings = useStore((s) => s.settings);
  const bibles = useStore((s) => s.bibles);
  const { updateSettings } = useStore.getState();
  const [first, second = 'none'] = verseBibles(settings, bibles);
  const groups = [
    ...biblesByLanguage(offlineBibles(bibles)).map(([language, list]) => ({ label: language, list })),
    { label: `Online, public domain (${ONLINE_LANGUAGE})`, list: ONLINE_BIBLES },
  ];
  const choices = (taken?: string) =>
    groups.map(({ label, list }) => (
      <optgroup key={label} label={label}>
        {list.map((b) => (
          <option key={b.id} value={b.id} disabled={b.id === taken}>
            {b.name}
          </option>
        ))}
      </optgroup>
    ));
  // The second one chosen as the first: they change places.
  const chooseFirst = (id: string) => updateSettings({ verseBible: id, verseSecondBible: id === second ? first : second });
  // An online Bible takes a moment.
  const [reading, setReading] = useState(false);
  const showOne = async () => {
    setReading(true);
    await showVerse();
    setReading(false);
  };
  const online = [first, second].some((id) => ONLINE_BIBLES.some((b) => b.id === id));
  return (
    <section className="settings-section verse-settings">
      <h4>Verse of the Day</h4>
      <label className="check-row">
        <input type="checkbox" checked={settings.verseOfDay !== false} onChange={(e) => updateSettings({ verseOfDay: e.target.checked })} />
        Show a verse of the day each time Lumen opens
      </label>
      <label className="field-row">
        <span>Bible</span>
        <select value={first} onChange={(e) => chooseFirst(e.target.value)}>
          {choices()}
        </select>
      </label>
      <label className="field-row">
        <span>Second Bible, shown beside it</span>
        <select value={second} onChange={(e) => updateSettings({ verseBible: first, verseSecondBible: e.target.value })}>
          <option value="none">None</option>
          {choices(first)}
        </select>
      </label>
      <div className="button-row">
        <button className="btn" disabled={reading} onClick={() => void showOne()}>
          Show One Now
        </button>
      </div>
      <p className="muted small-print">
        A well-known verse, picked at random. It stays on this window until you close it, and never goes on your screens.
        {online && ' The online Bibles need the internet.'}
      </p>
    </section>
  );
}

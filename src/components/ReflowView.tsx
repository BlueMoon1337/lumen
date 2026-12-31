import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react';
import { layOutWords, reflowWords } from '../deckSlides';
import {
  bracketHeadings,
  getSequence,
  HEADER,
  parseLyrics,
  presentationToText,
  readLyrics,
  renamedGroups,
  renameRepeats,
  songSelectFooter,
} from '../lyrics';
import { notify } from '../notices';
import { useStore } from '../store';
import { endTyping, keepTyping, savesTyping } from '../typing';
import { count, newlines } from '../util';
import type { Presentation } from '../types';
import { EditOutline, Inspector, NoPresentation } from './EditView';

/**
 * Puts `text` in place of the field's selection as typing would, so Undo takes it back (setting
 * the value wipes what Undo remembers). Returns whether it could (the field has to be focused).
 */
function typeInto(el: HTMLTextAreaElement, text: string): boolean {
  if (document.activeElement !== el) return false;
  try {
    return document.execCommand('insertText', false, text);
  } catch {
    return false;
  }
}

export function ReflowView() {
  const p = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  if (!p) return <NoPresentation />;
  return (
    <>
      <EditOutline presentation={p} />
      <main className="reflow-center">
        <ReflowEditor key={p.id} presentation={p} />
      </main>
      <Inspector presentation={p} tabs={['presentation']} footer={<FormattingHelp />} />
    </>
  );
}

function ReflowEditor({ presentation: p }: { presentation: Presentation }) {
  const spellcheck = useStore((s) => s.settings.spellcheck !== false);
  const [text, setText] = useState(() => presentationToText(p));
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(text);
  latest.current = text;
  const dirty = useRef(false);
  // The presentation's words as last shown or committed here.
  const known = useRef(text);
  const input = useRef<HTMLTextAreaElement>(null);

  // Changes made elsewhere meanwhile (the slide list's menus, Undo) show here, rather than the next
  // keystroke putting the old words back. What's typed is left as typed while it's being committed.
  useEffect(() => {
    const now = presentationToText(p);
    if (now === known.current || dirty.current) return;
    known.current = now;
    setText(now);
  }, [p]);

  // Changing a field Lumen sets itself (renaming repeats): its input isn't typing to commit.
  const rewriting = useRef(false);
  // Groups renamed here: each old name (lowercase) and the name it was given.
  const renamed = useRef(new Map<string, string>());

  // A repeat under a name a group had here (its rename taken back by Undo, the group's own not
  // yet) still repeats that group, rather than leaving the arrangement until Undo gets there.
  const withOldNames = (value: string) => {
    if (!renamed.current.size) return value;
    const named = new Set(parseLyrics(value).groups.map((g) => g.name.toLowerCase()));
    const now = new Map<string, string>();
    for (const old of renamed.current.keys()) {
      if (named.has(old)) continue;
      let name = renamed.current.get(old);
      const seen = new Set<string>();
      while (name && !named.has(name.toLowerCase()) && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        name = renamed.current.get(name.toLowerCase());
      }
      if (name && named.has(name.toLowerCase())) now.set(old, name);
    }
    return now.size ? renameRepeats(value, now).text : value;
  };

  const commit = (value: string) => {
    const before = useStore.getState().presentations[p.id];
    const read = withOldNames(value);
    reflowWords(p.id, read);
    let after = useStore.getState().presentations[p.id];
    if (!before || !after) return;
    const renames = renamedGroups(before, after);
    renames.forEach((name, old) => renamed.current.set(old, name));
    // Renamed again ([Coro] taken back to [Cor] by Undo): a repeat under a name it had before still repeats it.
    if (renames.size && withOldNames(value) !== read) {
      reflowWords(p.id, withOldNames(value));
      after = useStore.getState().presentations[p.id] ?? after;
    }
    known.current = presentationToText(after);
    // A group renamed: the headers repeating it further down take its new name here too, as they
    // did in the arrangement, so the next change doesn't leave them out. The caret stays put.
    if (!renames.size) return;
    const el = input.current;
    const caret = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : [];
    const next = renameRepeats(value, renames, caret);
    if (next.text === value) return;
    if (el) {
      // Only what changed is replaced, as one step that Undo takes back before the typing.
      let from = 0;
      while (from < value.length && value[from] === next.text[from]) from++;
      let tail = 0;
      while (tail < value.length - from && tail < next.text.length - from && value.at(-1 - tail) === next.text.at(-1 - tail)) tail++;
      el.setSelectionRange(from, value.length - tail);
      rewriting.current = true;
      const typed = typeInto(el, next.text.slice(from, next.text.length - tail));
      rewriting.current = false;
      if (!typed || el.value !== next.text) el.value = next.text;
      if (caret.length) el.setSelectionRange(next.at[0], next.at[1]);
    }
    latest.current = next.text;
    setText(next.text);
  };

  // Commit shortly after typing stops; flush on unmount so nothing is lost.
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      if (!dirty.current) return;
      reflowWords(p.id, withOldNames(latest.current));
      endTyping();
    },
    [p.id],
  );

  // Words typed into a laid-out slide that weren't put on it yet (Lumen quit first).
  useEffect(() => void layOutWords(p.id), [p.id]);

  // A [Group] header half typed ("[Cor", "[]", "[Coro] (2") waits: committed, it would be words, and
  // the group's slides would join the one above until the "]" is typed. Words after a whole one
  // ("[Leader] Lord, we pray") don't wait: they're words.
  const typingHeader = () => {
    const el = input.current;
    if (!el || document.activeElement !== el) return false;
    const at = el.selectionStart;
    const end = el.value.indexOf('\n', at);
    const line = el.value.slice(el.value.lastIndexOf('\n', at - 1) + 1, end < 0 ? undefined : end).trim();
    if (!line.startsWith('[') || HEADER.test(line)) return false;
    const count = (c: string) => line.split(c).length - 1;
    return !line.includes(']') || /^\[\s*\]/.test(line) || count('(') > count(')') || count('[') > count(']');
  };

  const flush = () => {
    clearTimeout(pending.current);
    commit(latest.current);
    dirty.current = false;
    endTyping();
  };
  useEffect(() => savesTyping(input.current, () => dirty.current && !typingHeader() && flush()));

  const onChange = (value: string) => {
    setText(value);
    if (rewriting.current) return;
    dirty.current = true;
    keepTyping({ field: 'reflow', presentation: p.id, before: known.current, text: withOldNames(value) });
    clearTimeout(pending.current);
    const later = () => {
      if (typingHeader()) pending.current = setTimeout(later, 300);
      else flush();
    };
    pending.current = setTimeout(later, 300);
  };

  // Lyrics pasted from SongSelect or a song site: the names of their sections ("Verse 1", "Coro")
  // become [groups], as Import Text makes them, and SongSelect's footer goes in the song's details.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const pasted = newlines(e.clipboardData.getData('text/plain'));
    if (!pasted.includes('\n')) return;
    // Where a block starts (a section's name only starts one there), or in the middle of one.
    const atStart = /(^|\n[ \t]*\n)[ \t]*$/.test(el.value.slice(0, el.selectionStart));
    const read = atStart
      ? readLyrics(pasted)
      : (({ text, details }) => ({ text: bracketHeadings(`.\n${text}`).slice(2), details, title: undefined }))(songSelectFooter(pasted));
    const s = useStore.getState();
    const now = s.presentations[p.id];
    if (!now) return;
    // Details the song doesn't have yet, and its title if it has none of its own.
    const details = Object.fromEntries(Object.entries(read.details).filter(([k, v]) => v && !now[k as keyof typeof read.details]));
    const title =
      read.title && /^(?:(?:untitled|new (?:presentation|song))(?: \d+)?)?$/i.test(now.title.trim()) ? { title: read.title } : {};
    const named = read.text !== pasted;
    if (!named && !Object.keys(details).length && !read.title) return;
    e.preventDefault();
    if (!typeInto(el, read.text)) {
      el.setRangeText(read.text, el.selectionStart, el.selectionEnd, 'end');
      onChange(el.value);
    }
    if (Object.keys(details).length || title.title) s.updatePresentation(p.id, { ...details, ...title });
    const said = [
      named && 'section names became [groups]',
      Object.keys(details).length && 'SongSelect’s footer went in the song’s details',
      title.title && `the song is now called “${title.title}”`,
    ].filter((x): x is string => !!x);
    const list = said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : said[0];
    if (list) notify(`Pasted as lyrics: ${list}.`, 'info', 5000);
  };

  const slideCount = useMemo(() => getSequence(p).length, [p]);

  return (
    <div className="reflow">
      <div className="pres-bar">
        <span className="pres-title">{p.title}</span>
        <span className="pres-bar-spacer" />
        <span className="muted">
          {count(p.groups.length, 'group')} · {count(slideCount, 'slide')}
        </span>
      </div>
      <textarea
        ref={input}
        className="reflow-input"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
        spellCheck={spellcheck}
        autoFocus={!text}
        placeholder={'[Verse 1]\nFirst line of the first slide\nSecond line\n\nNext slide…\n\n[Chorus]\n…'}
      />
    </div>
  );
}

function FormattingHelp() {
  return (
    <section className="insp-section help">
      <div className="insp-heading">Reflow formatting</div>
      <dl>
        <dt>[Chorus]</dt>
        <dd>Starts a group</dd>
        <dt>blank line</dt>
        <dd>Starts a new slide</dd>
        <dt>[Coro], [Verso 2]</dt>
        <dd>Spanish names work too, colored as Chorus and Verse 2 are</dd>
        <dt>[Coro] ( 2x )</dt>
        <dd>Marks after the name, like ( 2x ), x3 or [Final], are left off</dd>
        <dt>[Chorus] again</dt>
        <dd>With no lines under it, repeats the group in the arrangement</dd>
        <dt>~ text</dt>
        <dd>Caption under the slide, e.g. a verse reference</dd>
        <dt>&gt; text</dt>
        <dd>Note for the stage display only</dd>
        <dt>(blank)</dt>
        <dd>A slide with no words</dd>
        <dt>\[Repeat 2x]</dt>
        <dd>A backslash keeps a line as words, not a group, caption or note</dd>
        <dt>\</dt>
        <dd>Alone on a line: an empty line in the slide</dd>
        <dt>--- Not in the arrangement ---</dt>
        <dd>Groups under it are kept but not played (a ProPresenter arrangement can leave some out). Move one above it to play it there</dd>
        <dt>Pasted lyrics</dt>
        <dd>Section names on lines of their own (Verse 1, Coro) become groups, and SongSelect’s footer goes in the song’s details</dd>
      </dl>
      <p className="small-print muted">
        Per-slide layout and backgrounds made in Edit are kept when you reflow, also when a group is renamed or a slide moves to another
        group. A slide kept laid out as it was in ProPresenter (several text boxes, or mixed fonts or colors) shows its words here: changed,
        they go in its boxes, their formatting kept.
      </p>
    </section>
  );
}

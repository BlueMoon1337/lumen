import { useEffect, useMemo, useRef, useState } from 'react';
import { getSequence, HEADER, presentationToText, renamedGroups, renameRepeats } from '../lyrics';
import { useStore } from '../store';
import { count } from '../util';
import type { Presentation } from '../types';
import { EditOutline, Inspector, NoPresentation } from './EditView';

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
  const { setPresentationText } = useStore.getState();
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

  const commit = (value: string) => {
    const before = useStore.getState().presentations[p.id];
    setPresentationText(p.id, value);
    const after = useStore.getState().presentations[p.id];
    if (!before || !after) return;
    known.current = presentationToText(after);
    // A group renamed: the headers repeating it further down take its new name here too, as they
    // did in the arrangement, so the next change doesn't leave them out. The caret stays put.
    const renames = renamedGroups(before, after);
    if (!renames.size) return;
    const el = input.current;
    const caret = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : [];
    const next = renameRepeats(value, renames, caret);
    if (next.text === value) return;
    if (el) {
      el.value = next.text;
      if (caret.length) el.setSelectionRange(next.at[0], next.at[1]);
    }
    latest.current = next.text;
    setText(next.text);
  };

  // Commit shortly after typing stops; flush on unmount so nothing is lost.
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      if (dirty.current) setPresentationText(p.id, latest.current);
    },
    [p.id, setPresentationText],
  );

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

  const onChange = (value: string) => {
    setText(value);
    dirty.current = true;
    clearTimeout(pending.current);
    const later = () => {
      if (typingHeader()) return void (pending.current = setTimeout(later, 300));
      commit(latest.current);
      dirty.current = false;
    };
    pending.current = setTimeout(later, 300);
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
      </dl>
      <p className="small-print muted">
        Per-slide layout and backgrounds made in Edit are kept when you reflow, also when a group is renamed or a slide moves to another
        group.
      </p>
    </section>
  );
}

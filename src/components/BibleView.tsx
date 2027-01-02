import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  anotherBible,
  bibleLanguage,
  biblesByLanguage,
  bookLabel,
  BUILT_IN,
  formatRange,
  KJV,
  loadBibleText,
  lookupOnline,
  lookupRange,
  offlineBibles,
  ONLINE_BIBLES,
  ONLINE_LANGUAGE,
  parseReference,
  referenceIn,
  STANDARD_BOOKS,
  type BibleBookMeta,
  type BibleMeta,
  type Passage,
  type PassageRange,
} from '../bible';
import { enoughToSearch, searchBible, type BibleMatches } from '../search';
import { count } from '../util';
import {
  BIBLE_DRAFT_ID,
  BIBLE_LIVE_ID,
  bibleGroups,
  bibleSettings,
  buildBibleSlides,
  rangeLabel,
  sameBibleSlides,
  slideCapacity,
  SPLIT_COLORS,
  splitVerseColors,
  verseNumbers,
} from '../bibleSlides';
import { importBibleFile } from '../commands';
import { getSequence } from '../lyrics';
import { notify } from '../notices';
import { useFontsVersion } from '../fonts';
import { useStore, versePlace } from '../store';
import { versesLibrary } from '../libraryIcons';
import { defaultThemes } from '../seed';
import type { BibleReferences, BibleSettings, BibleSlot, BibleTranslation, Category, Theme } from '../types';
import { SlidePreview } from './Canvas';
import { openContextMenu, type ContextEntries } from './ContextMenu';
import { deleteBible } from './deleting';
import { useListPlace } from './listPlace';
import { MenuSelect, type MenuEntry } from './MenuSelect';
import { LibraryOptions } from './Sidebar';
import { VerseNumber } from './ShowView';
import { Dialog, IconButton, pickFiles, Popover } from './ui';

/** The keys that step through Bible mode's verse slides (clickers send some of them), and which way. */
export const BIBLE_STEPS: Record<string, 1 | -1 | undefined> = {
  ArrowRight: 1,
  ArrowDown: 1,
  PageDown: 1,
  ' ': 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  PageUp: -1,
};

/** A translation Bible mode can read: on this computer (imported, or Lumen's own) or online. */
interface Source {
  id: string;
  name: string;
  abbreviation: string;
  books: BibleBookMeta[];
  local?: BibleMeta;
  license: string;
}

function sourceFor(id: string, bibles: BibleMeta[]): Source {
  const online = ONLINE_BIBLES.find((b) => b.id === id);
  if (online)
    return {
      id,
      name: online.name,
      abbreviation: online.abbreviation,
      books: STANDARD_BOOKS,
      license: `${online.name} is in the public domain. Lumen looks it up online through bible-api.com.`,
    };
  // One that isn't on this computer (the library came from another) gives way to one that always is.
  const local = offlineBibles(bibles).find((b) => b.id === id) ?? KJV;
  return {
    id: local.id,
    name: local.name,
    abbreviation: local.abbreviation,
    books: local.books,
    local,
    license:
      local.license ||
      `${local.name} came from a ProPresenter Bible file that doesn't include its license. Check the publisher's terms before showing it in public.`,
  };
}

const fetchPassage = (src: Source, range: PassageRange) => (src.local ? lookupRange(src.local, range) : lookupOnline(src.id, range));

/** How long the Bibles on this computer wait for an online one beside them, in ms, before they're shown without it. */
const SOON = 600;

/** The verse just after (or before) a passage, moving into the next chapter or book. */
function neighbourVerse(range: PassageRange, books: BibleBookMeta[], delta: 1 | -1): string | null {
  const index = books.findIndex((b) => b.code === range.book.code);
  let book = books[index];
  if (!book) return null;
  let chapter: number;
  let verse: number;
  if (delta > 0) {
    chapter = range.endChapter;
    verse = range.endVerse + 1;
    if (verse > book.verses[chapter - 1]) {
      chapter++;
      verse = 1;
      if (chapter > book.verses.length) {
        book = books[index + 1];
        if (!book) return null;
        chapter = 1;
      }
    }
  } else {
    chapter = range.chapter;
    verse = range.verse - 1;
    if (verse < 1) {
      chapter--;
      if (chapter < 1) {
        book = books[index - 1];
        if (!book) return null;
        chapter = book.verses.length;
      }
      verse = book.verses[chapter - 1];
    }
  }
  return `${bookLabel(book)} ${chapter}:${verse}`;
}

/** The template with the chosen box highlighted, like the thumbnails in ProPresenter's Verse and Reference menus. */
function SlotThumb({ theme, slot }: { theme: Theme; slot: 'text' | 'caption' }) {
  const own = slot === 'caption' && theme.captionBox;
  const box = own ? theme.captionBox! : theme;
  let x = (box.inset.left / 100) * 160;
  let w = ((100 - box.inset.left - box.inset.right) / 100) * 160;
  let top = (box.inset.top / 100) * 90;
  let h = ((100 - box.inset.top - box.inset.bottom) / 100) * 90;
  let bar = slot === 'text' ? Math.min(h, 14) : Math.min(h, 6);
  if (slot === 'caption' && !own) {
    // No caption box: the caption is a small line under the text.
    bar = 5;
    top = top + h / 2 + 9;
    h = bar;
  }
  if (slot === 'caption') {
    const narrow = w * 0.55;
    x = box.textAlign === 'right' ? x + w - narrow : box.textAlign === 'center' ? x + (w - narrow) / 2 : x;
    w = narrow;
  }
  const y = box.verticalAlign === 'top' ? top : box.verticalAlign === 'bottom' ? top + h - bar : top + (h - bar) / 2;
  return (
    <svg className="slot-thumb" viewBox="0 0 160 90" aria-hidden="true">
      <rect width="160" height="90" fill="#000" />
      <rect x={x} y={y} width={w} height={bar} rx="1" fill="#f2cf3b" />
    </svg>
  );
}

/** A verse slide's right-click menu: show it, or copy it (or the whole passage) to paste into a presentation. */
function bibleSlideMenu(index: number, slideId: string): ContextEntries {
  const s = useStore.getState();
  const draft = s.presentations[BIBLE_DRAFT_ID];
  return [
    { label: 'Show Slide', action: () => s.showBibleSlide(index) },
    '-',
    { label: 'Copy Slide', action: () => s.copySlides(BIBLE_DRAFT_ID, [slideId]) },
    {
      label: 'Copy All Slides',
      action: () =>
        draft &&
        s.copySlides(
          BIBLE_DRAFT_ID,
          getSequence(draft).map((e) => e.slide.id),
        ),
    },
  ];
}
export function BibleView() {
  const settings = useStore((s) => s.settings);
  const bibles = useStore((s) => s.bibles);
  const themes = useStore((s) => s.themes);
  const playlists = useStore((s) => s.playlists);
  const selectedId = useStore((s) => s.selectedPresentationId);
  const selected = useStore((s) => (s.selectedPresentationId ? s.presentations[s.selectedPresentationId] : undefined));
  const draft = useStore((s) => s.presentations[BIBLE_DRAFT_ID]);
  const liveCopy = useStore((s) => s.presentations[BIBLE_LIVE_ID]);
  const live = useStore((s) => s.live.slide);
  const view = useStore((s) => s.settings.slideView);
  const gridSize = useStore((s) => s.settings.gridSize);
  const s = useStore.getState();

  const b = bibleSettings(settings, bibles[0]?.id);
  // Merges into the settings as they are now: the typing timer calls this after other options may have changed.
  const update = (patch: Partial<BibleSettings>) => s.updateSettings({ bible: { ...useStore.getState().settings.bible, ...patch } });
  // Where saved passages go: the library chosen, or the one for scripture if that's gone.
  const libraries = useStore((st) => st.libraries);
  const library = versesLibrary(libraries, b.library);
  const libraryName = libraries.find((l) => l.id === library)?.name ?? 'the library';
  const template = themes.find((t) => t.id === b.themeId) ?? themes.find((t) => t.id === 'theme-bible') ?? themes[0] ?? defaultThemes[0];
  const sources = b.translations.map((t) => sourceFor(t.bibleId, bibles));
  const primary = sources[0];

  const [input, setInput] = useState(b.reference);
  // With the translations they were looked up in, so a changed list doesn't mix them up, and what was asked for.
  const [passages, setPassages] = useState<{ sources: string; asked: string; found: (Passage | null)[] } | null>(null);
  const [status, setStatus] = useState<{ loading?: string; error?: string }>({});
  const [pop, setPop] = useState<'options' | 'license' | null>(null);
  const [saving, setSaving] = useState(false);

  const range = useMemo(() => parseReference(b.reference, primary.books), [b.reference, primary.books]);
  const apply = (text: string) => {
    setInput(text);
    if (text.trim() !== b.reference) update({ reference: text.trim() });
  };

  // A Bible on this computer answers instantly, so passages follow the typing; online ones wait for Return.
  useEffect(() => {
    if (!primary.local || input.trim() === b.reference) return;
    const t = setTimeout(() => {
      if (!('error' in parseReference(input, primary.books))) update({ reference: input.trim() });
    }, 300);
    return () => clearTimeout(t);
    // update() reads the latest settings each render; re-run only when the typing or translation changes.
  }, [input, primary.local]);

  // Raised by Return on a passage that couldn't be looked up (no internet, say), to try it again.
  const [attempt, setAttempt] = useState(0);
  const sourceKey = JSON.stringify(sources.map((x) => x.id));
  const fetchKey = JSON.stringify(['error' in range ? range.error : formatRange(range), sourceKey]);
  useEffect(() => {
    if ('error' in range) {
      setPassages(null);
      setStatus({ error: b.reference ? range.error : undefined });
      return;
    }
    let alive = true;
    if (!primary.local) setStatus({ loading: 'Looking up…' });
    // A passage that can't be had in one translation leaves that one out, not the slides. An online
    // one may take a while, or never answer: those on this computer are shown without it meanwhile.
    const found: (Passage | null)[] = sources.map(() => null);
    const problems: (string | undefined)[] = [];
    const show = () => {
      if (!alive) return;
      const waiting = sources.filter((_, i) => !found[i] && !problems[i]).map((src) => src.abbreviation);
      if (found.some(Boolean)) {
        setPassages({ sources: sourceKey, asked: fetchKey, found: [...found] });
        const out = sources.flatMap((src, i) => (problems[i] ? [`${src.abbreviation} isn’t shown. ${problems[i]}`] : []));
        setStatus(waiting.length ? { loading: `Looking up ${waiting.join(' and ')}…` } : { error: out.join(' ') || undefined });
      } else if (waiting.length) setStatus({ loading: 'Looking up…' });
      else {
        setPassages(null);
        setStatus({ error: problems[0] });
      }
    };
    let soon: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      soon = undefined;
      show();
    }, SOON);
    void Promise.all(
      sources.map(async (src, i) => {
        try {
          found[i] = await fetchPassage(src, range);
        } catch (e) {
          problems[i] = e instanceof Error ? e.message : String(e);
        }
        if (!soon) show();
      }),
    ).then(() => {
      if (!soon) return;
      clearTimeout(soon);
      show();
    });
    return () => {
      alive = false;
      clearTimeout(soon);
    };
  }, [fetchKey, attempt]);
  /** Return in the passage field: looks it up, again if it (or a translation beside it) couldn't be found. */
  const lookUp = () => {
    if (input.trim() !== b.reference) apply(input);
    else if (status.error || (passages?.sources === sourceKey && passages.found.includes(null))) setAttempt((n) => n + 1);
  };

  // Return in the passage field hands the arrow keys (and Space) to the slides, so the passage can be shown
  // with them at once; typing there again, or a click, takes them back for the text.
  const lookedUp = useRef(false);
  const onRefKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter') {
      lookUp();
      lookedUp.current = true;
      return;
    }
    const step = BIBLE_STEPS[e.key];
    // A passage that wasn't found is for putting right.
    if (!step || !lookedUp.current || 'error' in range || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const here = passages?.asked === fetchKey;
    if (!here && !status.loading) return;
    e.preventDefault();
    // Not while it's still being looked up, when the slides here are the last passage's.
    if (here) s.bibleStep(step);
  };

  // Turn the passage into slides in the template, and keep Bible mode's working presentation in step.
  const optionsKey = JSON.stringify([b.translations, b.showVerseNumbers, b.breakOnNewVerse, b.displayTranslation, b.references]);
  // Measured in the template's font: again once fonts finish loading, so slides split as they'll show.
  const fontsVersion = useFontsVersion();
  const content = useMemo(() => {
    // Until the new list's lookup is back, the old passages aren't shown under the new translations.
    const found = passages?.sources === sourceKey ? passages.found : null;
    const first = found?.find((p) => p);
    if (!found || !first) return null;
    const { verses } = first;
    const last = verses[verses.length - 1];
    return {
      title: `${first.reference} (${first.translation_id})`,
      // Which verses they are, in whatever translation.
      verses: `${first.range?.book.code ?? verses[0].book_name} ${verses[0].chapter}:${verses[0].verse}-${last.chapter}:${last.verse} ${verses.length}`,
      slides: buildBibleSlides(found, b, slideCapacity(template)),
      // The whole passage, for the thumbnails; a single verse is named on its own.
      passage: verses.length > 1 || verses[0].end ? rangeLabel(verses) : null,
      oneChapter: verses.every((v) => v.chapter === verses[0].chapter),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passages, sourceKey, optionsKey, template, fontsVersion]);
  const colors = useStore(useShallow((st) => splitVerseColors(st.settings)));
  useEffect(() => {
    if (!content) return;
    const made = { title: content.title, themeId: template.id, ...bibleGroups(content.slides, colors) };
    // The same ones stay (after Edit, say, or the window starting again), so the slide on screen is still lit.
    if (!draft || !sameBibleSlides(draft, made)) s.setBibleDraft(made);
  }, [content, template.id, colors]);

  const seq = draft && content ? getSequence(draft) : [];
  // Each verse's number in the Split Verse Colors in turn, the same on every slide of a verse.
  const verseColor = new Map(draft?.groups.map((g, i) => [g.id, colors[i % colors.length]]));
  const liveIndex = live?.presentationId === BIBLE_LIVE_ID && liveCopy && draft && liveCopy.updatedAt === draft.updatedAt ? live.index : -1;
  // With none of these slides on screen, the one the arrow keys go on from is highlighted: the last one there before a
  // clear, or the verse that is there, in the passage looked up again.
  const { at, lastIndex } = useStore(
    useShallow((st) => {
      const place = versePlace(st);
      return { at: place?.ref ?? null, lastIndex: place?.index ?? -1 };
    }),
  );
  const mark = (i: number) => (i === liveIndex ? 'live' : liveIndex < 0 && i === lastIndex ? 'selected' : '');
  const root = useRef<HTMLDivElement>(null);
  const table = view === 'list';
  useListPlace(
    root,
    // A passage just found has its slides a moment later: until then, the list shows the last one's.
    {
      list: seq.length && draft?.title === content?.title ? (content?.verses ?? null) : null,
      part: null,
      picked: true,
      at,
      index: lastIndex,
    },
    useMemo(() => ({ table, gridSize }), [table, gridSize]),
  );

  const setRow = (i: number, patch: Partial<BibleTranslation>) =>
    update({ translations: b.translations.map((row, j) => (j === i ? { ...row, ...patch } : row)) });
  // A new main translation names the passage's book its own way, so "Juan 3:16" still works in English.
  const pickTranslation = (i: number, bibleId: string, books = sourceFor(bibleId, bibles).books) => {
    const reference = i === 0 ? referenceIn(b.reference, primary.books, books) : b.reference;
    if (reference !== b.reference) setInput(reference);
    update({ reference, translations: b.translations.map((row, j) => (j === i ? { ...row, bibleId } : row)) });
  };

  const importBible = async (row?: number) => {
    const [file] = await pickFiles('.rvbible', false);
    if (!file) return;
    try {
      const meta = await importBibleFile(file);
      notify(`Imported ${meta.abbreviation} (${count(meta.books.length, 'book')}).`, 'success');
      if (row != null) pickTranslation(row, meta.id, meta.books);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  // Book › Chapter › Verse, built only as each submenu opens.
  const passageMenu: MenuEntry[] = primary.books.map((book) => ({
    type: 'submenu',
    label: bookLabel(book),
    entries: () =>
      book.verses.map((count, c): MenuEntry => ({
        type: 'submenu',
        label: String(c + 1),
        entries: () => [
          { type: 'item', value: `${book.code}:${c + 1}:0`, label: 'Whole chapter' },
          { type: 'separator' },
          ...Array.from({ length: count }, (_, v): MenuEntry => ({
            type: 'item',
            value: `${book.code}:${c + 1}:${v + 1}`,
            label: String(v + 1),
          })),
        ],
      })),
  }));
  const menuValue = 'error' in range ? '' : `${range.book.code}:${range.chapter}:${range.wholeChapters ? 0 : range.verse}`;
  const pickPassage = (value: string) => {
    const [code, chapter, verse] = value.split(':');
    const book = primary.books.find((x) => x.code === code);
    if (book) apply(verse === '0' ? `${bookLabel(book)} ${chapter}` : `${bookLabel(book)} ${chapter}:${verse}`);
  };

  // The Bibles on this computer by language; the online ones under Other Bibles.
  const translationMenu: MenuEntry[] = [
    ...biblesByLanguage(offlineBibles(bibles)).flatMap(([language, list]): MenuEntry[] => [
      { type: 'header', label: language },
      ...list.map((m): MenuEntry => ({ type: 'item', value: m.id, label: m.name, detail: m.abbreviation })),
    ]),
    { type: 'separator' },
    {
      type: 'submenu',
      label: 'Other Bibles',
      entries: [
        { type: 'header', label: `${ONLINE_LANGUAGE} · online, public domain` },
        ...ONLINE_BIBLES.map((o): MenuEntry => ({ type: 'item', value: o.id, label: o.name, detail: o.abbreviation })),
      ],
    },
    { type: 'separator' },
    { type: 'item', value: '__import', label: 'Import Bible (.rvbible)…' },
  ];
  const slotMenu: MenuEntry[] = [
    { type: 'item', value: 'none', label: 'None' },
    { type: 'separator' },
    {
      type: 'item',
      value: 'caption',
      label: template.captionBox?.name ?? 'Caption',
      thumbnail: <SlotThumb theme={template} slot="caption" />,
    },
    { type: 'item', value: 'text', label: template.textName ?? 'Text', thumbnail: <SlotThumb theme={template} slot="text" /> },
  ];
  const slotName = (slot: BibleSlot) =>
    slot === 'none' ? 'None' : slot === 'caption' ? (template.captionBox?.name ?? 'Caption') : (template.textName ?? 'Text');

  const step = (delta: 1 | -1) => {
    if ('error' in range) return;
    // From all that's shown: a verse joined with others ("6-7") is left for the one after them.
    const shown = passages?.asked === fetchKey ? passages.found[0]?.range : undefined;
    const next = neighbourVerse(shown ?? range, primary.books, delta);
    if (next) apply(next);
  };

  const saveMenu: MenuEntry[] = [
    { type: 'item', value: 'save', label: 'Save As…', disabled: !seq.length },
    {
      type: 'item',
      value: 'copy',
      label: 'Copy to Selected Presentation',
      disabled: !seq.length || !selected || selected.hidden,
      title: selected ? `Adds these slides to “${selected.title}”` : 'Select a presentation in the Library first',
    },
    {
      type: 'submenu',
      label: 'Save to Playlist',
      disabled: !seq.length || !playlists.length,
      entries: [
        { type: 'header', label: `Saved in ${libraryName}, added to:` },
        ...playlists.map((p): MenuEntry => ({ type: 'item', value: `playlist:${p.id}`, label: p.name })),
      ],
    },
    { type: 'separator' },
    {
      type: 'submenu',
      label: `Library: ${libraryName}`,
      entries: [
        { type: 'header', label: 'Save passages in' },
        ...libraries.map((l): MenuEntry => ({ type: 'item', value: `library:${l.id}`, label: l.name, checked: l.id === library })),
      ],
    },
  ];
  const onSave = (value: string) => {
    if (value.startsWith('library:')) return update({ library: value.slice(8) });
    if (!draft) return;
    if (value === 'save') setSaving(true);
    else if (value === 'copy' && selectedId && selected) {
      s.copyBibleTo(selectedId);
      notify(`Added ${draft.title} to “${selected.title}”.`, 'success');
    } else if (value.startsWith('playlist:')) {
      const playlist = playlists.find((p) => p.id === value.slice(9));
      s.saveBible({ title: draft.title, category: library, playlistId: playlist?.id });
      notify(`Saved ${draft.title} in ${libraryName} and added it to the ${playlist?.name ?? ''} playlist.`, 'success');
    }
  };

  return (
    <div ref={root} className="show-view bible-view">
      <div className="bible-bar">
        <div className="bible-ref">
          <input
            value={input}
            onChange={(e) => {
              lookedUp.current = false;
              setInput(e.target.value);
            }}
            onPointerDown={() => (lookedUp.current = false)}
            onKeyDown={onRefKey}
            onBlur={() => !primary.local && apply(input)}
            placeholder={primary.local && bibleLanguage(primary.local) === 'Spanish' ? 'Juan 3:16' : 'John 3:16'}
            aria-label="Passage"
            autoFocus
          />
          <MenuSelect
            label="Choose a passage"
            className="bible-ref-menu"
            value={menuValue}
            display=""
            entries={passageMenu}
            onChange={pickPassage}
          />
        </div>
        <BibleSearch source={primary} onPick={apply} />
        <span className="pres-bar-spacer" />
        <div className="popover-anchor">
          <button className={`btn ${pop === 'options' ? 'on' : ''}`} onClick={() => setPop(pop === 'options' ? null : 'options')}>
            Options
          </button>
          <Popover open={pop === 'options'} onClose={() => setPop(null)} align="right" className="bible-options-pop">
            <BibleOptions settings={b} update={update} template={template} onImport={() => void importBible()} />
          </Popover>
        </div>
      </div>
      <div className="bible-rows">
        {b.translations.map((row, i) => (
          <div className="bible-row" key={i}>
            <MenuSelect
              label="Translation"
              className="bible-translation"
              value={row.bibleId}
              display={sources[i].name}
              entries={translationMenu}
              onChange={(id) => (id === '__import' ? void importBible(i) : pickTranslation(i, id))}
            />
            <div className="bible-slot">
              Verse
              <MenuSelect
                label="Verse box"
                value={row.verse}
                display={slotName(row.verse)}
                entries={slotMenu}
                onChange={(v) => setRow(i, { verse: v as BibleSlot })}
              />
            </div>
            <div className="bible-slot">
              Reference
              <MenuSelect
                label="Reference box"
                value={row.reference}
                display={slotName(row.reference)}
                entries={slotMenu}
                onChange={(v) => setRow(i, { reference: v as BibleSlot })}
              />
            </div>
            <span className="pres-bar-spacer" />
            {i === 0 ? (
              <>
                <div className="popover-anchor">
                  <button className="link-btn" onClick={() => setPop(pop === 'license' ? null : 'license')}>
                    License
                  </button>
                  <Popover open={pop === 'license'} onClose={() => setPop(null)} align="right" className="bible-license-pop">
                    {sources.map((src) => (
                      <p key={src.id}>
                        <b>{src.name}</b> ({src.abbreviation})<br />
                        <span className="muted">{src.license}</span>
                      </p>
                    ))}
                  </Popover>
                </div>
                <IconButton
                  icon="plus"
                  title="Add a translation (shown alongside)"
                  disabled={b.translations.length >= 3}
                  onClick={() =>
                    update({
                      translations: [
                        ...b.translations,
                        {
                          bibleId: anotherBible(
                            b.translations.map((row) => row.bibleId),
                            bibles,
                          ),
                          verse: 'text',
                          reference: 'none',
                        },
                      ],
                    })
                  }
                />
              </>
            ) : (
              <IconButton
                icon="close"
                title="Remove this translation"
                onClick={() => update({ translations: b.translations.filter((_, j) => j !== i) })}
              />
            )}
          </div>
        ))}
      </div>
      {status.error || status.loading ? (
        <div className={`bible-status ${status.error ? 'error' : ''}`}>{status.error ?? status.loading}</div>
      ) : null}
      {seq.length ? (
        table ? (
          <div className="slide-list">
            {seq.map(({ group, slide }, i) => (
              <div
                key={slide.id}
                role="button"
                tabIndex={-1}
                className={`slide-row ${mark(i)}`}
                onClick={() => s.showBibleSlide(i)}
                onContextMenu={(e) => openContextMenu(e, bibleSlideMenu(i, slide.id))}
              >
                <span className="slide-row-label bible-label">{group.name}</span>
                <span className="slide-row-text">{slide.text}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="slide-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${gridSize}px, 1fr))` }}>
            {seq.map(({ group, slide }, i) => (
              <div
                key={slide.id}
                role="button"
                tabIndex={-1}
                className={`slide-thumb ${mark(i)}`}
                onClick={() => s.showBibleSlide(i)}
                onContextMenu={(e) => openContextMenu(e, bibleSlideMenu(i, slide.id))}
                title="Click to show"
              >
                <div className="slide-thumb-canvas">
                  <SlidePreview text={slide.text} caption={slide.caption} theme={template} />
                </div>
                <div className="slide-thumb-label bible-label">
                  <span className="slide-number">{i + 1}</span>
                  {content?.passage ? (
                    <>
                      <span className="slide-group">{content.passage}</span>
                      <VerseNumber
                        number={verseNumbers(group.name, content.oneChapter)}
                        color={verseColor.get(group.id) ?? SPLIT_COLORS[0]}
                      />
                    </>
                  ) : (
                    <span className="bible-slide-verse">{group.name}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="show-empty">
          <p>Type a passage such as “John 3:16-18” or “Psalm 23”, or pick one from the menu next to it.</p>
          <p className="muted">
            Click a slide to show it · <kbd>→</kbd> <kbd>←</kbd> next and previous verse
          </p>
        </div>
      )}
      <div className="pane-footer">
        <MenuSelect label="Save" className="bible-save" value="" display="Save As…" entries={saveMenu} onChange={onSave} />
        <span className="pane-footer-spacer" />
        <button className="verse-step" disabled={'error' in range} onClick={() => step(-1)} title="The verse before this passage">
          ‹ Verse
        </button>
        <button className="verse-step" disabled={'error' in range} onClick={() => step(1)} title="The verse after this passage">
          Verse ›
        </button>
        <span className="pane-footer-spacer" />
        <IconButton icon="grid" title="Grid view" active={view !== 'list'} onClick={() => s.updateSettings({ slideView: 'grid' })} />
        <IconButton icon="list" title="List view" active={view === 'list'} onClick={() => s.updateSettings({ slideView: 'list' })} />
        <input
          type="range"
          className="pink-range"
          min={140}
          max={420}
          value={gridSize}
          disabled={view === 'list'}
          onChange={(e) => s.updateSettings({ gridSize: Number(e.target.value) })}
          aria-label="Slide size"
          title="Slide size"
        />
      </div>
      {saving && draft && (
        <SaveDialog
          title={draft.title}
          library={library}
          onClose={() => setSaving(false)}
          onSave={(title, category) => {
            const id = s.saveBible({ title, category });
            setSaving(false);
            const name = useStore.getState().libraries.find((l) => l.id === category)?.name ?? 'the library';
            if (id) notify(`Saved “${title}” to ${name}.`, 'success');
          }}
        />
      )}
    </div>
  );
}

/** How many of the verses found are listed at first, and how many more each time the list is scrolled near its end. */
const AT_A_TIME = 60;

/** Finds verses containing every word typed, in a Bible on this computer. */
function BibleSearch({ source, onPick }: { source: Source; onPick: (reference: string) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<BibleMatches | null>(null);
  const [listed, setListed] = useState(AT_A_TIME);
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const meta = source.local;

  useEffect(() => {
    if (!meta || !enoughToSearch(query)) {
      setFound(null);
      setOpen(false);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void loadBibleText(meta.id).then((text) => {
        if (!alive || !text) return;
        setFound(searchBible(meta, text, query));
        setListed(AT_A_TIME);
        list.current?.scrollTo(0, 0);
        setOpen(true);
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, meta]);
  const results = useMemo(() => found?.first(listed) ?? [], [found, listed]);

  return (
    <div className="popover-anchor bible-search">
      <label className="pop-search">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => found?.count && setOpen(true)}
          placeholder={meta ? 'Search' : 'Online Bibles can’t be searched'}
          disabled={!meta}
          aria-label="Search the Bible"
        />
      </label>
      <Popover open={open && !!query.trim()} onClose={() => setOpen(false)} className="bible-search-pop">
        {found?.count ? (
          <>
            <p className="pop-count">{found.count === 1 ? '1 verse' : `${found.count.toLocaleString()} verses`}</p>
            <ul
              ref={list}
              className="pop-results"
              onScroll={({ currentTarget: el }) => {
                if (listed < found.count && el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight)
                  setListed(listed + AT_A_TIME);
              }}
            >
              {results.map((r) => (
                <li key={r.reference}>
                  <button
                    onClick={() => {
                      onPick(r.reference);
                      setOpen(false);
                    }}
                  >
                    <span className="pop-result-title">{r.reference}</span>
                    <span className="pop-result-line">{r.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="pop-empty">No verses contain all of those words.</p>
        )}
      </Popover>
    </div>
  );
}

const REFERENCE_STYLES: [BibleReferences, string][] = [
  ['verse', 'Verse References'],
  ['passage-each', 'Passage Each'],
  ['passage-last', 'Passage Last'],
  ['none', 'No Reference'],
];

function BibleOptions({
  settings: b,
  update,
  template,
  onImport,
}: {
  settings: BibleSettings;
  update: (patch: Partial<BibleSettings>) => void;
  template: Theme;
  onImport: () => void;
}) {
  const [tab, setTab] = useState<'slides' | 'bibles'>('slides');
  const themes = useStore((s) => s.themes);
  const bibles = useStore((s) => s.bibles);
  const library = versesLibrary(
    useStore((s) => s.libraries),
    b.library,
  );
  const s = useStore.getState();
  const check = (key: 'showVerseNumbers' | 'breakOnNewVerse' | 'displayTranslation', label: string) => (
    <label className="check-row">
      <input type="checkbox" checked={b[key]} onChange={(e) => update({ [key]: e.target.checked })} /> {label}
    </label>
  );

  return (
    <div className="bible-options">
      <nav className="bible-options-nav">
        <button className={tab === 'slides' ? 'on' : ''} onClick={() => setTab('slides')}>
          Slide Options
        </button>
        <button className={tab === 'bibles' ? 'on' : ''} onClick={() => setTab('bibles')}>
          Bibles
        </button>
      </nav>
      {tab === 'slides' ? (
        <div className="bible-options-body">
          <div className="bible-options-cols">
            <div>
              {check('showVerseNumbers', 'Show Verse Numbers')}
              {check('breakOnNewVerse', 'Break on New Verse')}
              {check('displayTranslation', 'Display Translation')}
            </div>
            <div role="radiogroup" aria-label="References">
              {REFERENCE_STYLES.map(([value, label]) => (
                <label key={value} className="check-row">
                  <input
                    type="radio"
                    name="bible-references"
                    checked={b.references === value}
                    onChange={() => update({ references: value })}
                  />{' '}
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="bible-options-row">
            <span>Theme</span>
            <MenuSelect
              label="Template"
              className="bible-template"
              value={template.id}
              entries={themes.map((t): MenuEntry => ({
                type: 'item',
                value: t.id,
                label: t.name,
                thumbnail: <SlidePreview text={t.textName ?? 'Text'} caption={t.captionBox?.name ?? 'Reference'} theme={t} />,
              }))}
              onChange={(themeId) => update({ themeId })}
            />
            <button className="btn small" onClick={() => s.setUI({ editingThemeId: template.id })}>
              Edit…
            </button>
          </div>
          <div className="bible-options-row">
            <span>Save Library</span>
            <select value={library} onChange={(e) => update({ library: e.target.value as Category })}>
              <LibraryOptions />
            </select>
          </div>
          <p className="muted small-print">
            Verses go into the template’s {template.textName ?? 'Text'} box and references into its {template.captionBox?.name ?? 'caption'}
            ; change which with the Verse and Reference menus. Save As and Save to Playlist put the passage in the Save Library (also in the
            Save As menu).
          </p>
        </div>
      ) : (
        <div className="bible-options-body">
          {bibles.map((m) => (
            <div key={m.id} className="bible-row-item">
              <span className="list-label">
                <b>{m.abbreviation}</b> {m.name}
              </span>
              <button className="btn small danger" onClick={() => deleteBible(m.id)}>
                Remove
              </button>
            </div>
          ))}
          {BUILT_IN.map((m) => (
            <div key={m.id} className="bible-row-item">
              <span className="list-label">
                <b>{m.abbreviation}</b> {m.name}
              </span>
              <span className="muted small-print">Comes with Lumen</span>
            </div>
          ))}
          {!bibles.length && <p className="muted small-print">No others imported yet. ProPresenter .rvbible files work offline too.</p>}
          <div className="button-row">
            <button className="btn" onClick={onImport}>
              Import Bible (.rvbible)…
            </button>
          </div>
          <p className="muted small-print">
            Online, public domain: {ONLINE_BIBLES.map((o) => o.abbreviation).join(', ')} (needs the internet).
          </p>
        </div>
      )}
    </div>
  );
}

function SaveDialog({
  title: initialTitle,
  library,
  onSave,
  onClose,
}: {
  title: string;
  library: Category;
  onSave: (title: string, category: Category) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [category, setCategory] = useState(library);
  return (
    <Dialog title="Save As" onClose={onClose}>
      <form
        className="save-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) onSave(title.trim(), category);
        }}
      >
        <label className="field">
          Name
          <input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
        <label className="field">
          Library
          <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            <LibraryOptions />
          </select>
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim()}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

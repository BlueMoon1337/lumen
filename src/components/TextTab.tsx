/**
 * Edit ▸ Text, laid out like ProPresenter's Text tab: Copy and Paste Style; the font, typeface and
 * size; bold, italic, underline and strikethrough, with line and character spacing under the gear;
 * capitalization; the text color; scaling and line transform; alignment; then Stroke, Shadow,
 * Lines Only, Scrolling, List and Linked Text, each turned on with its checkbox.
 */
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { besideWords } from '../history';
import { useStore } from '../store';
import { applyStyles, resolveTheme } from '../theme';
import { capitalizationOf, LINKED_SOURCES, LIST_STYLES, SHADOW_DEFAULTS } from '../textEffects';
import type { Capitalization, LineTransform, Presentation, ScrollDirection, Slide, TextScaling, TextStyle, Theme } from '../types';
import { typedNumber } from '../util';
import { CANVAS_H, CANVAS_W } from './Canvas';
import { ColorPickerPanel } from './ColorPicker';
import { openPopupBelow } from './ContextMenu';
import { CenterButtons, centerInset, Field } from './EditView';
import { FontSelect } from './FontSelect';
import { MenuSelect, type MenuEntry } from './MenuSelect';
import { Icon, NumberField, shortcut } from './ui';

const items = <T extends string>(list: { value: T; label: string }[]): MenuEntry[] =>
  list.map(({ value, label }) => ({ type: 'item', value, label }));

const TYPEFACES: [number, string][] = [
  [100, 'Thin'],
  [200, 'Extra Light'],
  [300, 'Light'],
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'Semibold'],
  [700, 'Bold'],
  [800, 'Heavy'],
  [900, 'Black'],
];

const typefaceName = (weight: number, italic: boolean) => {
  const name = TYPEFACES.find(([w]) => w === weight)?.[1] ?? String(weight);
  return italic ? (weight === 400 ? 'Italic' : `${name} Italic`) : name;
};

const CAPITALIZATIONS: { value: Capitalization; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'upper', label: 'All Caps' },
  { value: 'smallCaps', label: 'Small Caps' },
  { value: 'title', label: 'Title Case' },
  { value: 'lower', label: 'Lowercase' },
];

const SCALINGS: { value: TextScaling; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'down', label: 'Scale Text Down to Fit' },
  { value: 'up', label: 'Scale Text Up to Fit' },
  { value: 'fit', label: 'Scale Text Up or Down to Fit' },
];

const LINE_TRANSFORMS: { value: LineTransform; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'remove', label: 'Remove Line Returns' },
  { value: 'replace', label: 'Replace Line Returns' },
];

const DIRECTIONS: { value: ScrollDirection; label: string }[] = [
  { value: 'left', label: 'Right to Left' },
  { value: 'right', label: 'Left to Right' },
  { value: 'up', label: 'Bottom to Top' },
  { value: 'down', label: 'Top to Bottom' },
];

/** How long an arrow is held before it repeats, and how quickly it then repeats: faster the longer it's held, to this. */
const REPEAT_AFTER = 400;
const REPEAT_FIRST = 100;
const REPEAT_FASTEST = 40;

/**
 * An arrow held down steps once, then again and again until it's let go or the pointer slides off it.
 * `step` says whether it stepped: at the end of the range, the repeating stops.
 */
function useHeldRepeat() {
  const timer = useRef(0);
  const stopRef = useRef(() => {});
  useEffect(() => () => stopRef.current(), []);
  const start = (step: () => boolean) => {
    stopRef.current();
    if (!step()) return;
    let n = 0;
    const next = () => {
      if (!step()) return stop();
      n++;
      timer.current = window.setTimeout(next, Math.max(REPEAT_FASTEST, REPEAT_FIRST - n * 6));
    };
    const stop = () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('blur', stop);
      window.removeEventListener('pointerup', stop);
    };
    stopRef.current = stop;
    // Let go anywhere, it stops; so does Lumen left mid-hold (⌘-Tab), as the letting go may never reach it.
    window.addEventListener('blur', stop);
    window.addEventListener('pointerup', stop);
    timer.current = window.setTimeout(next, REPEAT_AFTER);
  };
  return { start, stop: () => stopRef.current() };
}

/** A number to type, with arrows beside it that step it up and down: held down, they keep going. */
export function Stepper({
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 0,
  suffix = '',
  label,
  downFrom,
}: {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  suffix?: string;
  label: string;
  /** What a step down goes from when that's less than the value: the size words are shown at, say, when their box has room for no more. */
  downFrom?: () => number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (v: number) => Math.max(min, Math.min(max, Number(v.toFixed(decimals))));
  const shown = `${Number(value.toFixed(decimals))}${suffix}`;
  // Only what was typed, and only a change: clicking in and out leaves the slide's own style alone.
  const commit = (text: string) => {
    const v = typedNumber(text);
    if (draft !== null && Number.isFinite(v) && clamp(v) !== value) onChange(clamp(v));
    setDraft(null);
  };
  // Held down, the arrows step from what they last set, and with the latest onChange (which knows the rest of the style).
  const latest = useRef({ value, onChange });
  useEffect(() => {
    latest.current = { value, onChange };
  });
  const by = (sign: 1 | -1) => {
    const { value: now } = latest.current;
    const next = clamp((sign < 0 && downFrom ? Math.min(now, downFrom()) : now) + sign * step);
    if (next === now) return false;
    latest.current.value = next;
    latest.current.onChange(next);
    return true;
  };
  // A number typed and not yet entered counts: a step goes from it (and from what it shows, so it's shown first).
  const enter = () => {
    const typed = draft === null ? NaN : typedNumber(draft);
    setDraft(null);
    if (!Number.isFinite(typed) || clamp(typed) === latest.current.value) return;
    latest.current.value = clamp(typed);
    flushSync(() => latest.current.onChange(clamp(typed)));
  };
  const repeat = useHeldRepeat();
  const arrow = (sign: 1 | -1) => ({
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      // The focus stays where it was (the slide's text, say).
      e.preventDefault();
      enter();
      repeat.start(() => by(sign));
    },
    // Letting go stops it, and so does sliding off the arrow.
    onPointerLeave: repeat.stop,
    onPointerCancel: repeat.stop,
    // From the keyboard or VoiceOver (no pointer): one step.
    onClick: (e: ReactMouseEvent) => e.detail === 0 && by(sign),
  });
  return (
    <span className="stepper">
      <input
        value={draft ?? shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            enter();
            by(e.key === 'ArrowUp' ? 1 : -1);
          }
        }}
        aria-label={label}
        title={label}
      />
      <span className="stepper-arrows">
        <button type="button" tabIndex={-1} {...arrow(1)} aria-label={`More ${label.toLowerCase()}`}>
          <Icon name="chevronUp" size={14} />
        </button>
        <button type="button" tabIndex={-1} {...arrow(-1)} aria-label={`Less ${label.toLowerCase()}`}>
          <Icon name="chevronDown" size={14} />
        </button>
      </span>
    </span>
  );
}

/** A color well and the color wheel beside it: either opens the color picker. */
function ColorWell({ value, onChange, label }: { value: string; onChange: (color: string) => void; label: string }) {
  const open = (el: Element) => openPopupBelow(el, <ColorPickerPanel value={value} onChange={onChange} />);
  return (
    <span className="tt-color">
      <button
        type="button"
        className="color-well tt-swatch"
        style={{ background: value }}
        onClick={(e) => open(e.currentTarget)}
        title={label}
        aria-label={label}
      />
      <button type="button" className="tt-wheel" onClick={(e) => open(e.currentTarget)} title={label} aria-label={`${label}…`} />
    </span>
  );
}

/** The shadow's direction: drag the dot around the dial (0° points right, 90° up). */
function AngleDial({ value, onChange }: { value: number; onChange: (degrees: number) => void }) {
  const down = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => {
      const dx = ev.clientX - (r.left + r.width / 2);
      const dy = ev.clientY - (r.top + r.height / 2);
      // Rounded before wrapping, so just under 360° is 0°, not 360° (past the Angle field's 359).
      onChange(Math.round((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360);
    };
    at(e);
    el.setPointerCapture(e.pointerId);
    el.onpointermove = at;
    // However it's let go of: a pointer taken away (pointercancel) loses its capture too.
    el.onlostpointercapture = () => (el.onpointermove = null);
  };
  const a = (value * Math.PI) / 180;
  return (
    <span className="angle-dial" onPointerDown={down} title="Drag to set the angle">
      <span className="angle-dot" style={{ left: `${50 + 32 * Math.cos(a)}%`, top: `${50 - 32 * Math.sin(a)}%` }} />
    </span>
  );
}

/** Stroke, Shadow, Lines Only…: a checkbox that turns it on, and its settings while it's on. */
function CheckSection({
  label,
  checked,
  onChange,
  aside,
  children,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Settings on the checkbox's own row. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="insp-section tt-check-section">
      <div className="tt-check-row">
        <label className="tt-check">
          <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
        {checked && aside}
      </div>
      {checked && children}
    </section>
  );
}

/** Under the gear: line spacing and character spacing. */
function SpacingMenu({ theme, set }: { theme: Theme; set: (patch: TextStyle) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="tt-gear" ref={ref}>
      <button
        type="button"
        className={`tt-gear-button ${open ? 'on' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Line and character spacing"
      >
        <Icon name="gear" size={15} />
        <Icon name="chevronDown" size={10} />
      </button>
      {open && (
        <div className="tt-popover">
          <Field label="Line Spacing">
            <Stepper
              label="Line spacing"
              value={theme.lineHeight}
              min={0.5}
              max={3}
              step={0.05}
              decimals={2}
              onChange={(lineHeight) => set({ lineHeight })}
            />
          </Field>
          <Field label="Character Spacing">
            <Stepper
              label="Character spacing"
              value={theme.letterSpacing ?? 0}
              min={-20}
              max={100}
              suffix=" px"
              onChange={(letterSpacing) => set({ letterSpacing })}
            />
          </Field>
        </div>
      )}
    </div>
  );
}

const round = (v: number) => Math.round(v * 100) / 100;
const MIN_SIZE = 3;

export function TextTab({
  presentation: p,
  slide,
  shownAt,
}: {
  presentation: Presentation;
  slide: Slide;
  /** The size the slide's words are shown at: smaller than the size set when their box has room for no more. */
  shownAt?: RefObject<number>;
}) {
  const themes = useStore((s) => s.themes);
  const settings = useStore((s) => s.settings);
  const base = resolveTheme({ themes, settings }, p);
  const clipboard = useStore((s) => s.styleClipboard);
  const s = useStore.getState();
  const eff = applyStyles(base, p.style, slide.style);
  const set = (patch: TextStyle) => besideWords(() => s.updateSlide(p.id, slide.id, { style: { ...slide.style, ...patch } }));
  const cap = capitalizationOf(eff);
  const bold = eff.fontWeight >= 600;

  const { inset } = eff;
  const px = {
    x: Math.round((inset.left / 100) * CANVAS_W),
    y: Math.round((inset.top / 100) * CANVAS_H),
    w: Math.round(((100 - inset.left - inset.right) / 100) * CANVAS_W),
    h: Math.round(((100 - inset.top - inset.bottom) / 100) * CANVAS_H),
  };
  const setBox = (next: typeof px) => {
    const w = Math.max(MIN_SIZE, (next.w / CANVAS_W) * 100);
    const h = Math.max(MIN_SIZE, (next.h / CANVAS_H) * 100);
    const left = (next.x / CANVAS_W) * 100;
    const top = (next.y / CANVAS_H) * 100;
    set({ inset: { left: round(left), top: round(top), right: round(100 - left - w), bottom: round(100 - top - h) } });
  };
  // What's typed goes on the box once it's a number (a field emptied to type a new one leaves the box be).
  const num = (key: keyof typeof px, label: string) => {
    const side = key === 'x' || key === 'w' ? CANVAS_W : CANVAS_H;
    const least = key === 'w' || key === 'h' ? Math.ceil((MIN_SIZE / 100) * side) : -side;
    return (
      <label className="num-field">
        <NumberField value={px[key]} min={least} max={side * 2} onChange={(v) => setBox({ ...px, [key]: v })} />
        <span>{label}</span>
      </label>
    );
  };

  // The typefaces to pick from, with the one the text has even if it's an unusual weight.
  const faces: MenuEntry[] = [false, true].flatMap((italic) =>
    TYPEFACES.map(([w]) => ({ type: 'item' as const, value: `${w}${italic ? 'i' : ''}`, label: typefaceName(w, italic) })),
  );
  const face = `${eff.fontWeight}${eff.italic ? 'i' : ''}`;
  if (!faces.some((f) => f.type === 'item' && f.value === face))
    faces.unshift({ type: 'item', value: face, label: typefaceName(eff.fontWeight, eff.italic) });

  const shadow = {
    color: eff.shadowColor ?? SHADOW_DEFAULTS.color,
    opacity: eff.shadowOpacity ?? SHADOW_DEFAULTS.opacity,
    angle: eff.shadowAngle ?? SHADOW_DEFAULTS.angle,
    offset: eff.shadowOffset ?? SHADOW_DEFAULTS.offset,
    blur: eff.shadowBlur ?? SHADOW_DEFAULTS.blur,
  };

  return (
    <div className="text-tab">
      <section className="insp-section">
        <div className="tt-pair">
          <button
            className="btn"
            onClick={() => s.copyTextStyle(p.id, slide.id)}
            title={`Copy this slide's text style (${shortcut('C', true)})`}
          >
            Copy Style
          </button>
          <button
            className="btn"
            disabled={!clipboard}
            onClick={() => s.pasteTextStyle(p.id, { slideId: slide.id })}
            title={`Paste the copied text style onto this slide (${shortcut('V', true)}). Right-click a slide or group to paste it there or on every slide.`}
          >
            Paste Style
          </button>
        </div>
      </section>

      <section className="insp-section">
        <FontSelect className="insp-wide tt-font" value={eff.fontFamily} onChange={(fontFamily) => set({ fontFamily })} />
        <div className="tt-row">
          <MenuSelect
            className="tt-grow"
            label="Typeface"
            value={face}
            entries={faces}
            onChange={(v) => set({ fontWeight: parseInt(v, 10), italic: v.endsWith('i') })}
          />
          <Stepper
            label="Font size"
            value={eff.fontSize}
            min={8}
            max={1000}
            // From the size seen: from the one set, the words of a full box didn't change until it came down to that.
            downFrom={() => shownAt?.current ?? Infinity}
            onChange={(fontSize) => set({ fontSize })}
          />
        </div>
        <div className="tt-row">
          <div className="seg tt-format">
            <button
              className={bold ? 'on' : ''}
              // Not bold: the theme's own weight (a Light theme goes back to Light), or Regular.
              onClick={() => set({ fontWeight: bold ? (base.fontWeight < 600 ? base.fontWeight : 400) : 700 })}
              title="Bold"
              aria-pressed={bold}
            >
              <b>B</b>
            </button>
            <button
              className={eff.italic ? 'on' : ''}
              onClick={() => set({ italic: !eff.italic })}
              title="Italic"
              aria-pressed={eff.italic}
            >
              <i>I</i>
            </button>
            <button
              className={eff.underline ? 'on' : ''}
              onClick={() => set({ underline: !eff.underline })}
              title="Underline"
              aria-pressed={!!eff.underline}
            >
              <u>U</u>
            </button>
            <button
              className={eff.strike ? 'on' : ''}
              onClick={() => set({ strike: !eff.strike })}
              title="Strikethrough"
              aria-pressed={!!eff.strike}
            >
              <s>S</s>
            </button>
          </div>
          <SpacingMenu theme={eff} set={set} />
        </div>
        <Field label="Capitalization">
          <MenuSelect
            label="Capitalization"
            value={cap}
            entries={items(CAPITALIZATIONS)}
            onChange={(v) => set({ capitalization: v as Capitalization, uppercase: v === 'upper' })}
          />
        </Field>
      </section>

      <section className="insp-section">
        <div className="tt-row tt-between">
          <span>Text Color</span>
          <ColorWell label="Text color" value={eff.color} onChange={(color) => set({ color })} />
        </div>
      </section>

      <section className="insp-section">
        <Field label="Scaling">
          <MenuSelect
            label="Scaling"
            value={eff.scaling ?? 'down'}
            entries={items(SCALINGS)}
            onChange={(v) => set({ scaling: v as TextScaling })}
          />
        </Field>
        <Field label="Line Transform">
          <MenuSelect
            label="Line transform"
            value={eff.lineTransform ?? 'none'}
            entries={items(LINE_TRANSFORMS)}
            onChange={(v) => set({ lineTransform: v as LineTransform })}
          />
        </Field>
        {eff.lineTransform === 'replace' && (
          <Field label="Delimiter">
            <input
              value={eff.lineDelimiter ?? ' • '}
              onChange={(e) => set({ lineDelimiter: e.target.value })}
              aria-label="What replaces each line return"
              title="What replaces each line return"
            />
          </Field>
        )}
      </section>

      <section className="insp-section">
        <div className="seg tt-seg">
          {(['left', 'center', 'right'] as const).map((a) => (
            <button key={a} className={eff.textAlign === a ? 'on' : ''} onClick={() => set({ textAlign: a })} title={`Align ${a}`}>
              <Icon name={a === 'left' ? 'alignLeft' : a === 'center' ? 'alignCenter' : 'alignRight'} size={16} />
            </button>
          ))}
          <span className="tt-seg-gap" />
          <button className={eff.textAlign === 'justify' ? 'on' : ''} onClick={() => set({ textAlign: 'justify' })} title="Justify">
            <Icon name="alignJustify" size={16} />
          </button>
        </div>
        <div className="seg tt-seg">
          {(['top', 'middle', 'bottom'] as const).map((a) => (
            <button key={a} className={eff.verticalAlign === a ? 'on' : ''} onClick={() => set({ verticalAlign: a })} title={`Align ${a}`}>
              <Icon name={a === 'top' ? 'valignTop' : a === 'middle' ? 'valignMiddle' : 'valignBottom'} size={16} />
            </button>
          ))}
        </div>
      </section>

      <CheckSection
        label="Stroke"
        checked={eff.outline > 0}
        onChange={(on) => set({ outline: on ? 4 : 0 })}
        aside={
          <span className="tt-aside">
            <Stepper label="Stroke width" value={eff.outline} min={1} max={40} suffix=" px" onChange={(outline) => set({ outline })} />
            <ColorWell label="Stroke color" value={eff.outlineColor} onChange={(outlineColor) => set({ outlineColor })} />
          </span>
        }
      />

      <CheckSection
        label="Shadow"
        checked={eff.shadow}
        onChange={(on) => set({ shadow: on })}
        aside={
          <span className="tt-aside">
            <span className="tt-captioned">
              <Stepper
                label="Shadow opacity"
                value={Math.round(shadow.opacity * 100)}
                min={0}
                max={100}
                suffix="%"
                onChange={(v) => set({ shadowOpacity: v / 100 })}
              />
              <span>Opacity</span>
            </span>
            <ColorWell label="Shadow color" value={shadow.color} onChange={(shadowColor) => set({ shadowColor })} />
          </span>
        }
      >
        <div className="tt-shadow">
          <AngleDial value={shadow.angle} onChange={(shadowAngle) => set({ shadowAngle })} />
          <span className="tt-captioned">
            <Stepper
              label="Shadow angle"
              value={shadow.angle}
              min={0}
              max={359}
              suffix="°"
              onChange={(shadowAngle) => set({ shadowAngle })}
            />
            <span>Angle</span>
          </span>
          <span className="tt-captioned">
            <Stepper label="Shadow offset" value={shadow.offset} min={0} max={200} onChange={(shadowOffset) => set({ shadowOffset })} />
            <span>Offset</span>
          </span>
          <span className="tt-captioned">
            <Stepper label="Shadow blur" value={shadow.blur} min={0} max={200} onChange={(shadowBlur) => set({ shadowBlur })} />
            <span>Blur</span>
          </span>
        </div>
      </CheckSection>

      <CheckSection
        label="Lines Only"
        checked={!!eff.linesOnly}
        onChange={(linesOnly) => set({ linesOnly })}
        aside={
          <span className="tt-aside">
            <span className="tt-captioned">
              <Stepper
                label="Line fill opacity"
                value={Math.round((eff.linesOpacity ?? 0.6) * 100)}
                min={0}
                max={100}
                suffix="%"
                onChange={(v) => set({ linesOpacity: v / 100 })}
              />
              <span>Opacity</span>
            </span>
            <ColorWell label="Line fill color" value={eff.linesColor ?? '#000000'} onChange={(linesColor) => set({ linesColor })} />
          </span>
        }
      >
        <p className="small-print muted">A fill behind each line of text, rather than the whole box.</p>
      </CheckSection>

      <CheckSection label="Scrolling" checked={!!eff.scrolling} onChange={(scrolling) => set({ scrolling })}>
        <Field label="Direction">
          <MenuSelect
            label="Scroll direction"
            value={eff.scrollDirection ?? 'left'}
            entries={items(DIRECTIONS)}
            onChange={(v) => set({ scrollDirection: v as ScrollDirection })}
          />
        </Field>
        <Field label="Speed">
          <Stepper label="Scroll speed" value={eff.scrollSpeed ?? 5} min={1} max={10} onChange={(scrollSpeed) => set({ scrollSpeed })} />
        </Field>
        <Field label="Repeat">
          <input
            type="checkbox"
            checked={eff.scrollRepeat !== false}
            onChange={(e) => set({ scrollRepeat: e.target.checked })}
            aria-label="Scroll again and again"
          />
        </Field>
        <p className="small-print muted">The words scroll by on the screens; here they hold still to edit.</p>
      </CheckSection>

      <CheckSection label="List" checked={!!eff.list} onChange={(list) => set({ list })}>
        <Field label="Style">
          <MenuSelect
            label="List style"
            value={eff.listStyle ?? 'bullet'}
            entries={LIST_STYLES.map(({ id, label }) => ({ type: 'item', value: id, label }))}
            onChange={(v) => set({ listStyle: v as TextStyle['listStyle'] })}
          />
        </Field>
      </CheckSection>

      <CheckSection label="Linked Text" checked={!!eff.linked} onChange={(linked) => set({ linked })}>
        <Field label="Shows">
          <MenuSelect
            label="Linked text"
            value={eff.linkedTo ?? 'clock'}
            entries={LINKED_SOURCES.map(({ id, label }) => ({ type: 'item', value: id, label }))}
            onChange={(v) => set({ linkedTo: v as TextStyle['linkedTo'] })}
          />
        </Field>
        <p className="small-print muted">The screens show this in the text box instead of the slide&rsquo;s words.</p>
      </CheckSection>

      <section className="insp-section">
        <div className="insp-heading">Position</div>
        <div className="num-grid">
          {num('x', 'X')}
          {num('y', 'Y')}
          {num('w', 'Width')}
          {num('h', 'Height')}
        </div>
        <CenterButtons onCenter={(axis) => set({ inset: centerInset(inset, axis) })} />
      </section>
      <div className="button-row">
        <button
          className="btn"
          onClick={() => s.applyStyleToAll(p.id, slide.id)}
          title="Give every slide in the presentation this slide's Text Style"
        >
          Apply to All Slides
        </button>
        <button className="btn" onClick={() => s.resetSlideStyle(p.id, slide.id, base)} title="Put this slide back to the theme's look">
          Reset to Theme
        </button>
      </div>
    </div>
  );
}

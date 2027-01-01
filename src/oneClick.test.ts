import { beforeEach, describe, expect, it } from 'vitest';
import type { MouseEvent } from 'react';
import { isSecondClick, oneClick } from './components/ui';

describe('double-clicks on what one click shows and the next takes off', () => {
  let time = 0;
  let shown = false;
  const press = oneClick(() => (shown = !shown));
  // The computer counts clicks made quickly on the same spot: the second of them has `detail` 2.
  const click = (detail: number) => ({ detail, timeStamp: time }) as MouseEvent;
  const after = (ms: number) => void (time += ms);
  beforeEach(() => {
    after(5000);
    shown = false;
  });

  it('count as one click', () => {
    press(click(1));
    after(180);
    press(click(2));
    expect(shown).toBe(true);
    // A third, too
    after(180);
    press(click(3));
    expect(shown).toBe(true);
  });

  it('are two clicks when they’re apart', () => {
    press(click(1));
    after(700);
    press(click(1));
    expect(shown).toBe(false);
  });

  it('are two clicks on a computer set to wait long for the second', () => {
    press(click(1));
    after(1500);
    press(click(2));
    expect(shown).toBe(false);
  });

  it('count when the first click was for something else', () => {
    // A menu closed by a click, say, with a picture under it
    press(click(2));
    expect(shown).toBe(true);
  });

  it('are known to what has moved under the pointer meanwhile', () => {
    expect(isSecondClick(click(2))).toBe(false);
    press(click(1));
    after(200);
    expect(isSecondClick(click(2))).toBe(true);
    expect(isSecondClick(click(1))).toBe(false);
  });

  it('work from the keyboard, each press on its own', () => {
    press(click(0));
    after(100);
    press(click(0));
    expect(shown).toBe(false);
  });
});

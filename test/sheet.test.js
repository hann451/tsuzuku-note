import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeKeyboardLift,
  computeSheetMaxHeight,
  isBackdropClick,
  isEditableInPanel,
} from '../src/ui/components/sheet.js';

function makeEl({ tagName = 'div', contenteditable = false } = {}) {
  return {
    tagName: tagName.toUpperCase(),
    isContentEditable: contenteditable,
    hasAttribute(name) {
      return name === 'contenteditable' && contenteditable;
    },
    matches(sel) {
      const t = tagName.toLowerCase();
      if (sel.includes(t) && (t === 'input' || t === 'textarea' || t === 'select')) return true;
      if (sel.includes('[contenteditable]') && contenteditable) return true;
      return false;
    },
  };
}

function makePanel(members) {
  return {
    contains(el) {
      return members.includes(el);
    },
  };
}

test('Brief 9: computeKeyboardLift returns 0 when focus is NOT on an editable control inside panel', () => {
  const closeBtn = makeEl({ tagName: 'button' });
  const outsideInput = makeEl({ tagName: 'input' });
  const panel = makePanel([closeBtn]);

  assert.equal(isEditableInPanel(closeBtn, panel), false);
  assert.equal(isEditableInPanel(outsideInput, panel), false);

  const vv = { height: 500, offsetTop: 0, scale: 1 };
  assert.equal(
    computeKeyboardLift({ innerHeight: 844, vv, activeElement: closeBtn, panel }),
    0
  );
  assert.equal(
    computeKeyboardLift({ innerHeight: 844, vv, activeElement: outsideInput, panel }),
    0
  );
  assert.equal(
    computeKeyboardLift({ innerHeight: 844, vv, activeElement: null, panel }),
    0
  );
});

test('Brief 9: computeKeyboardLift ignores pinch zoom (scale >= 1.01) and small toolbar deltas (<= 120px)', () => {
  const input = makeEl({ tagName: 'input' });
  const panel = makePanel([input]);

  // Pinch zoom -> 0
  assert.equal(
    computeKeyboardLift({
      innerHeight: 844,
      vv: { height: 420, offsetTop: 0, scale: 1.05 },
      activeElement: input,
      panel,
    }),
    0
  );
  assert.equal(
    computeKeyboardLift({
      innerHeight: 844,
      vv: { height: 420, offsetTop: 0, scale: 1.01 },
      activeElement: input,
      panel,
    }),
    0
  );

  // Safari toolbar delta <= 120px -> 0
  assert.equal(
    computeKeyboardLift({
      innerHeight: 844,
      vv: { height: 724, offsetTop: 0, scale: 1 },
      activeElement: input,
      panel,
    }),
    0
  );
  assert.equal(
    computeKeyboardLift({
      innerHeight: 844,
      vv: { height: 760, offsetTop: 20, scale: 1 },
      activeElement: input,
      panel,
    }),
    0
  );
});

test('Brief 9: computeKeyboardLift lifts when editable in panel is focused, scale < 1.01, and diff > 120px', () => {
  const input = makeEl({ tagName: 'input' });
  const textarea = makeEl({ tagName: 'textarea' });
  const select = makeEl({ tagName: 'select' });
  const editable = makeEl({ tagName: 'div', contenteditable: true });
  const panel = makePanel([input, textarea, select, editable]);

  for (const el of [input, textarea, select, editable]) {
    assert.equal(
      computeKeyboardLift({
        innerHeight: 844,
        vv: { height: 520, offsetTop: 10, scale: 1 },
        activeElement: el,
        panel,
      }),
      314
    );
  }
});

test('Brief 10 (C): isBackdropClick detects clicks outside dialog rect and ignores clicks inside or on child targets', () => {
  const dialog = {
    getBoundingClientRect() {
      return { left: 0, right: 390, top: 444, bottom: 844, width: 390, height: 400 };
    },
  };
  const button = {};

  // Backdrop click above dialog -> true
  assert.equal(isBackdropClick({ target: dialog, clientX: 195, clientY: 200 }, dialog), true);
  // Backdrop click left/right (e.g. desktop wider than 560px) -> true
  assert.equal(isBackdropClick({ target: dialog, clientX: -10, clientY: 600 }, dialog), true);
  assert.equal(isBackdropClick({ target: dialog, clientX: 400, clientY: 600 }, dialog), true);
  // Backdrop click below dialog (when lifted above keyboard) -> true
  assert.equal(isBackdropClick({ target: dialog, clientX: 195, clientY: 850 }, dialog), true);

  // Click inside dialog bounding rect -> false
  assert.equal(isBackdropClick({ target: dialog, clientX: 195, clientY: 600 }, dialog), false);
  // Click on child button (including keyboard Enter synthetic 0,0) -> false
  assert.equal(isBackdropClick({ target: button, clientX: 0, clientY: 0 }, dialog), false);
  assert.equal(isBackdropClick({ target: button, clientX: 100, clientY: 500 }, dialog), false);
});

test('P1-7 (Audit): computeSheetMaxHeight shrinks sheet to visible visualViewport height when keyboard is open', () => {
  assert.equal(computeSheetMaxHeight({ vv: { height: 500 }, keyboardHeight: 0 }), null);
  assert.equal(computeSheetMaxHeight({ vv: { height: 500 }, keyboardHeight: 344 }), 484);
  assert.equal(computeSheetMaxHeight({ vv: { height: 180 }, keyboardHeight: 600 }), 200);
});

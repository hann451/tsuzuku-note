import test from 'node:test';
import assert from 'node:assert/strict';
import { computeKeyboardLift, isEditableInPanel } from '../src/ui/components/sheet.js';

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

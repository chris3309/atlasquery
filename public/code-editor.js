// Turns the query textarea into a small code editor. The textarea stays the real control (same id,
// same value, native undo and selection) with transparent text; a highlighted <pre> behind it shows
// the colors. Decorations (current line, matching brackets, the error line) are drawn in a layer
// under the text, using "ghost" copies of a line's text in the same font so they line up with the
// glyphs exactly. The highlight is rebuilt at most once per animation frame, from text nodes only.
import { bracketPairs, commentMarker, lineOf, lineStarts, matchBracket, newlineEdit, shrinkEdit, tabEdit, toggleLineComments, tokenize, applyEdit } from './code-syntax.js';

const effectsKey = 'atlas-query-editor-effects';
const plainTypes = new Set(['space', 'ident', 'text']);
const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function readEffects() {
  try {
    // The glow is opt-in: off unless this browser turned it on with the Glow button.
    return localStorage.getItem(effectsKey) === 'on';
  } catch {
    return false;
  }
}

export function createCodeEditor({ textarea, highlight, gutter }) {
  const content = textarea.parentElement;
  const frame = content.parentElement;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  let language = 'overpass';
  let rendered = null;
  let renderedLanguage = null;
  let tokens = [];
  let pairs = new Map();
  let starts = [0];
  let errorLine = null;
  let errorSource = '';
  let leaveOnTab = false;
  let request = 0;
  let gutterKey = '';
  let marksKey = '';
  let metrics = { top: 11, left: 10, line: 22 };

  const layer = element('div', 'code-layer');
  const band = element('div', 'code-line');
  const marks = element('div', 'code-marks');
  layer.setAttribute('aria-hidden', 'true');
  layer.append(band, marks);
  content.prepend(layer);

  const status = element('div', 'code-status');
  const where = element('span', 'code-where');
  where.setAttribute('aria-hidden', 'true');
  const jump = element('button', 'code-error-jump');
  jump.type = 'button';
  jump.hidden = true;
  const hint = element('span', 'code-hint', `Tab indents · ${mac ? '⌘' : 'Ctrl'} / comments · Esc, Tab leaves`);
  hint.id = `${textarea.id}-keys`;
  const effects = element('button', 'code-effects', 'Glow');
  effects.type = 'button';
  effects.title = 'Current line, bracket and macro glow in the query editor';
  status.append(where, jump, hint, effects);
  frame.append(status);
  textarea.setAttribute('aria-describedby', [textarea.getAttribute('aria-describedby'), hint.id].filter(Boolean).join(' '));

  function setEffects(on, save = false) {
    frame.classList.toggle('code-calm', !on);
    effects.setAttribute('aria-pressed', String(on));
    if (save) {
      try { localStorage.setItem(effectsKey, on ? 'on' : 'off'); } catch {}
    }
  }

  function measure() {
    const style = getComputedStyle(textarea);
    const line = parseFloat(style.lineHeight);
    metrics = { top: parseFloat(style.paddingTop) || 0, left: parseFloat(style.paddingLeft) || 0, line: Number.isFinite(line) ? line : 22 };
  }

  function caret() {
    return textarea.selectionDirection === 'backward' ? textarea.selectionStart : textarea.selectionEnd;
  }

  function renderText(source) {
    tokens = tokenize(source, language);
    pairs = bracketPairs(tokens);
    starts = lineStarts(source);
    const fragment = document.createDocumentFragment();
    let plain = '';
    for (const token of tokens) {
      if (plainTypes.has(token.type)) {
        plain += token.text;
        continue;
      }
      if (plain) fragment.append(document.createTextNode(plain));
      plain = '';
      fragment.append(element('span', `code-${token.type}`, token.text));
    }
    // The extra newline keeps the last line reachable when the textarea shows a horizontal scrollbar.
    fragment.append(document.createTextNode(plain + '\n'));
    highlight.replaceChildren(fragment);
    rendered = source;
    renderedLanguage = language;
  }

  function renderGutter(active) {
    const key = `${starts.length}:${active}:${errorLine}`;
    if (key === gutterKey) return;
    gutterKey = key;
    const special = new Map([[active, 'code-gutter-active']]);
    if (errorLine) special.set(errorLine - 1, `${special.get(errorLine - 1) ?? ''} code-gutter-error`.trim());
    const fragment = document.createDocumentFragment();
    let plain = '';
    for (let line = 0; line < starts.length; line++) {
      const className = special.get(line);
      if (!className) {
        plain += `${line + 1}\n`;
        continue;
      }
      if (plain) fragment.append(document.createTextNode(plain));
      fragment.append(element('span', className, String(line + 1)));
      plain = '\n';
    }
    fragment.append(document.createTextNode(plain + '\n'));
    gutter.replaceChildren(fragment);
  }

  // A transparent copy of one line, with the marked ranges wrapped in spans that CSS paints.
  function ghost(line, ranges) {
    const node = element('div', 'code-ghost');
    node.style.top = `${metrics.top + line * metrics.line}px`;
    node.style.left = `${metrics.left}px`;
    const from = starts[line];
    let at = from;
    for (const { start, end, className } of ranges.sort((a, b) => a.start - b.start)) {
      if (start > at) node.append(document.createTextNode(rendered.slice(at, start)));
      node.append(element('span', className, rendered.slice(start, end)));
      at = end;
    }
    return node;
  }

  function renderMarks(active, offset) {
    const bracket = matchBracket(pairs, offset);
    const key = `${rendered.length}:${active}:${bracket?.open}:${bracket?.close}:${errorLine}`;
    if (key === marksKey) return;
    marksKey = key;
    const nodes = [];
    if (errorLine) {
      const line = errorLine - 1;
      const text = rendered.slice(starts[line], line + 1 < starts.length ? starts[line + 1] - 1 : rendered.length);
      const indent = text.match(/^\s*/)[0].length;
      const end = starts[line] + text.trimEnd().length;
      if (end > starts[line] + indent) nodes.push(ghost(line, [{ start: starts[line] + indent, end, className: 'code-error-squiggle' }]));
    }
    if (bracket) {
      const className = bracket.matched ? 'code-bracket-mark' : 'code-bracket-mark is-unmatched';
      const ends = bracket.matched ? [bracket.open, bracket.close] : [bracket.open];
      const byLine = new Map();
      for (const at of ends) {
        const line = lineOf(starts, at);
        byLine.set(line, [...(byLine.get(line) ?? []), { start: at, end: at + 1, className }]);
      }
      for (const [line, ranges] of byLine) nodes.push(ghost(line, ranges));
    }
    marks.replaceChildren(...nodes);
  }

  function sync() {
    const { scrollTop, scrollLeft } = textarea;
    highlight.scrollTop = scrollTop;
    highlight.scrollLeft = scrollLeft;
    gutter.scrollTop = scrollTop;
    marks.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
    const active = lineOf(starts, caret());
    band.style.transform = `translateY(${metrics.top + active * metrics.line - scrollTop}px)`;
  }

  function updateStatus(active, offset) {
    const selected = Math.abs(textarea.selectionEnd - textarea.selectionStart);
    const lines = starts.length;
    where.textContent = `Ln ${active + 1}, Col ${offset - starts[active] + 1}${selected ? ` (${selected} selected)` : ''} · ${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`;
    jump.hidden = !errorLine;
    hint.hidden = Boolean(errorLine);
    if (errorLine) jump.textContent = `Error on line ${errorLine}`;
  }

  function render() {
    request = 0;
    const source = textarea.value;
    if (errorLine && source !== errorSource) errorLine = null;
    if (source !== rendered || language !== renderedLanguage) {
      renderText(source);
      marksKey = '';
      if (errorLine > starts.length) errorLine = null;
    }
    const offset = Math.min(caret(), source.length);
    const active = lineOf(starts, offset);
    renderGutter(active);
    renderMarks(active, offset);
    updateStatus(active, offset);
    sync();
  }

  function schedule() {
    if (!request) request = requestAnimationFrame(render);
  }

  // Replaces text through the browser's own editing command where it can, so Ctrl Z undoes it.
  function edit(change) {
    const source = textarea.value;
    const trimmed = shrinkEdit(source, change);
    const expected = applyEdit(source, trimmed);
    if (expected !== source) {
      textarea.setSelectionRange(trimmed.start, trimmed.end);
      try {
        document.execCommand('insertText', false, trimmed.text);
      } catch {}
      if (textarea.value !== expected) {
        textarea.value = expected;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    textarea.setSelectionRange(change.selectionStart, change.selectionEnd);
    schedule();
  }

  function goToLine(line) {
    const at = starts[line - 1] ?? 0;
    const indent = rendered.slice(at).match(/^[ \t]*/)[0].length;
    textarea.focus();
    textarea.setSelectionRange(at + indent, at + indent);
    reveal(line);
    schedule();
  }

  function reveal(line) {
    const top = (line - 1) * metrics.line;
    const view = textarea.clientHeight - metrics.top * 2;
    if (top < textarea.scrollTop || top + metrics.line > textarea.scrollTop + view) {
      textarea.scrollTop = Math.max(0, top - view / 2);
    }
  }

  textarea.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      leaveOnTab = true;
      return;
    }
    const command = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Esc then Tab moves focus on, so the editor never traps keyboard users.
      if (leaveOnTab || textarea.readOnly) {
        leaveOnTab = false;
        return;
      }
      event.preventDefault();
      edit(tabEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, event.shiftKey));
      return;
    }
    if (!modifierKeys.has(event.key)) leaveOnTab = false;
    if (textarea.readOnly) return;
    if (command && !event.shiftKey && (event.key === '/' || event.code === 'Slash')) {
      event.preventDefault();
      edit(toggleLineComments(textarea.value, textarea.selectionStart, textarea.selectionEnd, commentMarker(language)));
    } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      edit(newlineEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd));
    }
  });
  textarea.addEventListener('scroll', sync);
  for (const type of ['input', 'select', 'keyup', 'mouseup', 'focus', 'blur', 'selectionchange']) textarea.addEventListener(type, schedule);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === textarea) schedule();
  });
  jump.addEventListener('click', () => {
    if (errorLine) goToLine(errorLine);
  });
  effects.addEventListener('click', () => setEffects(effects.getAttribute('aria-pressed') !== 'true', true));
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      measure();
      marksKey = '';
      schedule();
    }).observe(textarea);
  }

  setEffects(readEffects());
  measure();
  render();

  return {
    refresh: schedule,
    setLanguage(next) {
      if (next === language) return;
      language = next;
      schedule();
    },
    // Underlines a 1-based line until the text changes, or clears it with null.
    setErrorLine(line) {
      errorLine = line || null;
      errorSource = textarea.value;
      if (errorLine) {
        if (rendered !== textarea.value) render();
        reveal(errorLine);
      }
      schedule();
    }
  };
}

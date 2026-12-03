'use strict';

(() => {
  const workspace = document.querySelector('#workspace');
  const handles = [...workspace.querySelectorAll('[data-splitter]')];
  const minimize = document.querySelector('#inspect-minimize');
  const preferences = { left: .2, right: .2 };
  const storageKey = (side) => `pytheas:pane-width:${side}`;
  const minimizedKey = 'pytheas:pane-width:right-minimized';
  const minimum = 120;
  const collapsedRightWidth = 44;
  let rightMinimized = false;
  try {
    rightMinimized = localStorage.getItem(minimizedKey) === 'true';
  } catch {}
  let available = workspace.clientWidth;
  let drag;

  function maximum() {
    return Math.max(minimum, Math.min(available * .45, (available - 220) / 2));
  }

  function restore(side, stored) {
    const fraction = Number(stored);
    preferences[side] = fraction > 0 && fraction <= 1 ? fraction : .2;
  }

  function bounded(pixels) {
    return Math.min(maximum(), Math.max(minimum, pixels));
  }

  function size(side) {
    return bounded(preferences[side] * available);
  }

  function render() {
    if (available <= 720) return;
    minimize.setAttribute('aria-pressed', String(rightMinimized));
    minimize.title = rightMinimized ? 'Ouvrir le volet droit' : 'Replier le volet droit';
    workspace.dataset.inspectCollapsed = String(rightMinimized);
    for (const handle of handles) {
      const side = handle.dataset.splitter;
      const width = size(side);
      const percent = (pixels) => (pixels / available * 100).toFixed(1);
      const displayedWidth = side === 'right' && rightMinimized ? collapsedRightWidth : width;
      workspace.style.setProperty(`--pane-${side}`, `${displayedWidth}px`);
      handle.setAttribute('aria-valuemin', percent(minimum));
      handle.setAttribute('aria-valuemax', percent(maximum()));
      handle.setAttribute('aria-valuenow', percent(width));
      handle.setAttribute('aria-valuetext', `${Math.round(Number(percent(width)))} % de la largeur`);
    }
  }

  function resize(side, pixels) {
    preferences[side] = bounded(pixels) / available;
    render();
  }

  function save(side) {
    try {
      localStorage.setItem(storageKey(side), preferences[side]);
      if (side === 'right') localStorage.setItem(minimizedKey, String(rightMinimized));
    } catch {}
  }

  function resizeFromPointer(event) {
    if (available <= 720) return;
    const direction = drag.side === 'left' ? 1 : -1;
    resize(drag.side, drag.width + (event.clientX - drag.x) * direction);
  }

  function finish() {
    if (!drag) return;
    save(drag.side);
    delete workspace.dataset.resizing;
    drag = undefined;
  }

  document.addEventListener('pointermove', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    if (event.buttons & 1) resizeFromPointer(event);
    else finish();
  }, true);
  document.addEventListener('pointerup', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    resizeFromPointer(event);
    finish();
  }, true);
  document.addEventListener('pointercancel', (event) => {
    if (drag?.pointer === event.pointerId) finish();
  }, true);
  window.addEventListener('blur', finish);

  for (const handle of handles) {
    const side = handle.dataset.splitter;
    const direction = side === 'left' ? 1 : -1;
    try {
      restore(side, localStorage.getItem(storageKey(side)));
    } catch {}

    handle.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0 || available <= 720) return;
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { pointer: event.pointerId, x: event.clientX, width: size(side), side };
      workspace.dataset.resizing = side;
      event.preventDefault();
    });

    handle.addEventListener('keydown', (event) => {
      if (available <= 720) return;
      const step = event.shiftKey ? 40 : 10;
      const targets = {
        ArrowLeft: size(side) - direction * step,
        ArrowRight: size(side) + direction * step,
        Home: minimum,
        End: maximum(),
      };
      if (!Object.hasOwn(targets, event.key)) return;
      event.preventDefault();
      resize(side, targets[event.key]);
      save(side);
    });
  }

  minimize.addEventListener('click', () => {
    if (available <= 720) return;
    rightMinimized = !rightMinimized;
    render();
    save('right');
  });

  new ResizeObserver(([entry]) => {
    available = entry.contentRect.width;
    render();
  }).observe(workspace);
  render();
})();

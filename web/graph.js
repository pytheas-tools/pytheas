'use strict';

window.createPytheasGraph = function createPytheasGraph(panel, options) {
  const viewport = panel.querySelector('#graph-viewport');
  const world = panel.querySelector('#graph-world');
  const canvas = panel.querySelector('#graph-links');
  const context = canvas.getContext('2d');
  const levelButtons = [...panel.querySelectorAll('[data-graph-level]')];
  const sizes = [
    { width: 234, height: 76 },
    { width: 206, height: 76 },
    { width: 320, height: 176 },
  ];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const filename = (file) => file.split('/').at(-1);
  const camera = { x: 0, y: 0, scale: 1 };
  let level = 0;
  let model;
  let scene;
  let frame = 0;
  let width = 0;
  let height = 0;
  let needsFit = true;
  let fitted = false;
  let drag;
  let light = false;
  const pointers = new Map();

  function center() {
    return { x: width / 2, y: height / 2 };
  }

  function scaleAt(point, scale) {
    camera.x = point.x - ((point.x - camera.x) / camera.scale) * scale;
    camera.y = point.y - ((point.y - camera.y) / camera.scale) * scale;
    camera.scale = scale;
  }

  function anchorAt(group, point, scale = camera.scale) {
    camera.scale = scale;
    camera.x = point.x - group.x * scale;
    camera.y = point.y - group.y * scale;
  }

  function fit() {
    if (!scene || !width || !height) return;
    const contentWidth = scene.right - scene.left;
    const scale = clamp(Math.min((width - 42) / contentWidth, (height - 72) / scene.bottom), .12, 1);
    camera.scale = scale;
    camera.x = (width - (scene.left + scene.right) * scale) / 2;
    camera.y = Math.max(50, (height - scene.bottom * scale) / 2);
    needsFit = false;
    fitted = true;
    paint();
  }

  function clampCamera() {
    if (!scene) return;
    const padding = Math.min(width, height, 70);
    camera.x = clamp(camera.x, padding - scene.right * camera.scale, width - padding - scene.left * camera.scale);
    camera.y = clamp(camera.y, padding - scene.bottom * camera.scale, height - padding);
  }

  function paint() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!width || !height || !scene) return;
      clampCamera();
      const { x, y, scale } = camera;
      world.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      const grid = Math.max(13, 23 * scale);
      viewport.style.setProperty('--grid-step', `${grid}px`);
      viewport.style.setProperty('--grid-offset', `${x % grid}px ${y % grid}px`);
      if (!context) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, pixelWidth, pixelHeight);
      context.setTransform(scale * ratio, 0, 0, scale * ratio, x * ratio, y * ratio);
      window.pytheasArchitecture.draw(context, scene, model, light);
    });
  }

  function revealFocus(card) {
    const rect = card.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    const margin = 14;
    const top = bounds.top + 44;
    if (rect.left < bounds.left + margin) camera.x += bounds.left + margin - rect.left;
    else if (rect.right > bounds.right - margin) camera.x += bounds.right - margin - rect.right;
    if (rect.top < top) camera.y += top - rect.top;
    else if (rect.bottom > bounds.bottom - margin) camera.y += bounds.bottom - margin - rect.bottom;
    paint();
  }

  function label(tag, className, value) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = value;
    return element;
  }

  function graphLabel(card, name, file = false) {
    const parts = file ? window.pytheasArchitecture.fileLabel(name) : { name, extension: '' };
    const title = label('strong', 'graph-name', parts.name);
    card.append(title);
    if (parts.extension) {
      card.style.setProperty('--extension-space', `${18 + parts.extension.length * 6}px`);
      card.append(label('span', 'graph-extension', parts.extension));
    }
  }

  function focusFrame({ corners }) {
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    const scale = clamp(Math.min((width - 42) / (right - left), (height - 72) / (bottom - top)), .12, 1.22);
    anchorAt({ x: (left + right) / 2, y: (top + bottom) / 2 }, center(), scale);
    fitted = false;
    paint();
  }

  function renderScene() {
    scene = window.pytheasArchitecture.layout(model, level, sizes[level]);
    world.style.setProperty('--card-projection', model.inclined ? `matrix(${scene.matrix.join(',')},0,0)` : 'none');
    world.replaceChildren();
    if (!model.architecture) {
      for (const frame of scene.frames) {
        const { x, y, width, height } = frame.heading;
        const title = label('button', 'graph-card architecture-folder', '');
        title.type = 'button';
        title.dataset.frame = frame.path;
        if (frame.context) title.dataset.context = 'true';
        title.style.left = `${x - width / 2}px`;
        title.style.top = `${y - height / 2}px`;
        title.style.width = `${width}px`;
        title.style.height = `${height}px`;
        title.style.setProperty('--folder-hue', frame.heading.hue);
        graphLabel(title, frame.label, frame.fileFrame);
        title.setAttribute('aria-label', `Cadrer ${frame.label}`);
        title.addEventListener('focus', () => {
          if (title.matches(':focus-visible')) revealFocus(title);
        });
        title.addEventListener('click', () => focusFrame(frame));
        world.append(title);
      }
    }
    for (const group of scene.groups.values()) {
      const { vertex } = group;
      const { node, edge } = vertex;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'graph-card';
      if (model.architecture || group.context) card.classList.add(node.kind === 'Dossier' ? 'architecture-folder' : 'architecture-file');
      card.dataset.node = node.id;
      card.dataset.file = node.file;
      card.dataset.kind = edge?.kind ?? '';
      if (group.context) card.dataset.context = 'true';
      if (group.dimmed) card.dataset.dimmed = 'true';
      if (group.related) card.dataset.related = 'true';
      if (group.active) card.setAttribute('aria-current', 'true');
      if (group.visited) card.dataset.visited = 'true';
      const width = group.width ?? scene.size.width;
      const height = group.height ?? scene.size.height;
      card.style.width = `${width}px`;
      card.style.height = `${height}px`;
      card.style.left = `${group.x - width / 2}px`;
      card.style.top = `${group.y - height / 2}px`;
      card.style.setProperty('--folder-hue', group.hue);
      const simplified = model.architecture || group.context;
      const name = simplified || level !== 0 ? node.label : filename(node.file);
      const meta = simplified ? node.kind : level === 0 ? `${group.count} symbole${group.count === 1 ? '' : 's'}` :
        `${window.pytheasArchitecture.fileLabel(node.file).name}:${node.start}`;
      const link = level > 0 && edge?.kind === 'candidate' ? ' · lien à confirmer' : '';
      card.setAttribute('aria-label', `${name} · ${meta}${link}`);
      card.title = simplified || level === 0 ? node.file || node.label : `${node.label} · ${node.file}:${node.start}${link}`;
      graphLabel(card, name, simplified ? node.kind === 'Fichier' : level === 0);
      if (!simplified) card.append(label('span', 'graph-meta', meta));
      if (!simplified && level > 0 && edge?.kind === 'candidate') card.append(label('span', 'graph-confidence', 'À confirmer'));
      if (!simplified && level === 2) {
        const { argument, snippet } = options.detail(vertex);
        if (argument) card.append(label('span', 'graph-argument', argument));
        card.append(label('code', 'graph-snippet', snippet));
      }
      card.addEventListener('focus', () => {
        if (card.matches(':focus-visible')) revealFocus(card);
      });
      card.addEventListener('click', () => {
        if (model.architecture) options.openArchitecture(node);
        else if (group.context) options.openContext(node.file);
        else {
          options.clearContext();
          if (level === 0) setLevel(1, node.id, center(), true);
          else if (node.id === model.current && level === 1) setLevel(2, node.id, center(), true);
          else options.choose(vertex.route);
        }
      });
      world.append(card);
    }
    panel.dataset.level = model.architecture ? '0' : level;
    panel.dataset.architecture = model.architecture ? model.inclined ? 'inclined' : 'plan' : '';
    panel.dataset.projection = model.inclined ? 'inclined' : 'plan';
    for (const control of levelButtons) {
      control.setAttribute('aria-pressed', String(Number(control.dataset.graphLevel) === level));
    }
  }

  function focusCard(id) {
    const group = scene.membership.get(id);
    const card = [...world.children].find((item) => item.dataset.node === group?.vertex.node.id);
    requestAnimationFrame(() => card?.isConnected && card.focus({ preventScroll: true }));
  }

  function setLevel(next, nodeId = model?.current, point = center(), focus = false, notify = true) {
    if (next === level || !model) return;
    level = next;
    renderScene();
    const group = scene.membership.get(nodeId);
    if (group && width && height) {
      needsFit = false;
      fitted = false;
      anchorAt(group, point, Math.min(1, (width - 32) / scene.size.width));
      paint();
    } else {
      needsFit = true;
    }
    if (focus) focusCard(nodeId);
    if (notify) options.changeLevel(level);
  }

  function localPoint(clientX, clientY) {
    const rect = viewport.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function zoom(factor, point, nodeId) {
    if (!scene) return;
    const next = camera.scale * factor;
    if (model.architecture) {
      fitted = false;
      scaleAt(point, clamp(next, .12, 2));
      paint();
    } else if (factor > 1 && next > 1.22 && level < 2) setLevel(level + 1, nodeId, point);
    else if (factor < 1 && next < .72 && level > 0) setLevel(level - 1, nodeId, point);
    else {
      fitted = false;
      scaleAt(point, clamp(next, .12, level === 2 ? 2 : 1.22));
      paint();
    }
  }

  function stepZoom(offset) {
    const next = level + offset;
    if (!model?.architecture && next >= 0 && next < sizes.length) setLevel(next);
    else zoom(offset > 0 ? 1.24 : 1 / 1.24, center());
  }

  for (const control of levelButtons) control.addEventListener('click', () => setLevel(Number(control.dataset.graphLevel)));
  panel.querySelector('#graph-fit').addEventListener('click', fit);
  for (const control of panel.querySelectorAll('[data-graph-zoom]')) {
    control.addEventListener('click', () => stepZoom(Number(control.dataset.graphZoom)));
  }

  viewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    const delta = event.deltaY || event.deltaX;
    zoom(Math.exp(clamp(-delta * factor * .003, -.45, .45)), localPoint(event.clientX, event.clientY),
      event.target.closest('.graph-card')?.dataset.node);
  }, { passive: false });

  function gesture() {
    const [first, second] = pointers.values();
    return second ? {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
      distance: Math.hypot(first.x - second.x, first.y - second.y),
    } : first;
  }

  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button')) return;
    pointers.set(event.pointerId, localPoint(event.clientX, event.clientY));
    drag = gesture();
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('panning');
  });

  viewport.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return;
    fitted = false;
    pointers.set(event.pointerId, localPoint(event.clientX, event.clientY));
    const next = gesture();
    camera.x += next.x - drag.x;
    camera.y += next.y - drag.y;
    if (next.distance && drag.distance) zoom(next.distance / drag.distance, next);
    drag = next;
    paint();
  });

  viewport.addEventListener('lostpointercapture', (event) => {
    pointers.delete(event.pointerId);
    drag = gesture();
    if (!drag) viewport.classList.remove('panning');
  });

  viewport.addEventListener('keydown', (event) => {
    if (event.target !== viewport) return;
    const arrows = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] };
    const delta = arrows[event.key];
    if (delta) {
      fitted = false;
      camera.x += delta[0];
      camera.y += delta[1];
      paint();
    } else if (event.key === '+' || event.key === '=') stepZoom(1);
    else if (event.key === '-' || event.key === '−') stepZoom(-1);
    else if (event.key === '0') fit();
    else return;
    event.preventDefault();
  });

  new ResizeObserver(() => {
    const rect = viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    camera.x += (rect.width - width) / 2;
    camera.y += (rect.height - height) / 2;
    width = rect.width;
    height = rect.height;
    if (needsFit || fitted) fit();
    else paint();
  }).observe(viewport);

  return {
    setTheme(theme) {
      light = theme === 'light';
      paint();
    },
    update(next) {
      if (model?.key === next.key) return;
      const focus = world.contains(document.activeElement);
      const previous = scene?.membership.get(next.current);
      const sameRoot = next.root === model?.root && next.direction === model?.direction;
      const point = previous && {
        x: previous.x * camera.scale + camera.x,
        y: previous.y * camera.scale + camera.y,
      };
      model = next;
      renderScene();
      const current = scene.membership.get(next.current);
      if (sameRoot && point && current && !needsFit && !fitted) {
        anchorAt(current, { x: clamp(point.x, 70, Math.max(70, width - 70)), y: clamp(point.y, 65, Math.max(65, height - 108)) });
        paint();
      } else {
        needsFit = true;
        fit();
      }
      if (focus) {
        if (next.current) focusCard(next.current);
        else viewport.focus({ preventScroll: true });
      }
    },
    restore(next) {
      if (!Number.isInteger(next) || next < 0 || next >= sizes.length) return;
      if (model) setLevel(next, model.current, center(), false, false);
      else level = next;
    },
  };
};

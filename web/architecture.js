'use strict';

window.pytheasArchitecture = (() => {
  const gutter = 18;
  const inset = 24;
  const header = 46;
  const fileHeight = 32;
  const flatMatrix = [1, 0, 0, 1];
  const hues = [218, 29, 169, 340, 141, 9, 195, 72, 47, 237];

  function project([a, b, c, d], x, y) {
    return { x: a * x + c * y, y: b * x + d * y };
  }

  function folderColors(files) {
    const root = { children: new Map() };
    for (const file of files) {
      let directory = root;
      let path = '';
      for (const name of file.split('/').slice(0, -1)) {
        path = path ? path + '/' + name : name;
        if (!directory.children.has(name)) {
          directory.children.set(name, { path, count: 0, children: new Map() });
        }
        directory = directory.children.get(name);
        directory.count++;
      }
    }

    const top = [...root.children.values()];
    const dominant = top.find(({ count }) => count >= files.length * .75);
    let groups = top;
    if (dominant) {
      let branch = dominant;
      while (branch.children.size === 1) branch = branch.children.values().next().value;
      const children = [...branch.children.values()];
      const covered = children.reduce((total, child) => total + child.count, 0);
      if (children.length > 1 && covered >= dominant.count * .6) {
        groups = [...top.filter((directory) => directory !== dominant), ...children];
      }
    }
    const paths = groups.map(({ path }) => path).sort();
    return new Map(paths.map((path, index) => [path, hues[index % hues.length]]));
  }

  function pack(items, ratio) {
    const area = items.reduce((area, item) => area + (item.width + gutter) * (item.height + gutter), 0);
    const widest = Math.max(0, ...items.map((item) => item.width));
    const ideal = Math.sqrt(area * ratio);
    let best;
    for (const factor of [.85, 1, 1.25, 1.55, 1.9, 2.25]) {
      const limit = Math.max(widest, ideal * factor);
      let x = 0;
      let y = 0;
      let rowHeight = 0;
      let width = 0;
      const placements = [];
      for (const item of items) {
        if (x && x + item.width > limit) {
          y += rowHeight + gutter;
          x = 0;
          rowHeight = 0;
        }
        placements.push({ item, x, y });
        width = Math.max(width, x + item.width);
        rowHeight = Math.max(rowHeight, item.height);
        x += item.width + gutter;
      }
      const height = y + rowHeight;
      const score = width * height * (1 + Math.abs(Math.log((width || 1) / (height || 1) / ratio)));
      if (!best || score < best.score) best = { placements, width, height, score };
    }
    return best;
  }

  function folder(path) {
    return { path, folders: new Map(), files: [] };
  }

  function fileLabel(path) {
    const name = path.split('/').at(-1);
    const extension = name.match(/(?:\.d\.[cm]?ts|\.[^.]+)$/i)?.[0] ?? '';
    return extension && extension !== name ? { name: name.slice(0, -extension.length), extension } : { name, extension: '' };
  }

  function measure(directory, root = false) {
    const folders = [...directory.folders.values()].map((child) => measure(child));
    const items = [...folders, ...directory.files].sort((a, b) =>
      b.height - a.height || (a.order ?? 0) - (b.order ?? 0) || a.path.localeCompare(b.path));
    const packed = pack(items, root ? 1.65 : 1.45);
    const label = directory.label || directory.path.split('/').at(-1) || 'Sources';
    const labelWidth = Math.max(82, Math.min(314, 27 + label.length * 8 + (directory.fileFrame ? 12 : 0)));
    return {
      path: directory.path, label, labelWidth, fileFrame: directory.fileFrame, kind: 'Dossier', placements: packed.placements,
      context: items.length > 0 && items.every((item) => item.context),
      width: Math.max(labelWidth, packed.width) + inset * 2, height: packed.height + header + inset,
    };
  }

  function directoryFor(tree, parts) {
    let directory = tree;
    for (const part of parts) {
      if (!directory.folders.has(part)) {
        const path = directory.path ? directory.path + '/' + part : part;
        directory.folders.set(part, folder(path));
      }
      directory = directory.folders.get(part);
    }
    return directory;
  }

  function layout(model, level = 0, size) {
    const architecture = model.architecture ?? !model.vertices;
    const tree = folder(model.folder ?? '');
    const byFile = new Map();
    if (!architecture) {
      for (const vertex of model.vertices) {
        const file = vertex.node.file;
        if (!byFile.has(file)) byFile.set(file, []);
        byFile.get(file).push(vertex);
      }
    }
    for (const file of model.files ?? byFile.keys()) {
      const parts = file.slice(model.folder ? model.folder.length + 1 : 0).split('/');
      const vertices = byFile.get(file);
      if (!vertices) {
        const label = parts.at(-1);
        const width = Math.max(122, Math.min(314, 36 + label.length * 8.6));
        directoryFor(tree, parts.slice(0, -1)).files.push({
          path: file, label, width, height: fileHeight, kind: 'Fichier', context: !architecture,
        });
        continue;
      }
      const directory = directoryFor(tree, level === 0 ? parts.slice(0, -1) : parts);
      directory.fileFrame = level > 0;
      const selected = vertices.find(({ node }) => node.id === model.current) ?? vertices[0];
      const sets = level === 0 ? [vertices] : vertices.map((vertex) => [vertex]);
      for (const members of sets) {
        const vertex = level === 0 ? selected : members[0];
        directory.files.push({
          path: level === 0 ? file : vertex.node.id, kind: 'Fichier', fileCard: level === 0,
          vertex, members, width: size.width, height: size.height, order: vertex.depth,
        });
      }
    }
    const root = measure(tree, true);
    const strength = model.inclined ? (model.angle ?? 2) / 3.4 : 0;
    const relief = Math.min(strength, 1.8);
    const matrix = strength ? [1, .06 * strength, -.13 * strength, 1 - .08 * strength] : flatMatrix;
    const frames = [];
    const groups = new Map();
    const membership = new Map();
    const fileAnchors = new Map();
    const placed = [];
    const related = (file) => file === model.current ||
      Boolean(model.selectedFolder && file.startsWith(model.selectedFolder + '/'));
    function point(x, y, depth) {
      const position = project(matrix, x, y);
      if (model.inclined) {
        position.x += depth * 2 * relief;
        position.y -= depth * 8 * relief;
      }
      return position;
    }
    function place(box, x, y, depth, inheritedGroup) {
      const directory = box.kind === 'Dossier';
      const assignedHue = directory ? model.folderHues?.get(box.path) : undefined;
      const colorGroup = assignedHue === undefined ? inheritedGroup : { path: box.path, hue: assignedHue, depth };
      const corners = directory ? [
        point(x, y, depth), point(x + box.width, y, depth),
        point(x + box.width, y + box.height, depth), point(x, y + box.height, depth),
      ] : null;
      const width = directory ? box.labelWidth : box.width;
      const height = directory ? 27 : box.height;
      const position = directory ? point(x + inset / 2 + width / 2, y + 22, depth) :
        point(x + width / 2, y + height / 2, depth);
      const vertex = box.vertex ?? { node: { id: box.path, file: box.path, label: box.label, kind: box.kind } };
      const members = box.members ?? [vertex];
      const selected = related(box.path);
      const card = {
        ...position, key: box.path, width, height, vertex, count: members.length, hue: colorGroup.hue ?? 150,
        context: box.context, related: architecture && selected,
        dimmed: architecture && Boolean(model.current) && !selected,
        active: members.some(({ node }) => node.id === model.current),
        visited: members.some(({ visited }) => visited),
      };
      placed.push(card);
      if (directory) frames.push({
        path: box.path, label: box.label, fileFrame: box.fileFrame, heading: card,
        corners, depth, hue: colorGroup.hue, colorGroup, context: box.context, dimmed: card.dimmed, selected,
      });
      if (architecture || !directory) groups.set(box.path, card);
      if (box.fileFrame || box.fileCard || (!directory && !box.vertex)) fileAnchors.set(vertex.node.file, card);
      if (directory) {
        if (architecture) membership.set(box.path, card);
        for (const { item, x: childX, y: childY } of box.placements) {
          place(item, x + inset + childX, y + header + childY, depth + 1, colorGroup);
        }
      } else if (!box.context) {
        for (const member of members) membership.set(member.node.id, card);
      }
    }
    place(root, 0, 0, 0, { path: '', hue: null, depth: 0 });
    const deepest = new Map();
    for (const { colorGroup, depth, fileFrame } of frames) {
      if (!fileFrame) deepest.set(colorGroup.path, Math.max(deepest.get(colorGroup.path) ?? 0, depth));
    }
    for (const frame of frames) {
      const { path, depth } = frame.colorGroup;
      const span = (deepest.get(path) ?? depth) - depth;
      frame.shade = span ? Math.min(1, (frame.depth - depth) / span) : 0;
    }
    const bounds = frames.flatMap(({ corners }) => corners);
    const [a, b, c, d] = matrix.map(Math.abs);
    for (const card of placed) {
      const halfWidth = (a * card.width + c * card.height) / 2;
      const halfHeight = (b * card.width + d * card.height) / 2;
      bounds.push({ x: card.x - halfWidth, y: card.y - halfHeight });
      bounds.push({ x: card.x + halfWidth, y: card.y + halfHeight });
    }
    const top = Math.min(...bounds.map((point) => point.y));
    const bottom = Math.max(...bounds.map((point) => point.y)) - top + 1 + 10 * relief;
    for (const { corners } of frames) for (const corner of corners) corner.y -= top;
    for (const card of placed) card.y -= top;
    const connections = new Map();
    function connect(link, background = false) {
      const endpoints = background ? fileAnchors : membership;
      const from = endpoints.get(link.from);
      const to = endpoints.get(link.to);
      if (!from || !to || from === to) return;
      const inferred = link.inferred ?? link.edge?.kind === 'candidate';
      const key = JSON.stringify([from.key, to.key, background, background && inferred]);
      const active = !background && (from.active || to.active || from.related || to.related || link.visited);
      if (architecture && active) {
        from.dimmed = false;
        to.dimmed = false;
      }
      if (connections.has(key)) {
        const connection = connections.get(key);
        connection.typeOnly &&= link.typeOnly;
        connection.inferred &&= inferred;
        connection.active ||= active;
      } else {
        connections.set(key, {
          from, to, typeOnly: link.typeOnly, inferred, active, background,
        });
      }
    }
    for (const link of model.backgroundLinks ?? []) connect(link, true);
    for (const link of model.links) connect(link);
    return {
      groups, membership, frames, connections: [...connections.values()], size, matrix, relief,
      left: Math.min(...bounds.map(({ x }) => x)), right: Math.max(...bounds.map(({ x }) => x)) + 5 * relief, bottom,
    };
  }

  function polygon(context, points, fill, stroke) {
    context.beginPath();
    points.forEach(({ x, y }, index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
    context.closePath();
    context.fillStyle = fill;
    context.fill();
    context.strokeStyle = stroke;
    context.stroke();
  }

  function drawFolders(context, frames, relief, light) {
    context.lineWidth = 2;
    for (const { corners, shade, hue, context: background, dimmed, selected } of frames) {
      const [a, b, c, d] = corners;
      const saturation = hue === null ? 14 : light ? 58 : 40;
      const range = hue === null ? 6 : 16;
      const surface = light ? (hue === null ? 96 : 94) - range * shade : (hue === null ? 16 : 21) + range * shade;
      const color = (lightness) => `hsl(${hue ?? 150} ${saturation}% ${lightness}%)`;
      const stroke = color(light ? selected ? 30 : 45 : selected ? 76 : 57);
      context.globalAlpha = dimmed || background ? .25 : 1;
      context.lineWidth = selected ? 3 : 2;
      if (relief) {
        const base = (point) => ({ x: point.x + 5 * relief, y: point.y + 10 * relief });
        polygon(context, [b, base(b), base(c), c], color(surface - 9), stroke);
        polygon(context, [d, c, base(c), base(d)], color(surface - 5), stroke);
      }
      polygon(context, [a, b, c, d], color(surface), stroke);
    }
    context.globalAlpha = 1;
  }

  function drawLink(context, link, focused, colors, matrix) {
    const { from, to, active, typeOnly, inferred, background } = link;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const horizontal = Math.abs(dx) > Math.abs(dy) * 1.7;
    const sign = Math.sign(horizontal ? dx : dy) || 1;
    const xAxis = horizontal ? sign : 0;
    const yAxis = horizontal ? 0 : sign;
    const axis = project(matrix, xAxis, yAxis);
    const length = Math.hypot(axis.x, axis.y);
    const vx = axis.x / length;
    const vy = axis.y / length;
    const startOffset = project(matrix, xAxis * from.width / 2, yAxis * from.height / 2);
    const endOffset = project(matrix, xAxis * to.width / 2, yAxis * to.height / 2);
    const start = { x: from.x + startOffset.x, y: from.y + startOffset.y };
    const end = { x: to.x - endOffset.x, y: to.y - endOffset.y };
    const bend = Math.max(18, Math.min(140, Math.hypot(end.x - start.x, end.y - start.y) * .38));
    context.globalAlpha = active ? .96 : background ? .25 : focused ? .12 : typeOnly ? .46 : .60;
    context.strokeStyle = inferred ? colors.inferred : active ? colors.active : colors.link;
    context.fillStyle = context.strokeStyle;
    context.lineWidth = active ? 3.92 : 2.38;
    context.setLineDash(typeOnly || inferred ? [5, 5] : []);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(start.x + vx * bend, start.y + vy * bend,
      end.x - vx * bend, end.y - vy * bend, end.x - vx * 3, end.y - vy * 3);
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.moveTo(end.x, end.y);
    context.lineTo(end.x - vx * 8 - vy * 4, end.y - vy * 8 + vx * 4);
    context.lineTo(end.x - vx * 8 + vy * 4, end.y - vy * 8 - vx * 4);
    context.closePath();
    context.fill();
    context.globalAlpha = 1;
  }

  function draw(context, scene, model, light) {
    const colors = light ? { inferred: '#87510e', active: '#145a36', link: '#265b59' } :
      { inferred: '#efbc78', active: '#d4f6b4', link: '#b5dbd2' };
    drawFolders(context, scene.frames, scene.relief, light);
    for (const link of scene.connections) if (!link.active) drawLink(context, link, model.architecture && model.current, colors, scene.matrix);
    for (const link of scene.connections) if (link.active) drawLink(context, link, false, colors, scene.matrix);
  }

  return { layout, draw, folderColors, fileLabel };
})();

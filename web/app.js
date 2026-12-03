'use strict';

const $ = (selector) => document.querySelector(selector);
const project = window.PYTHEAS_PROJECT;
const nodes = new Map(project.nodes.map((node) => [node.id, node]));
const files = new Map(project.files.map((file) => [file.file, file]));
const filePaths = [...files.keys()];
const folderHues = window.pytheasArchitecture.folderColors(filePaths);
const dependencies = project.dependencies ?? [];
const backgroundLinks = [...dependencies];
for (const edge of project.edges) {
  if (edge.kind !== 'call' && edge.kind !== 'candidate') continue;
  const from = nodes.get(edge.from)?.file;
  const to = nodes.get(edge.to)?.file;
  if (from && to && from !== to) backgroundLinks.push({ from, to, inferred: edge.kind === 'candidate' });
}
const entries = new Map(project.entries.map((entry) => [entry.id, entry]));
const outgoing = new Map();
const incoming = new Map();
const storageKey = `pytheas:1:${project.projectId}`;
const statuses = new Map([['todo', 'À lire'], ['review', 'À reprendre'], ['done', 'Compris']]);
const kinds = {
  call: 'Appel résolu', candidate: 'Lien à confirmer', registration: 'Gestionnaire',
  module: 'Script de l’écran', branch: 'Branche HTTP', external: 'Hors du périmètre',
  unresolved: 'Cible non résolue', contains: 'Déclaration', write: 'Écriture de propriété',
};
const linkOrder = ['module', 'registration', 'branch', 'call', 'candidate', 'contains', 'write', 'unresolved', 'external'];
const feedback = $('#feedback');

function index(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

project.edges.forEach((edge, id) => {
  const item = { ...edge, id };
  index(outgoing, edge.from, item);
  if (edge.to) index(incoming, edge.to, item);
});
project.nodes.forEach((node) => {
  if (!node.parent) return;
  const owner = nodes.get(node.parent);
  if (!['Fichier', 'Classe', 'Interface', 'Record', 'Enum', 'Annotation'].includes(owner.kind)) return;
  index(outgoing, node.parent, {
    from: node.parent, to: node.id, kind: 'contains', label: node.label,
    file: node.file, line: node.start, args: [], evidence: [],
  });
});

let store = { notes: new Map(), session: null };
let activeEntry = null;
let trail = [];
let cursor = 0;
let direction = 'out';
let view = 'entries';
let inspector = 'source';
let selectedEdge = null;
let sourceLine = null;
let fullFile = false;
let reviewScope = 'symbol';
let flowMode = 'graph';
let graphLevel = 0;
let architectureVisible = true;
let architectureFolder = '';
let architectureFile = null;
let pathContextFile = null;
let graphAngle = 2;
let lastInclinedAngle = graphAngle;
const closedEntryKinds = new Set();

function el(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function button(label, action, className = '', pressed) {
  const element = el('button', className, label);
  element.type = 'button';
  if (pressed !== undefined) element.setAttribute('aria-pressed', String(pressed));
  element.addEventListener('click', action);
  return element;
}

function describe(note, node) {
  if (!note) return '';
  if (node && note.fingerprint !== node.fingerprint) return 'Code modifié';
  if (note.question.trim()) return 'Question ouverte';
  return statuses.get(note.status);
}

function noteKey(nodeId, scope = reviewScope) {
  return JSON.stringify([scope === 'step' ? activeEntry : null, nodeId]);
}

function decodeReview(data, projectId) {
  if (data?.version !== 1 || data.projectId !== projectId || !Array.isArray(data.notes)) {
    throw new Error('Les données de revue de ce projet sont invalides.');
  }
  const notes = new Map();
  for (const note of data.notes) {
    if (!note || typeof note.node !== 'string' || (note.entry !== null && typeof note.entry !== 'string') ||
        !statuses.has(note.status) || !['note', 'question', 'fingerprint', 'label', 'location'].every((key) => typeof note[key] === 'string') ||
        !Number.isFinite(note.updated)) {
      throw new Error('Le fichier contient une annotation invalide.');
    }
    const key = JSON.stringify([note.entry, note.node]);
    if (!notes.has(key) || notes.get(key).updated < note.updated) notes.set(key, note);
  }
  return { notes, session: data.session };
}

function snapshot() {
  return {
    version: 1,
    projectId: project.projectId,
    notes: [...store.notes.values()],
    session: {
      activeEntry, trail, cursor, inspector, reviewScope, selectedEdge, direction,
      flowMode, graphLevel, closedEntryKinds: [...closedEntryKinds],
    },
  };
}

function save(message = '') {
  try {
    localStorage.setItem(storageKey, JSON.stringify(snapshot()));
    if (message) feedback.textContent = message;
  } catch {
    feedback.textContent = 'La progression ne peut pas être enregistrée dans ce navigateur.';
  }
}

function openPane(pane) {
  $('#workspace').dataset.pane = pane;
  document.querySelectorAll('button[data-pane]').forEach((control) => {
    control.setAttribute('aria-pressed', String(control.dataset.pane === pane));
  });
}

function selectNode(index, pane = 'flow') {
  architectureVisible = false;
  pathContextFile = null;
  cursor = index;
  selectedEdge = trail[cursor].edge;
  sourceLine = null;
  fullFile = false;
  render();
  openPane(pane);
  save();
}

function start(nodeId, entryId = null, pane = 'flow') {
  activeEntry = entryId;
  direction = 'out';
  if (!entryId) reviewScope = 'symbol';
  trail = [{ node: nodeId }];
  selectNode(0, pane);
}

function choose(edge, target, focus = true) {
  if (target) {
    trail = [...trail.slice(0, cursor + 1), { node: target, edge }];
    selectNode(trail.length - 1);
    if (focus) $('#trail [aria-current="true"]')?.focus({ preventScroll: true });
    return;
  }
  selectedEdge = edge;
  inspector = 'source';
  fullFile = false;
  sourceLine = null;
  openPane('inspect');
  renderInspector();
  $('#inspect [data-inspect="source"]').focus();
  save();
}

function currentNode() {
  return nodes.get(trail[cursor]?.node);
}

function formattedLocation(object) {
  return `${object.file}:${object.line ?? object.start}`;
}

function itemButton(title, subtitle, action, type = 'list-button') {
  const control = button(undefined, action, type);
  control.append(el('strong', '', title), el('small', '', subtitle));
  return control;
}

function renderFilters() {
  const filters = view === 'entries' ? [...new Set(project.entries.map((entry) => entry.kind))].sort() :
    view === 'symbols' ? [...new Set(project.files.map((file) => file.file.split('/').slice(0, -1).join('/') || '.'))].sort() :
    ['Questions ouvertes', 'À reprendre', 'Compris', 'Code modifié', 'Symboles absents'];
  $('#filter').replaceChildren(el('option', '', 'Tous'));
  $('#filter').firstChild.value = '';
  for (const filter of filters) $('#filter').add(new Option(filter, filter));
  if (view !== 'journal') {
    const group = el('optgroup');
    group.label = 'État de revue';
    for (const [status, label] of statuses) group.append(new Option(label, `status:${status}`));
    group.append(new Option('Code modifié', 'status:changed'));
    $('#filter').append(group);
  }
}

function renderExplorer() {
  const query = $('#search').value.toLocaleLowerCase().trim();
  const selectedFilter = $('#filter').value;
  const statusFilter = selectedFilter.startsWith('status:') ? selectedFilter.slice(7) : '';
  const filter = statusFilter ? '' : selectedFilter;
  const zone = project.zones?.[$('#zones').value];
  const parent = $('#explorer-list');
  const current = currentNode();
  parent.replaceChildren();
  const match = (...values) => values.join(' ').toLocaleLowerCase().includes(query);
  const inZone = (file, entry) => !zone || zone.files.some((prefix) => file === prefix || file?.startsWith(prefix + '/')) ||
    (entry && zone.entries.some((value) => `${entry.label} ${entry.file}`.toLocaleLowerCase().includes(value)));
  const inStatus = (note, node) => {
    if (!statusFilter) return true;
    if (note && note.fingerprint !== node.fingerprint) return statusFilter === 'changed';
    return statusFilter === (note?.status ?? 'todo');
  };
  let group;
  function show(nextGroup, control, selected) {
    if (group !== nextGroup) {
      group = nextGroup;
      parent.append(el('h3', 'group', group));
    }
    if (selected) control.setAttribute('aria-current', 'true');
    parent.append(control);
  }
  if (view === 'entries') {
    const groups = new Map();
    for (const entry of project.entries) {
      if (!inZone(entry.file, entry) || (filter && filter !== entry.kind) || !match(entry.kind, entry.label, entry.file)) continue;
      const note = store.notes.get(JSON.stringify([entry.id, entry.target]));
      if (!inStatus(note, nodes.get(entry.target))) continue;
      const subtitle = [formattedLocation(entry), describe(note, nodes.get(entry.target))].filter(Boolean).join(' · ');
      const control = itemButton(entry.label, subtitle, () => {
        start(entry.target, entry.id);
        $('#flow').focus();
      });
      if (!architectureVisible && entry.id === activeEntry) control.setAttribute('aria-current', 'true');
      index(groups, entry.kind, control);
    }
    for (const [kind, controls] of groups) {
      const group = el('details', 'entry-group');
      const title = kind === 'HTTP' ? 'HTTP' : kind + (kind.endsWith('s') ? '' : 's');
      group.open = Boolean(query || filter || statusFilter) || !closedEntryKinds.has(kind);
      group.append(el('summary', '', `${title} · ${controls.length}`), ...controls);
      group.addEventListener('toggle', () => {
        if (!group.isConnected || query || filter || statusFilter || group.open === !closedEntryKinds.has(kind)) return;
        if (group.open) closedEntryKinds.delete(kind);
        else closedEntryKinds.add(kind);
        save();
      });
      parent.append(group);
    }
  } else if (view === 'symbols') {
    for (const node of project.nodes) {
      const folder = node.file.split('/').slice(0, -1).join('/') || '.';
      if (!inZone(node.file) || (filter && filter !== folder) || !match(node.kind, node.label, node.file)) continue;
      if (!query && !filter && !statusFilter && !zone && node.parent) continue;
      const note = store.notes.get(noteKey(node.id, 'symbol'));
      if (!inStatus(note, node)) continue;
      const subtitle = [node.kind, node.parent ? formattedLocation(node) : '', describe(note, node)].filter(Boolean).join(' · ');
      show(folder === '.' ? 'Racine' : folder, itemButton(node.label, subtitle, () => {
        start(node.id);
        $('#flow').focus();
      }), node.id === current?.id);
    }
  } else {
    for (const note of [...store.notes.values()].sort((a, b) => b.updated - a.updated)) {
      const node = nodes.get(note.node);
      const entry = entries.get(note.entry);
      const absent = !node || (note.entry !== null && !entry);
      const changed = node && note.fingerprint !== node.fingerprint;
      if (!inZone(node?.file, entry)) continue;
      if (!note.note && !note.question && note.status === 'todo' && !changed) continue;
      if (filter === 'Questions ouvertes' && !note.question.trim()) continue;
      if (filter === 'À reprendre' && note.status !== 'review') continue;
      if (filter === 'Compris' && (note.status !== 'done' || changed)) continue;
      if (filter === 'Code modifié' && !changed) continue;
      if (filter === 'Symboles absents' && !absent) continue;
      if (!match(note.label, note.location, note.note, note.question, entry?.label)) continue;
      const subtitle = [absent ? 'Source absente' : describe(note, node), entry?.label, note.question || note.note].filter(Boolean).join(' · ');
      const control = itemButton(note.label, subtitle, () => {
        if (absent) {
          $('#inspector-heading').textContent = note.label;
          $('#inspect-kind').textContent = 'Source absente';
          $('#inspect-location').textContent = note.location;
          $('#inspect-body').replaceChildren(el('div', 'inspect-block'));
          const block = $('#inspect-body').firstChild;
          block.append(el('h3', '', note.label), el('p', 'location', note.location));
          if (note.note) block.append(el('p', '', note.note));
          if (note.question) block.append(el('p', 'review-note', note.question));
          openPane('inspect');
          return;
        }
        inspector = 'review';
        reviewScope = note.entry ? 'step' : 'symbol';
        const root = entry?.target;
        if (root && root !== note.node) {
          activeEntry = entry.id;
          direction = 'out';
          trail = [{ node: root }, { node: note.node }];
          selectNode(1, 'inspect');
        } else {
          start(note.node, note.entry, 'inspect');
        }
        $('#inspect [data-inspect="review"]').focus();
      });
      show('Annotations', control, current?.id === note.node && activeEntry === note.entry);
    }
  }
  if (!parent.childElementCount) parent.append(el('p', 'empty', 'Aucun résultat.'));
  let done = 0;
  let questions = 0;
  for (const note of store.notes.values()) {
    if (note.status === 'done' && nodes.get(note.node)?.fingerprint === note.fingerprint &&
        (!note.entry || entries.has(note.entry))) done++;
    if (note.question.trim()) questions++;
  }
  $('#summary').textContent = `${done} compris · ${questions} question${questions === 1 ? '' : 's'}`;
}

function branchButton(edge) {
  const target = direction === 'out' ? edge.to : edge.from;
  const targetNode = nodes.get(target);
  const title = direction === 'in' ? targetNode.label : edge.label;
  const subtitle = [kinds[edge.kind], targetNode ? formattedLocation(targetNode) : formattedLocation(edge)].join(' · ');
  const control = itemButton(title, subtitle, () => choose(edge, target), 'branch');
  control.dataset.kind = edge.kind;
  return control;
}

function flowLinks(id) {
  const links = (direction === 'out' ? outgoing : incoming).get(id) ?? [];
  return [...links].sort((a, b) => linkOrder.indexOf(a.kind) - linkOrder.indexOf(b.kind) || a.line - b.line);
}

function graphModel() {
  const path = trail.slice(0, cursor + 1);
  const vertices = new Map();
  const links = [];
  const linkIds = new Set();
  const current = path.at(-1).node;
  const root = path[0].node;

  function connect(from, to, edge, visited = false) {
    if (!edge || from === to) return;
    const key = JSON.stringify([from, to, edge.kind]);
    if (linkIds.has(key)) return;
    linkIds.add(key);
    links.push({ from, to, edge, visited });
  }

  path.forEach((step, depth) => {
    const previous = vertices.get(step.node);
    vertices.set(step.node, {
      node: nodes.get(step.node), edge: step.edge, depth: previous?.depth ?? depth,
      route: path.slice(0, depth + 1), visited: true,
    });
    if (depth) connect(path[depth - 1].node, step.node, step.edge, true);
  });

  let frontier = [vertices.get(current)];
  for (let distance = 1; distance <= 3 && frontier.length; distance++) {
    const next = [];
    for (const vertex of frontier) {
      const byFile = new Map();
      const extra = [];
      const seen = new Set();
      for (const edge of flowLinks(vertex.node.id)) {
        const target = direction === 'out' ? edge.to : edge.from;
        const node = nodes.get(target);
        if (!node || seen.has(target) || target === vertex.node.id) continue;
        seen.add(target);
        if (vertices.has(target)) {
          connect(vertex.node.id, target, edge);
        } else if (!byFile.has(node.file)) {
          byFile.set(node.file, { node, edge });
        } else {
          extra.push({ node, edge });
        }
      }
      const capacity = Math.min(distance === 1 ? 3 : 2, 3 - next.length);
      for (const { node, edge } of [...byFile.values(), ...extra].slice(0, capacity)) {
        const item = {
          node, edge, depth: path.length - 1 + distance,
          route: [...vertex.route, { node: node.id, edge }], visited: false,
        };
        vertices.set(node.id, item);
        next.push(item);
        connect(vertex.node.id, node.id, edge);
      }
    }
    frontier = next;
  }
  const key = JSON.stringify([direction, graphAngle, path.map((step) => [step.node, step.edge?.id, step.edge?.label])]);
  return {
    key, root, current, direction, inclined: graphAngle > 0, angle: graphAngle, folderHues,
    vertices: [...vertices.values()], links, files: filePaths, backgroundLinks,
  };
}

function graphDetail(vertex) {
  const { node, edge } = vertex;
  const lines = files.get(node.file).text.split(/\r?\n/);
  const snippet = lines.slice(node.start - 1, Math.min(node.end, node.start + 3));
  const indentation = snippet[0]?.match(/^\s*/)[0].length ?? 0;
  const target = edge && nodes.get(edge.to);
  const arg = edge?.args?.[0];
  return {
    argument: arg ? `${target?.params[0] ?? 'Argument'} ← ${arg}` : '',
    snippet: snippet.map((line) => line.slice(Math.min(indentation, line.match(/^\s*/)[0].length))).join('\n'),
  };
}

function renderFlowMode(entry) {
  $('.flow-head').hidden = architectureVisible || ['Événement', 'HTTP', 'DOM'].includes(entry?.kind);
  $('#architecture-home').setAttribute('aria-pressed', String(architectureVisible));
  $('#graph-viewport').setAttribute('aria-label', architectureVisible ? 'Graphe d’architecture' : 'Graphe du parcours');
  $('#resume-path').hidden = !architectureVisible || !trail.length;
  for (const selector of ['#path-mode', '#path-direction', '#path-level', '#path-legend']) {
    $(selector).hidden = architectureVisible;
  }
  $('#architecture-crumbs').hidden = !architectureVisible;
  $('#architecture-legend').hidden = !architectureVisible;
  $('#architecture-angle').hidden = !architectureVisible && flowMode !== 'graph';
  $('#architecture-angle').setAttribute('aria-pressed', String(graphAngle > 0));
  $('#graph-panel').hidden = !architectureVisible && flowMode !== 'graph';
  $('#flow-list').hidden = architectureVisible || flowMode !== 'list';
  $('#graph-expand').hidden = $('#graph-panel').hidden;
  if ($('#graph-panel').hidden) {
    $('#workspace').dataset.wide = 'false';
    $('#graph-expand').setAttribute('aria-pressed', 'false');
    $('#graph-expand').textContent = 'Agrandir';
  }
  document.querySelectorAll('[data-flow-mode]').forEach((control) => {
    control.setAttribute('aria-pressed', String(control.dataset.flowMode === flowMode));
  });
}

function inFolder(file, folder) {
  return !folder || file.startsWith(folder + '/');
}

function architectureModel() {
  const root = 'architecture';
  return {
    key: JSON.stringify([root, architectureFolder, architectureFile, graphAngle]), root, architecture: true,
    inclined: graphAngle > 0, angle: graphAngle, current: architectureFile || architectureFolder || null, folderHues,
    selectedFolder: architectureFile ? '' : architectureFolder, files: filePaths,
    links: dependencies,
  };
}

function openArchitecture(folder = '', file = null, pane = 'flow') {
  architectureVisible = true;
  pathContextFile = null;
  architectureFolder = folder;
  architectureFile = file;
  openPane(pane);
  render();
}

function renderArchitecture() {
  $('#flow-kind').textContent = '';
  $('#flow-heading').textContent = 'Architecture';
  $('#flow-location').textContent = '';
  const crumbs = $('#architecture-crumbs');
  crumbs.replaceChildren(button('Racine', () => openArchitecture()));
  const parts = architectureFolder ? architectureFolder.split('/') : [];
  parts.forEach((part, index) => {
    const path = parts.slice(0, index + 1).join('/');
    crumbs.append(button(part, () => openArchitecture(path)));
  });
  crumbs.lastChild?.setAttribute('aria-current', 'page');
  pathwayGraph.update(architectureModel());
}

function renderFlow() {
  const entry = entries.get(activeEntry);
  renderFlowMode(entry);
  if (architectureVisible) {
    renderArchitecture();
    return;
  }
  const node = currentNode();
  const first = nodes.get(trail[0]?.node);
  $('#flow-kind').textContent = entry?.kind || first?.kind || '';
  $('#flow-heading').textContent = entry?.label || first?.label || 'Parcours';
  $('#flow-location').textContent = entry ? formattedLocation(entry) : first ? formattedLocation(first) : '';
  if (node && flowMode === 'graph') pathwayGraph.update(graphModel());
  const route = $('#trail');
  route.replaceChildren();
  trail.forEach((step, index) => {
    const current = nodes.get(step.node);
    const note = activeEntry ? store.notes.get(noteKey(current.id, 'step')) : null;
    const status = describe(note || store.notes.get(noteKey(current.id, 'symbol')), current);
    const subtitle = [step.edge && kinds[step.edge.kind], formattedLocation(current), status].filter(Boolean).join(' · ');
    const control = itemButton(current.label, subtitle, () => {
      selectNode(index, 'inspect');
      $('#inspect [aria-pressed="true"]')?.focus({ preventScroll: true });
    }, 'step');
    if (index === cursor) control.setAttribute('aria-current', 'true');
    route.append(control);
  });

  document.querySelectorAll('[data-direction]').forEach((control) => {
    control.setAttribute('aria-pressed', String(control.dataset.direction === direction));
  });

  const box = $('#branches');
  box.replaceChildren();
  if (!node) return;
  const sorted = flowLinks(node.id);
  const primary = sorted.filter((edge) => edge.to && edge.kind !== 'contains');
  const groups = [
    ['Déclarations', sorted.filter((edge) => edge.kind === 'contains')],
    ['Écritures de propriétés', sorted.filter((edge) => edge.kind === 'write')],
    ['Appels sans cible locale', sorted.filter((edge) => !edge.to && edge.kind !== 'write')],
  ];
  box.append(...primary.map(branchButton));
  for (const [label, group] of groups) {
    if (!group.length) continue;
    const details = el('details', 'details');
    details.open = primary.length === 0 && label === 'Déclarations';
    details.append(el('summary', '', `${label} · ${group.length}`), ...group.map(branchButton));
    box.append(details);
  }
  if (!sorted.length) box.append(el('p', 'empty', 'Aucun lien indexé pour cette étape.'));
}

function showLine(line) {
  sourceLine = line;
  renderInspector();
  $('#inspect-body .code-line.active')?.scrollIntoView({ block: 'center' });
}

function colorCodeLine(text, offset, syntax, token) {
  const content = el('span', 'code-text');
  let position = 0;
  for (let index = token; index < syntax.length && syntax[index] < offset + text.length; index += 3) {
    const start = Math.max(position, syntax[index] - offset);
    const end = Math.min(text.length, syntax[index] + syntax[index + 1] - offset);
    if (end <= start) continue;
    if (start > position) content.append(text.slice(position, start));
    content.append(el('span', `tok-${syntax[index + 2]}`, text.slice(start, end)));
    position = end;
  }
  if (position < text.length || !text.length) content.append(text.slice(position) || ' ');
  return content;
}

function renderSource(body, node) {
  const edge = selectedEdge;
  const caller = edge && nodes.get(edge.from);
  const target = edge && nodes.get(edge.to);
  const atCall = edge && (!target || sourceLine !== null);
  const source = atCall ? caller : node;
  const focusLine = atCall ? sourceLine ?? edge.line : node.start;
  const file = files.get(source.file);
  const evidence = el('div', 'inspect-block evidence');
  if (edge) {
    evidence.append(el('h3', '', kinds[edge.kind]), el('p', 'location', `${edge.label} · ${formattedLocation(edge)}`));
    const args = el('ul', 'param-list');
    edge.args.forEach((argument, index) => {
      args.append(el('li', '', target?.params[index] ? `${target.params[index]} ← ${argument}` : argument));
    });
    if (args.childElementCount) evidence.append(args);
    for (const item of edge.evidence) {
      evidence.append(button(`L${item.line} · ${item.expression}`, () => showLine(item.line)));
    }
    if (target && edge.kind !== 'contains') evidence.append(button('Voir l’appel dans le source', () => showLine(edge.line)));
    if (atCall && target) evidence.append(button('Revenir au symbole', () => showLine(null)));
  } else if (node.params.length) {
    evidence.append(el('h3', '', 'Paramètres'), el('p', 'location', node.params.join(', ')));
  }
  if (evidence.childElementCount) body.append(evidence);
  const tools = el('div', 'inspect-block');
  const controls = el('div', 'code-tools');
  controls.append(button(fullFile ? 'Voir l’extrait' : 'Voir le fichier entier', () => {
    fullFile = !fullFile;
    renderInspector();
    $('#inspect-body .code-tools button').focus({ preventScroll: true });
    $('#inspect-body .code-line.active')?.scrollIntoView({ block: 'center' });
  }));
  tools.append(el('p', 'location', `${source.file}:${focusLine}`), controls);
  body.append(tools);
  const code = el('pre', 'code');
  code.tabIndex = 0;
  code.setAttribute('aria-label', source.file);
  const lines = file.text.split('\n');
  const syntax = file.syntax ?? [];
  const excerptStart = Math.max(1, atCall ? focusLine - 8 : node.start - 2);
  const excerptEnd = Math.min(lines.length, atCall ? focusLine + 16 : node.end + 1, excerptStart + 180);
  const firstLine = fullFile ? 1 : excerptStart;
  const lastLine = fullFile ? lines.length : excerptEnd;
  const content = el('code');
  let offset = 0;
  let token = 0;
  for (let number = 1; number <= lastLine; number++) {
    const raw = lines[number - 1];
    const start = offset;
    offset += raw.length + 1;
    if (number < firstLine) continue;
    while (token < syntax.length && syntax[token] + syntax[token + 1] <= start) token += 3;
    const row = el('span', `code-line${number === focusLine ? ' active' : ''}`);
    const caption = el('span', 'code-number', number);
    caption.setAttribute('aria-hidden', 'true');
    row.append(caption, colorCodeLine(raw.replace(/\r$/, ''), start, syntax, token));
    content.append(row);
  }
  code.append(content);
  body.append(code);
}

function renderReview(body, node) {
  const entry = entries.get(activeEntry);
  const key = noteKey(node.id);
  const previous = store.notes.get(key);
  const block = el('div', 'inspect-block');
  const scopes = el('div', 'segmented');
  for (const [scope, label] of [['symbol', 'Ce symbole'], ['step', 'Dans ce parcours']]) {
    const control = button(label, () => {
      reviewScope = scope;
      renderInspector();
      $('#inspect-body [aria-pressed="true"]')?.focus();
      save();
    }, '', reviewScope === scope);
    control.disabled = scope === 'step' && !entry;
    scopes.append(control);
  }
  block.append(scopes);
  if (previous && previous.fingerprint !== node.fingerprint) {
    block.append(el('p', 'review-note', 'Le code a changé depuis cette annotation.'));
  }
  const status = el('select');
  status.id = 'review-status';
  for (const [value, label] of statuses) status.add(new Option(label, value));
  status.value = previous?.status ?? 'todo';
  const note = el('textarea');
  note.id = 'review-note';
  note.value = previous?.note ?? '';
  const question = el('textarea');
  question.id = 'review-question';
  question.value = previous?.question ?? '';
  function field(label, control) {
    const element = el('label', '', label);
    element.htmlFor = control.id;
    block.append(element, control);
  }
  field('État', status);
  field('Ce que j’ai compris', note);
  field('Questions ouvertes', question);
  function update(confirmFingerprint) {
    const old = store.notes.get(key);
    store.notes.set(key, {
      node: node.id, entry: reviewScope === 'step' ? activeEntry : null, label: node.label,
      location: formattedLocation(node), status: status.value, note: note.value,
      question: question.value, updated: Date.now(),
      fingerprint: confirmFingerprint ? node.fingerprint : old?.fingerprint ?? node.fingerprint,
    });
    save('Revue enregistrée');
    renderExplorer();
    renderFlow();
  }
  status.addEventListener('change', () => {
    update(true);
    renderInspector();
    $('#review-status').focus();
  });
  note.addEventListener('input', () => update(false));
  question.addEventListener('input', () => update(false));
  if (previous && previous.fingerprint !== node.fingerprint) {
    block.append(button('Confirmer la revue sur ce code', () => {
      update(true);
      renderInspector();
      $('#review-status').focus();
    }));
  }
  body.append(block);
}

function openContextFile(file) {
  pathContextFile = file;
  openPane('inspect');
  renderInspector();
  $('#inspect-body button')?.focus({ preventScroll: true });
}

function renderInspector() {
  $('#inspect-tabs').hidden = architectureVisible || Boolean(pathContextFile);
  if (architectureVisible || pathContextFile) {
    const body = $('#inspect-body');
    const fileSelection = architectureVisible ? architectureFile : pathContextFile;
    const folderSelection = architectureVisible ? architectureFolder : '';
    const title = fileSelection || folderSelection;
    $('#inspect-kind').textContent = fileSelection ? 'Fichier' : folderSelection ? 'Dossier' : 'Vue globale';
    $('#inspector-heading').textContent = title ? title.split('/').at(-1) : project.name;
    $('#inspect-location').textContent = title;
    const block = el('div', 'inspect-block');
    body.replaceChildren(block);
    if (!title) {
      block.append(el('p', '', `${files.size} fichiers · ${dependencies.length} références internes`));
      block.append(el('p', '', 'Ouvre un dossier dans le graphe pour voir ses fichiers et ses dépendances.'));
      return;
    }
    if (pathContextFile) {
      block.append(button('Revenir au parcours', () => {
        pathContextFile = null;
        renderInspector();
        $('#inspect [data-inspect][aria-pressed="true"]').focus();
      }));
    }
    if (fileSelection) {
      block.append(button('Ouvrir le code', () => {
        inspector = 'source';
        start(files.get(fileSelection).id, null, 'inspect');
        $('[data-inspect="source"]').focus();
      }));
    }
    const matches = (file) => fileSelection ? file === fileSelection : inFolder(file, folderSelection);
    const sections = [['Dépend de', 'from', 'to', false], ['Utilisé par', 'to', 'from', false]];
    if (!fileSelection) sections.unshift(['Dans le dossier', 'from', 'to', true]);
    for (const [label, from, to, internal] of sections) {
      const links = dependencies.filter((dependency) => matches(dependency[from]) && matches(dependency[to]) === internal);
      const heading = el('h3', '', `${label} · ${links.length}`);
      block.append(heading);
      if (!links.length) {
        block.append(el('p', 'location', 'Aucune référence interne.'));
        continue;
      }
      for (const dependency of links) {
        const file = dependency[to];
        const folder = file.split('/').slice(0, -1).join('/');
        const detail = `${dependency.kind}${dependency.typeOnly ? ' de type' : ''} · ${dependency.from}:${dependency.line}`;
        block.append(itemButton(file, detail, () => {
          if (architectureVisible) openArchitecture(folder, file, 'inspect');
          else openContextFile(file);
          $('#inspect-body button').focus();
        }));
      }
    }
    body.scrollTop = 0;
    return;
  }
  const node = currentNode();
  document.querySelectorAll('[data-inspect]').forEach((control) => {
    control.setAttribute('aria-pressed', String(control.dataset.inspect === inspector));
  });
  const body = $('#inspect-body');
  body.replaceChildren();
  if (!node) return;
  $('#inspector-heading').textContent = node.label;
  $('#inspect-kind').textContent = inspector === 'source' ? node.kind : 'Revue';
  $('#inspect-location').textContent = formattedLocation(node);
  if (inspector === 'review') renderReview(body, node);
  else renderSource(body, node);
  body.scrollTop = 0;
}

function render() {
  renderExplorer();
  renderFlow();
  renderInspector();
}

function restore(session) {
  if (!session || !Array.isArray(session.trail)) return;
  const restored = [];
  for (const step of session.trail) {
    if (!nodes.has(step?.node)) break;
    const previous = restored.at(-1)?.node;
    const old = step.edge;
    const edge = old && (outgoing.get(old.from) ?? []).find((link) =>
      link.kind === old.kind && link.to === old.to && link.label === old.label);
    if (previous && old && !edge) break;
    restored.push({ node: step.node, edge });
  }
  if (!restored.length) return;
  activeEntry = entries.has(session.activeEntry) ? session.activeEntry : null;
  trail = restored;
  cursor = Math.max(0, Math.min(Number.isInteger(session.cursor) ? session.cursor : 0, trail.length - 1));
  inspector = session.inspector === 'review' ? 'review' : 'source';
  reviewScope = session.reviewScope === 'step' && activeEntry ? 'step' : 'symbol';
  direction = session.direction === 'in' ? 'in' : 'out';
  flowMode = session.flowMode === 'list' ? 'list' : 'graph';
  graphLevel = [0, 1, 2].includes(session.graphLevel) ? session.graphLevel : 0;
  pathwayGraph.restore(graphLevel);
  selectedEdge = trail[cursor].edge;
  const terminal = (outgoing.get(currentNode().id) ?? []).find((edge) => !edge.to && edge.kind === session.selectedEdge?.kind &&
    edge.label === session.selectedEdge.label && edge.line === session.selectedEdge.line);
  if (terminal) selectedEdge = terminal;
}

const pathwayGraph = window.createPytheasGraph($('#graph-panel'), {
  detail: graphDetail,
  openContext: openContextFile,
  clearContext() {
    if (!pathContextFile) return;
    pathContextFile = null;
    renderInspector();
  },
  openArchitecture(node) {
    if (node.kind === 'Dossier') openArchitecture(node.file);
    else {
      openArchitecture(architectureFolder, node.file, 'inspect');
      if (!$('#inspect-body button').getClientRects().length) return;
      $('#inspect-body button').focus({ preventScroll: true });
    }
  },
  changeLevel(level) {
    graphLevel = level;
    save();
  },
  choose(path) {
    trail = path;
    selectNode(path.length - 1);
  },
});

const themeKey = 'pytheas:color-scheme';
const themeMeta = $('meta[name="color-scheme"]');
const systemScheme = window.matchMedia('(prefers-color-scheme: dark)');
const themeToggle = $('#theme-toggle');
const systemTheme = () => systemScheme.matches ? 'dark' : 'light';
const currentTheme = () => themeMeta.content === 'light dark' ? systemTheme() : themeMeta.content;

function updateTheme(override) {
  themeMeta.content = override === 'dark' || override === 'light' ? override : 'light dark';
  const theme = currentTheme();
  themeToggle.setAttribute('aria-pressed', String(theme === 'dark'));
  $('#theme-icon').textContent = theme === 'dark' ? '☾' : '☀';
  $('#theme-label').textContent = theme === 'dark' ? 'Sombre' : 'Clair';
  pathwayGraph.setTheme(theme);
}

themeToggle.addEventListener('click', () => {
  const theme = currentTheme() === 'dark' ? 'light' : 'dark';
  const override = theme === systemTheme() ? null : theme;
  updateTheme(override);
  try {
    if (override) localStorage.setItem(themeKey, override);
    else localStorage.removeItem(themeKey);
  } catch {}
});
systemScheme.addEventListener('change', () => updateTheme(themeMeta.content));
window.addEventListener('storage', (event) => {
  if (event.key === themeKey || event.key === null) updateTheme(event.newValue);
});
updateTheme(themeMeta.content);

$('#architecture-home').addEventListener('click', () => openArchitecture());
const angleSlider = $('#graph-angle');
function setGraphAngle(degrees) {
  graphAngle = degrees;
  if (degrees > 0) lastInclinedAngle = degrees;
  angleSlider.value = degrees;
  angleSlider.setAttribute('aria-valuetext', `${degrees.toLocaleString('fr-FR')} degrés`);
  $('#graph-angle-value').textContent = `${degrees.toLocaleString('fr-FR')}°`;
  renderFlow();
}
angleSlider.addEventListener('input', () => setGraphAngle(angleSlider.valueAsNumber));
$('#architecture-angle').addEventListener('click', () => {
  setGraphAngle(graphAngle > 0 ? 0 : lastInclinedAngle);
});
$('#resume-path').addEventListener('click', () => {
  architectureVisible = false;
  openPane('flow');
  render();
  $('#flow').focus();
});
document.querySelectorAll('[data-flow-mode]').forEach((control) => {
  control.addEventListener('click', () => {
    flowMode = control.dataset.flowMode;
    renderFlow();
    save();
  });
});
$('#graph-expand').addEventListener('click', (event) => {
  const expanded = $('#workspace').dataset.wide !== 'true';
  $('#workspace').dataset.wide = String(expanded);
  event.currentTarget.setAttribute('aria-pressed', String(expanded));
  event.currentTarget.textContent = expanded ? 'Réduire' : 'Agrandir';
});
document.querySelectorAll('[data-view]').forEach((control) => {
  control.addEventListener('click', () => {
    view = control.dataset.view;
    document.querySelectorAll('[data-view]').forEach((option) => option.setAttribute('aria-pressed', String(option === control)));
    renderFilters();
    renderExplorer();
  });
});
document.querySelectorAll('button[data-pane]').forEach((control) => control.addEventListener('click', () => {
  openPane(control.dataset.pane);
  save();
}));
document.querySelectorAll('[data-direction]').forEach((control) => {
  control.addEventListener('click', () => {
    direction = control.dataset.direction;
    renderFlow();
    save();
  });
});
document.querySelectorAll('[data-inspect]').forEach((control) => {
  control.addEventListener('click', () => {
    inspector = control.dataset.inspect;
    renderInspector();
    save();
  });
});
$('#search').addEventListener('input', renderExplorer);
$('#filter').addEventListener('change', renderExplorer);
$('#zones').addEventListener('change', renderExplorer);
$('.skip').addEventListener('click', () => openPane('flow'));
$('#inventory').textContent = `${project.files.length} fichiers · ${project.entries.length} points d’entrée`;
document.title = `${project.name} — Pytheas`;
$('[data-view="entries"]').setAttribute('aria-pressed', 'true');
if (project.zones?.length) {
  $('#zones-control').hidden = false;
  $('#zones').add(new Option('Toutes les zones', ''));
  project.zones.forEach((zone, index) => $('#zones').add(new Option(zone.name, index)));
}
renderFilters();
try {
  const previous = localStorage.getItem(storageKey);
  if (previous) store = decodeReview(JSON.parse(previous), project.projectId);
} catch {
  feedback.textContent = 'La revue locale n’a pas pu être chargée.';
}
for (const kind of Array.isArray(store.session?.closedEntryKinds) ? store.session.closedEntryKinds : []) {
  if (typeof kind === 'string') closedEntryKinds.add(kind);
}
restore(store.session);
openArchitecture();

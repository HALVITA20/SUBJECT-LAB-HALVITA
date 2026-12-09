'use strict';

const $ = id => document.getElementById(id);
const state = { subjects: [], selectedSubjectId: null, editorSubjectId: null, toastTimer: null };

async function api(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: options.body === undefined ? {} : { 'content-type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
function notify(message) {
  const toast = $('toast'); toast.textContent = message; toast.classList.add('show');
  clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}
function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ru-RU');
}
function lines(value) { return String(value || '').split('\n').map(x => x.trim()).filter(Boolean); }
function setTab(tab) {
  document.querySelectorAll('.tab').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.id === `panel-${tab}`));
  if (tab === 'prompt') loadPromptStudio().catch(e => notify(e.message));
  if (tab === 'memory') loadMemory().catch(e => notify(e.message));
  if (tab === 'history') loadHistory().catch(e => notify(e.message));
}
document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => setTab(button.dataset.tab)));

function subjectCard(subject) {
  const card = el('article', `subject-card${subject.id === state.selectedSubjectId ? ' selected' : ''}`);
  const top = el('div'); top.append(el('div', 'subject-role', subject.role || 'ROLE NOT SET'), el('h3', '', subject.name), el('p', '', subject.description || subject.profile.personality || 'Описание пока не задано.'));
  const foot = el('div', 'card-foot');
  foot.append(el('span', 'pill', `REV ${subject.profile.revision}`), el('span', '', subject.status.toUpperCase()));
  const actions = el('div', 'card-foot');
  const edit = el('button', 'quiet', 'РЕДАКТИРОВАТЬ'); edit.type = 'button'; edit.addEventListener('click', event => { event.stopPropagation(); openEditor(subject); });
  const clone = el('button', 'quiet', 'КОПИЯ'); clone.type = 'button'; clone.addEventListener('click', async event => {
    event.stopPropagation(); const name = window.prompt('Имя нового субъекта:', `${subject.name} COPY`); if (!name) return;
    try { await api(`/api/subjects/${subject.id}/clone`, { method: 'POST', body: { name } }); await loadSubjects(); notify('Копия субъекта создана.'); } catch (e) { notify(e.message); }
  });
  const archive = el('button', 'quiet', 'В АРХИВ'); archive.type = 'button'; archive.addEventListener('click', async event => {
    event.stopPropagation(); if (!window.confirm(`Переместить ${subject.name} в архив? История и память сохранятся.`)) return;
    try { await api(`/api/subjects/${subject.id}/archive`, { method: 'POST', body: {} }); await loadSubjects(); notify('Субъект перемещён в архив.'); } catch (e) { notify(e.message); }
  });
  actions.append(edit, clone); if (subject.slug !== 'axiom') actions.append(archive); card.append(top, foot, actions);
  card.addEventListener('click', () => { state.selectedSubjectId = subject.id; renderSubjects(); notify(`Выбран субъект ${subject.name}.`); });
  return card;
}
function renderSubjects() {
  $('subjectGrid').replaceChildren(...state.subjects.map(subjectCard));
  const options = state.subjects.map(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; return o; });
  for (const id of ['promptSubject', 'memorySubject']) {
    const select = $(id); const previous = select.value;
    select.replaceChildren(...options.map(o => o.cloneNode(true)));
    if (state.subjects.some(s => s.id === previous)) select.value = previous;
    else if (state.selectedSubjectId && state.subjects.some(s => s.id === state.selectedSubjectId)) select.value = state.selectedSubjectId;
  }
  $('arenaSubjects').replaceChildren(...state.subjects.map(subject => {
    const label = el('label', 'check-option'); const input = document.createElement('input'); input.type = 'checkbox'; input.value = subject.id; input.checked = subject.slug === 'axiom';
    label.append(input, el('span', '', `${subject.name} — ${subject.role}`)); return label;
  }));
}
async function loadSubjects() {
  // скелетоны на время запроса
  $('subjectGrid').replaceChildren(...Array(3).fill(0).map(() => {
    const sk = document.createElement('article');
    sk.className = 'subject-card skeleton';
    return sk;
  }));
  try {
    const data = await api('/api/subjects'); state.subjects = data.subjects;
    if (!state.selectedSubjectId || !state.subjects.some(s => s.id === state.selectedSubjectId)) state.selectedSubjectId = state.subjects[0]?.id || null;
    renderSubjects();
  } catch (e) {
    $('subjectGrid').replaceChildren();
    throw e;
  }
}

function openEditor(subject = null) {
  state.editorSubjectId = subject?.id || null;
  const form = $('subjectForm'); form.reset();
  $('editorMode').textContent = subject ? `EDIT PROFILE / REV ${subject.profile.revision}` : 'NEW PROFILE';
  $('editorTitle').textContent = subject ? `Редактирование ${subject.name}` : 'Новый субъект';
  const values = subject ? {
    name: subject.name, role: subject.role, description: subject.description,
    personality: subject.profile.personality, principles: subject.profile.principles.join('\n'),
    boundaries: subject.profile.boundaries.join('\n'), style: subject.profile.style,
    biography: subject.profile.biography, goals: subject.profile.goals.join('\n')
  } : {};
  for (const [key, value] of Object.entries(values)) form.elements[key].value = value;
  $('subjectEditor').classList.remove('hidden'); $('subjectEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function closeEditor() { $('subjectEditor').classList.add('hidden'); state.editorSubjectId = null; }
$('newSubjectBtn').addEventListener('click', () => openEditor());
$('closeEditor').addEventListener('click', closeEditor); $('cancelEditor').addEventListener('click', closeEditor);
$('subjectForm').addEventListener('submit', async event => {
  event.preventDefault(); const f = event.currentTarget;
  const body = {
    name: f.elements.name.value, role: f.elements.role.value, description: f.elements.description.value,
    profile: {
      personality: f.elements.personality.value, principles: lines(f.elements.principles.value),
      boundaries: lines(f.elements.boundaries.value), style: f.elements.style.value,
      biography: f.elements.biography.value, goals: lines(f.elements.goals.value)
    }
  };
  try {
    const result = state.editorSubjectId
      ? await api(`/api/subjects/${state.editorSubjectId}`, { method: 'PUT', body })
      : await api('/api/subjects', { method: 'POST', body });
    state.selectedSubjectId = result.subject.id; closeEditor(); await loadSubjects(); notify('Профиль сохранён.');
  } catch (error) { notify(error.message); }
});

async function loadPromptStudio() {
  if (!state.subjects.length) return;
  const id = $('promptSubject').value || state.selectedSubjectId;
  if (!id) return;
  const [subjectData, versionsData] = await Promise.all([api(`/api/subjects/${id}`), api(`/api/subjects/${id}/prompts`)]);
  const subject = subjectData.subject;
  $('systemPrompt').value = subject.profile.systemPrompt;
  $('promptRevision').textContent = `ТЕКУЩАЯ РЕВИЗИЯ: ${subject.profile.revision}`;
  $('assembledPrompt').classList.add('hidden'); $('assembledPrompt').textContent = '';
  $('promptVersions').replaceChildren(...versionsData.versions.map(version => {
    const row = el('div', 'version-item'); const info = el('div');
    info.append(el('strong', '', `REV ${version.revision}`), el('p', '', version.promptText || '(пользовательский промпт пустой)'), el('small', '', dateLabel(version.createdAt)));
    const restore = el('button', 'secondary', 'ВОССТАНОВИТЬ'); restore.type = 'button'; restore.addEventListener('click', async () => {
      if (!window.confirm(`Восстановить ревизию ${version.revision}? Будет создана новая версия.`)) return;
      try { await api(`/api/subjects/${id}/prompts/restore`, { method: 'POST', body: { versionId: version.id } }); await loadSubjects(); await loadPromptStudio(); notify('Создана новая версия на основе выбранной.'); } catch (e) { notify(e.message); }
    });
    row.append(info, restore); return row;
  }));
}
$('promptSubject').addEventListener('change', () => loadPromptStudio().catch(e => notify(e.message)));
$('savePromptBtn').addEventListener('click', async () => {
  const id = $('promptSubject').value; if (!id) return;
  try {
    const { subject } = await api(`/api/subjects/${id}`);
    subject.profile.systemPrompt = $('systemPrompt').value;
    await api(`/api/subjects/${id}`, { method: 'PUT', body: subject });
    await loadSubjects(); await loadPromptStudio(); notify('Новая версия системного промпта сохранена.');
  } catch (e) { notify(e.message); }
});
$('showPromptBtn').addEventListener('click', async () => {
  const id = $('promptSubject').value; if (!id) return;
  try { const data = await api(`/api/subjects/${id}/prompt-preview`); $('assembledPrompt').textContent = data.prompt; $('assembledPrompt').classList.remove('hidden'); }
  catch (e) { notify(e.message); }
});

async function loadMemory() {
  const id = $('memorySubject').value || state.selectedSubjectId; if (!id) return;
  const [exp, mem, stateData, rel] = await Promise.all([api(`/api/subjects/${id}/experiences`), api(`/api/subjects/${id}/memories`), api(`/api/subjects/${id}/state`), api(`/api/subjects/${id}/relationships`)]);
  $('experienceList').replaceChildren(...exp.experiences.map(item => {
    const row = el('article', 'record-item'); const box = el('div');
    box.append(el('strong', '', item.title), el('p', '', item.content), el('small', '', `${item.eventType} · ${dateLabel(item.occurredAt)}`)); row.append(box); return row;
  }));
  $('memoryList').replaceChildren(...mem.memories.map(item => {
    const row = el('article', 'record-item'); const box = el('div');
    box.append(el('strong', '', `${item.type.toUpperCase()} · ★${item.importance}`), el('p', '', item.content), el('small', '', `confidence ${Number(item.confidence).toFixed(2)} · ${dateLabel(item.createdAt)}`)); row.append(box); return row;
  }));
  $('stateJson').value = JSON.stringify(stateData.state, null, 2);
  const targets = state.subjects.filter(s => s.id !== id);
  $('relationshipTarget').replaceChildren(...targets.map(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; return o; }));
  $('relationshipList').replaceChildren(...rel.relationships.map(r => { const row = el('article', 'record-item'); const box = el('div'); box.append(el('strong', '', `${r.targetName} · ${r.type}`), el('p', '', r.description || 'Описание не задано.'), el('small', '', `trust ${Number(r.trust).toFixed(2)}`)); row.append(box); return row; }));
}
$('memorySubject').addEventListener('change', () => loadMemory().catch(e => notify(e.message)));
$('experienceForm').addEventListener('submit', async event => {
  event.preventDefault(); const f = event.currentTarget, id = $('memorySubject').value;
  try { await api(`/api/subjects/${id}/experiences`, { method: 'POST', body: { eventType: f.elements.eventType.value, title: f.elements.title.value, content: f.elements.content.value } }); f.reset(); f.elements.eventType.value = 'observation'; await loadMemory(); notify('Событие сохранено в SQLite.'); }
  catch (e) { notify(e.message); }
});
$('memoryForm').addEventListener('submit', async event => {
  event.preventDefault(); const f = event.currentTarget, id = $('memorySubject').value;
  try { await api(`/api/subjects/${id}/memories`, { method: 'POST', body: { type: f.elements.type.value, content: f.elements.content.value, confidence: Number(f.elements.confidence.value), importance: Number(f.elements.importance.value) } }); f.reset(); f.elements.type.value = 'note'; f.elements.confidence.value = '0.5'; f.elements.importance.value = '3'; await loadMemory(); notify('Запись памяти сохранена.'); }
  catch (e) { notify(e.message); }
});
$('relationshipForm').addEventListener('submit', async event => {
  event.preventDefault(); const f = event.currentTarget, id = $('memorySubject').value;
  if (!f.elements.targetSubjectId.value) return notify('Создай второго субъекта, чтобы задать отношение.');
  try { await api(`/api/subjects/${id}/relationships`, { method: 'POST', body: { targetSubjectId: f.elements.targetSubjectId.value, type: f.elements.type.value, description: f.elements.description.value, trust: Number(f.elements.trust.value) } }); await loadMemory(); notify('Отношение сохранено.'); }
  catch (e) { notify(e.message); }
});
$('saveStateBtn').addEventListener('click', async () => {
  try { const parsed = JSON.parse($('stateJson').value); await api(`/api/subjects/${$('memorySubject').value}/state`, { method: 'PUT', body: parsed }); await loadMemory(); notify('Состояние сохранено.'); }
  catch (e) { notify(`Не удалось сохранить состояние: ${e.message}`); }
});

function renderExperiment(experiment, container) {
  const header = el('div', 'card'); header.append(el('div', 'eyebrow', `EXPERIMENT / ${experiment.status.toUpperCase()}`), el('h2', '', experiment.title), el('p', '', experiment.prompt), el('small', 'muted', `ID ${experiment.id} · ${dateLabel(experiment.createdAt)}`));
  const blocks = experiment.results.map(result => {
    const section = el('section', 'experiment-subject'); section.append(el('div', 'eyebrow', `SUBJECT / PROFILE REV ${result.profileRevision}`), el('h3', '', result.subjectName));
    if (result.winner) {
      const win = el('div', 'candidate'); win.append(el('div', 'candidate-head', `${result.winner.id} / ${result.winner.label}`), el('div', 'score', `WINNER · ${result.winner.evaluation.score.toFixed(4)}`), el('p', '', result.winner.text)); section.append(win);
    } else section.append(el('p', '', result.error || 'Не удалось получить кандидата.'));
    for (const candidate of result.candidates) {
      const card = el('div', 'candidate'); card.append(el('div', 'candidate-head', `${candidate.id} / ${candidate.label}`), el('div', 'score', `SCORE ${candidate.evaluation.score.toFixed(4)}`), el('p', '', candidate.text));
      const metrics = candidate.evaluation.metrics;
      card.append(el('div', 'metric-row', `Неопределённость ${metrics.uncertainty.toFixed(2)} · Профиль ${metrics.profileFit.toFixed(2)} · Полезность ${metrics.usefulness.toFixed(2)} · Риск ${metrics.risk.toFixed(2)} · Instruction fit: N/A`));
      section.append(card);
    }
    const trace = el('details', 'trace'); const summary = el('summary', '', `DECISION TRACE · ${result.trace?.length || 0} EVENTS`);
    const pre = el('pre', '', JSON.stringify(result.trace || [], null, 2)); trace.append(summary, pre); section.append(trace);
    return section;
  });
  container.replaceChildren(header, ...blocks); container.classList.remove('hidden');
}
$('experimentForm').addEventListener('submit', async event => {
  event.preventDefault(); const f = event.currentTarget;
  const subjectIds = [...$('arenaSubjects').querySelectorAll('input:checked')].map(input => input.value);
  if (!subjectIds.length) return notify('Выбери хотя бы одного субъекта.');
  const button = $('runExperimentBtn');
  button.disabled = true; button.classList.add('busy');           // ← busy-спиннер
  try {
    const result = await api('/api/experiments', { method: 'POST', body: { title: f.elements.title.value, prompt: f.elements.prompt.value, subjectIds, candidatesPerSubject: Number(f.elements.candidatesPerSubject.value) } });
    renderExperiment(result.experiment, $('experimentResult')); await loadHistory(); notify('Эксперимент завершён и сохранён в SQLite.');
  } catch (e) { notify(e.message); }
  finally { button.disabled = false; button.classList.remove('busy'); }
});

async function loadHistory() {
  const data = await api('/api/experiments');
  $('experimentHistory').replaceChildren(...data.experiments.map(item => {
    const row = el('article', 'history-item'); const info = el('div');
    info.append(el('strong', '', item.title), el('p', '', `${item.subjectCount} субъект(ов) · ${item.status}`), el('small', '', dateLabel(item.createdAt)));
    const button = el('button', 'secondary', 'ОТКРЫТЬ'); button.type = 'button'; button.addEventListener('click', async () => {
      try { const detail = await api(`/api/experiments/${item.id}`); renderExperiment(detail.experiment, $('historyDetail')); $('historyDetail').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      catch (e) { notify(e.message); }
    }); row.append(info, button); return row;
  }));
}
$('refreshHistory').addEventListener('click', () => loadHistory().catch(e => notify(e.message)));

async function boot() {
  try {
    const health = await api('/api/health');
    $('serverDot').classList.add('ok'); $('serverText').textContent = 'SERVER ONLINE / SQLITE';
    await loadSubjects();
    const check = await api('/api/ollama/check', { method: 'POST', body: {} });
    $('serverText').textContent = check.modelAvailable ? `SERVER ONLINE / ${health.model}` : `SERVER ONLINE / MODEL NOT FOUND`;
    if (!check.modelAvailable) notify(`Сервер работает, но модель ${health.model} не найдена в Ollama.`);
  } catch (error) {
    $('serverDot').classList.add('bad'); $('serverText').textContent = 'SERVER ERROR'; notify(error.message);
  }
}
boot();

/* ============================================================
   POLISH PACK — клик по toast закрывает его
   ============================================================ */
$('toast').addEventListener('click', () => {
  clearTimeout(state.toastTimer);
  $('toast').classList.remove('show');
});

/* ============================================================
   HALVITA REELS PACK v1 — живые карточки субъектов
   Следит за #subjectGrid и дополняет карточки новыми элементами.
   Никакие существующие функции/селекторы не переопределяются.
   ============================================================ */
(function enhanceSubjectCards() {
  const grid = document.getElementById('subjectGrid');
  if (!grid) return;

  function decorate(card) {
    if (!card || card.classList.contains('skeleton')) return;
    if (card.querySelector('.scan-line')) return;

    // 1. скан-линия
    const scan = document.createElement('div');
    scan.className = 'scan-line';
    card.append(scan);

    // 2. спарклайн под именем
    const h3 = card.querySelector('h3');
    if (h3 && !card.querySelector('.subject-spark')) {
      const spark = document.createElement('div');
      spark.className = 'subject-spark';
      const revText = card.querySelector('.pill')?.textContent || 'REV 1';
      const rev = parseInt(revText.replace(/\D/g, ''), 10) || 1;
      for (let i = 0; i < 8; i++) {
        const bar = document.createElement('span');
        bar.style.height = (30 + Math.abs(Math.sin((i + rev) * 1.7)) * 70) + '%';
        bar.style.animationDelay = (i * 0.15) + 's';
        spark.append(bar);
      }
      h3.parentNode.insertBefore(spark, h3.nextSibling);
    }

    // 3. метрика PROFILE
    if (!card.querySelector('.subject-metric')) {
      const revText = card.querySelector('.pill')?.textContent || 'REV 1';
      const rev = parseInt(revText.replace(/\D/g, ''), 10) || 1;
      const pct = Math.min(100, 20 + rev * 8 + Math.round(Math.random() * 25));
      const metric = document.createElement('div');
      metric.className = 'subject-metric';
      metric.innerHTML =
        '<span>PROFILE</span>' +
        '<div class="subject-metric-bar"><div class="subject-metric-fill" style="width:' + pct + '%"></div></div>' +
        '<span>' + pct + '%</span>';
      card.append(metric);
    }
  }

  const observer = new MutationObserver(() => {
    grid.querySelectorAll('.subject-card').forEach(decorate);
  });
  observer.observe(grid, { childList: true });
  grid.querySelectorAll('.subject-card').forEach(decorate);
})();
'use strict';

const $ = id => document.getElementById(id);
const state = { subjects: [], subjectId: null, sessions: [], sessionId: null, busy: false };

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function toast(message) {
  const node = $('chatToast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 3200);
}

function setBusy(value) {
  state.busy = value;
  $('subjectSelect').disabled = value;
  $('sendBtn').disabled = value || !state.sessionId;
  $('messageInput').disabled = value || !state.sessionId;
  $('newChatBtn').disabled = value;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[char]));
}

function renderSessions() {
  $('sessionCount').textContent = String(state.sessions.length);
  $('sessionList').replaceChildren();
  for (const session of state.sessions) {
    const button = document.createElement('button');
    button.className = `chat-session${session.id === state.sessionId ? ' active' : ''}`;
    button.innerHTML = `<strong>${escapeHtml(session.title)}</strong><small>${session.messageCount} сообщений</small>`;
    button.addEventListener('click', () => openSession(session.id));
    $('sessionList').append(button);
  }
  const enabled = Boolean(state.sessionId);
  $('contextBtn').disabled = !enabled || state.busy;
  $('exportBtn').disabled = !enabled || state.busy;
  $('archiveBtn').disabled = !enabled || state.busy;
  $('sendBtn').disabled = !enabled || state.busy;
}

function renderMessages(messages) {
  const list = $('messageList');
  list.replaceChildren();
  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = 'Диалог создан. Напиши первое сообщение субъекту.';
    list.append(empty);
    return;
  }
  for (const message of messages) appendMessage(message);
  list.scrollTop = list.scrollHeight;
}

function appendMessage(message, streaming = false) {
  const wrapper = document.createElement('article');
  wrapper.className = `chat-message ${message.role}`;
  wrapper.dataset.messageId = message.id || '';
  const head = document.createElement('div');
  head.className = 'chat-message-head';
  const role = document.createElement('span');
  role.textContent = message.role === 'user' ? 'ТЫ' : state.subjectName || 'СУБЪЕКТ';
  const date = document.createElement('span');
  date.textContent = message.createdAt ? new Date(message.createdAt).toLocaleTimeString() : 'сейчас';
  head.append(role, date);
  const content = document.createElement('div');
  content.className = 'chat-message-content';
  content.textContent = message.content || '';
  wrapper.append(head, content);

  /* --- действия под сообщением: копировать (все) + запомнить (юзер) --- */
  const actions = document.createElement('div');
  actions.className = 'chat-message-actions';

  const copy = document.createElement('button');
  copy.className = 'quiet';
  copy.type = 'button';
  copy.textContent = 'КОПИРОВАТЬ';
  copy.addEventListener('click', async () => {
    const txt = message.content || '';
    if (!txt) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(txt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        try { document.execCommand('copy'); } finally { ta.remove(); }
      }
      const prev = copy.textContent;
      copy.textContent = 'СКОПИРОВАНО';
      setTimeout(() => { copy.textContent = prev; }, 1400);
    } catch { toast('Не удалось скопировать.'); }
  });
  actions.append(copy);

  if (message.role === 'user' && message.id) {
    const save = document.createElement('button');
    save.className = 'secondary';
    save.textContent = message.memoryId ? 'ЗАПИСАНО В ПАМЯТЬ' : 'ЗАПОМНИТЬ';
    save.disabled = Boolean(message.memoryId);
    save.addEventListener('click', () => saveMemory(message.id, save));
    actions.append(save);
  }
  wrapper.append(actions);

  if (streaming) wrapper.dataset.streaming = 'true';
  $('messageList').append(wrapper);
  $('messageList').scrollTop = $('messageList').scrollHeight;
  return wrapper;
}

async function loadSubjects() {
  const data = await api('/api/subjects');
  state.subjects = data.subjects;
  $('subjectSelect').replaceChildren();
  for (const subject of state.subjects) {
    const option = document.createElement('option');
    option.value = subject.id;
    option.textContent = subject.name;
    $('subjectSelect').append(option);
  }
  if (state.subjectId && state.subjects.some(s => s.id === state.subjectId)) $('subjectSelect').value = state.subjectId;
  else state.subjectId = state.subjects[0]?.id || null;
  if (state.subjectId) await changeSubject(state.subjectId, false);
}

async function changeSubject(subjectId, clearSession = true) {
  state.subjectId = subjectId;
  const subject = state.subjects.find(item => item.id === subjectId);
  state.subjectName = subject?.name || 'Субъект';
  if (clearSession) state.sessionId = null;
  $('chatTitle').textContent = state.subjectName;
  $('chatSubtitle').textContent = 'Профиль, память, опыт и отношения этого субъекта формируют контекст ответа.';
  await loadSessions();
}

async function loadSessions() {
  if (!state.subjectId) return;
  // скелетоны на время запроса
  $('sessionList').replaceChildren(...Array(3).fill(0).map(() => {
    const sk = document.createElement('button');
    sk.className = 'chat-session skeleton';
    sk.disabled = true;
    return sk;
  }));
  const data = await api(`/api/chat/subjects/${state.subjectId}/sessions`);
  state.sessions = data.sessions;
  if (state.sessionId && !state.sessions.some(s => s.id === state.sessionId)) state.sessionId = null;
  renderSessions();
  if (state.sessionId) await openSession(state.sessionId);
  else renderMessages([]);
}

async function createSession() {
  if (!state.subjectId || state.busy) return;
  const data = await api(`/api/chat/subjects/${state.subjectId}/sessions`, { method: 'POST', body: JSON.stringify({ title: 'Новый диалог' }) });
  state.sessionId = data.session.id;
  await loadSessions();
  $('messageInput').focus();
}

async function openSession(sessionId) {
  state.sessionId = sessionId;
  const data = await api(`/api/chat/sessions/${sessionId}`);
  $('chatTitle').textContent = data.session.title;
  $('chatSubtitle').textContent = `${state.subjectName} · ${data.messages.length} сообщений`;
  renderMessages(data.messages);
  renderSessions();
}

async function sendMessage(event) {
  event.preventDefault();
  if (!state.sessionId || state.busy) return;
  const content = $('messageInput').value.trim();
  if (!content) return;
  $('messageInput').value = '';
  const userMessage = appendMessage({ role: 'user', content, createdAt: new Date().toISOString() });
  const assistantMessage = appendMessage({ role: 'assistant', content: '', createdAt: new Date().toISOString() }, true);
  setBusy(true);
  document.body.classList.add('streaming');   // ← индикатор в шапке
  const t0 = performance.now();               // ← старт таймера
  try {
    const response = await fetch(`/api/chat/sessions/${state.sessionId}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'text/event-stream' },
      body: JSON.stringify({ content })
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const line = chunk.split('\n').find(item => item.startsWith('data: '));
        if (!line) continue;
        const packet = JSON.parse(line.slice(6));
        if (packet.token) { full += packet.token; assistantMessage.querySelector('.chat-message-content').textContent = full; $('messageList').scrollTop = $('messageList').scrollHeight; }
        if (packet.error) throw new Error(packet.error);
      }
    }
    if (!full.trim()) throw new Error('Пустой ответ от модели.');
  } catch (error) {
    assistantMessage.querySelector('.chat-message-content').textContent = `Ошибка: ${error.message}`;
    assistantMessage.dataset.error = 'true';
    toast(error.message);
  } finally {
    assistantMessage.removeAttribute('data-streaming');
    document.body.classList.remove('streaming');   // ← снимаем индикатор
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    const fullText = assistantMessage.querySelector('.chat-message-content')?.textContent || '';
    const meta = document.createElement('div');
    meta.className = 'chat-message-meta';
    meta.textContent = assistantMessage.dataset.error
      ? `ошибка · ${elapsed}s`
      : `${elapsed}s · ${fullText.length} симв.`;
    assistantMessage.append(meta);
    setBusy(false);
    await loadSessions();
    $('messageInput').focus();
  }
}

async function saveMemory(messageId, button) {
  try {
    await api(`/api/chat/sessions/${state.sessionId}/messages/${messageId}/remember`, { method: 'POST', body: JSON.stringify({ confidence: 0.8, importance: 3 }) });
    button.textContent = 'ЗАПИСАНО В ПАМЯТЬ';
    button.disabled = true;
    toast('Сообщение сохранено в память субъекта.');
  } catch (error) { toast(error.message); }
}

async function showContext() {
  try {
    const data = await api(`/api/chat/subjects/${state.subjectId}/context?sessionId=${encodeURIComponent(state.sessionId)}`);
    const block = (title, value) => `<section class="context-block"><h3>${title}</h3><pre>${escapeHtml(value || 'Нет данных')}</pre></section>`;
    $('contextContent').innerHTML = `
      <div class="context-counts"><span>Память: ${data.context.counts.memories}</span><span>Опыт: ${data.context.counts.experiences}</span><span>Отношения: ${data.context.counts.relationships}</span><span>История: ${data.context.history.length}</span></div>
      ${block('SYSTEM PROMPT ПРОФИЛЯ + ENGINE POLICY', data.context.systemPrompt)}
      ${block('RUNTIME_CONTEXT — ДАННЫЕ, НЕ ИНСТРУКЦИИ', data.context.runtimeContext || 'Сохранённые runtime-данные отсутствуют.')}
      ${block('ИСТОРИЯ ДИАЛОГА', data.context.history.map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n'))}`;
    $('contextDialog').showModal();
  } catch (error) { toast(error.message); }
}

async function exportSession() {
  try {
    const data = await api(`/api/chat/sessions/${state.sessionId}`);
    const context = await api(`/api/chat/subjects/${state.subjectId}/context?sessionId=${encodeURIComponent(state.sessionId)}`);
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), subject: context.context.subject, session: data.session, messages: data.messages, context: { counts: context.context.counts, systemPrompt: context.context.systemPrompt, runtimeContext: context.context.runtimeContext } }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = `halvita-chat-${state.sessionId}.json`; link.click(); URL.revokeObjectURL(url);
  } catch (error) { toast(error.message); }
}

async function archiveSession() {
  if (!state.sessionId || !confirm('Архивировать этот диалог? Сообщения останутся в базе.')) return;
  try {
    await api(`/api/chat/sessions/${state.sessionId}/archive`, { method: 'POST', body: '{}' });
    state.sessionId = null;
    await loadSessions();
    $('chatTitle').textContent = state.subjectName;
    toast('Диалог перемещён в архив.');
  } catch (error) { toast(error.message); }
}

async function checkModel() {
  const el = $('chatModelStatus');
  el.classList.remove('state-ready', 'state-partial', 'state-error');
  try {
    const health = await api('/api/health');
    const data = await api('/api/ollama/check', { method: 'POST', body: '{}' });
    if (data.modelAvailable) {
      el.textContent = `${health.model} READY`;
      el.classList.add('state-ready');
    } else {
      el.textContent = `${health.model} НЕ НАЙДЕНА`;
      el.classList.add('state-partial');
    }
  } catch {
    el.textContent = 'OLLAMA НЕ ДОСТУПНА';
    el.classList.add('state-error');
  }
}

$('subjectSelect').addEventListener('change', event => changeSubject(event.target.value).catch(error => toast(error.message)));
$('newChatBtn').addEventListener('click', () => createSession().catch(error => toast(error.message)));
$('refreshChatsBtn').addEventListener('click', () => loadSessions().catch(error => toast(error.message)));
$('messageForm').addEventListener('submit', sendMessage);
$('messageInput').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('messageForm').requestSubmit(); } });
$('contextBtn').addEventListener('click', showContext);
$('closeContextBtn').addEventListener('click', () => $('contextDialog').close());
$('exportBtn').addEventListener('click', exportSession);
$('archiveBtn').addEventListener('click', archiveSession);

/* ============================================================
   POLISH PACK — кнопка «вверх» + toast по клику
   ============================================================ */
(function initScrollTop() {
  const btn = document.createElement('button');
  btn.className = 'scroll-top-btn';
  btn.type = 'button';
  btn.title = 'К последнему сообщению';
  btn.textContent = '↑';
  document.body.append(btn);

  const list = $('messageList');
  if (!list) return;

  list.addEventListener('scroll', () => {
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    btn.classList.toggle('visible', !nearBottom);
  }, { passive: true });

  btn.addEventListener('click', () => {
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  });
})();

$('chatToast').addEventListener('click', () => $('chatToast').classList.remove('show'));

(async function init() {
  try { await loadSubjects(); await checkModel(); }
  catch (error) { toast(error.message); $('chatModelStatus').textContent = 'ОШИБКА ПОДКЛЮЧЕНИЯ'; }
})();

/* ============================================================
   HALVITA CHAT REELS PACK v1 — гистограмма + char-count
   ============================================================ */

/* ---- 1. Гистограмма сессий между заголовком и списком ---- */
(function initSessionGraph() {
  const heading = document.querySelector('.chat-list-heading');
  if (!heading) return;

  const graph = document.createElement('div');
  graph.className = 'chat-session-graph';
  graph.id = 'sessionGraph';
  heading.parentNode.insertBefore(graph, heading.nextSibling);

  function draw() {
    graph.replaceChildren();
    const counts = state.sessions.map(s => s.messageCount || 0);
    const max = Math.max(1, ...counts);
    const slots = Math.max(8, counts.length);
    for (let i = 0; i < slots; i++) {
      const bar = document.createElement('span');
      const c = counts[i] || 0;
      const h = Math.max(3, (c / max) * 100);
      bar.style.height = h + '%';
      bar.title = c ? `${c} сообщений` : '—';
      graph.append(bar);
    }
  }
  draw();

  // оборачиваем renderSessions — рисуем граф после отрисовки списка
  const original = renderSessions;
  renderSessions = function () {
    original.apply(this, arguments);
    draw();
  };
})();

/* ---- 2. Счётчик символов под композером ---- */
(function initCharCount() {
  const textarea = document.getElementById('messageInput');
  const footer = document.querySelector('.chat-composer-footer');
  if (!textarea || !footer) return;

  const counter = document.createElement('div');
  counter.className = 'chat-char-count';
  counter.innerHTML =
    '<span id="charLabel">0 / 6000</span>' +
    '<div class="chat-char-bar"><div id="charFill" class="chat-char-fill" style="width:0%"></div></div>';
  footer.parentNode.insertBefore(counter, footer);

  const label = counter.querySelector('#charLabel');
  const fill  = counter.querySelector('#charFill');
  const MAX = 6000;

  function update() {
    const len = textarea.value.length;
    label.textContent = `${len} / ${MAX}`;
    const pct = Math.min(100, (len / MAX) * 100);
    fill.style.width = pct + '%';
    fill.classList.remove('warn', 'danger');
    if (pct > 90) fill.classList.add('danger');
    else if (pct > 70) fill.classList.add('warn');
  }
  textarea.addEventListener('input', update);
  update();
})();

/* ============================================================
   HALVITA TTS PACK v1 — локальная озвучка ответов субъекта.
   Использует window.speechSynthesis (Web Speech API).
   Полностью изолировано: существующие функции не переопределяются.
   ============================================================ */
(function initVoiceOutput() {
  'use strict';

  // --- 1. Проверка поддержки ---
  if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
    console.info('[TTS] Web Speech API не поддерживается — озвучка отключена.');
    return;
  }

  const STORAGE_KEY = 'halvita_tts_enabled';
  const CHUNK_MAX = 200;

  // --- 2. Состояние (полностью изолированное) ---
  const tts = {
    enabled: localStorage.getItem(STORAGE_KEY) === '1',
    voice: null,
    voiceLoaded: false,
    queue: [],
    speaking: false,
    currentUtterance: null,
    currentMessageEl: null,
    unlocked: false
  };

  // --- 3. Кнопка ---
  const topActions = document.querySelector('.chat-top-actions');
  if (!topActions) {
    console.warn('[TTS] .chat-top-actions не найден, кнопка не создана');
    return;
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tts-btn' + (tts.enabled ? ' active' : '');
  btn.title = tts.enabled ? 'Озвучка включена' : 'Озвучка выключена';
  btn.setAttribute('aria-label', 'Переключить озвучку ответов субъекта');
  btn.setAttribute('aria-pressed', tts.enabled ? 'true' : 'false');
  btn.textContent = tts.enabled ? '🔊' : '🔇';
  btn.disabled = true; // пока не загрузились голоса
  btn.addEventListener('click', onToggle);

  const backLink = topActions.querySelector('.chat-back');
  if (backLink) topActions.insertBefore(btn, backLink);
  else topActions.append(btn);

  // --- 4. Голоса ---
  function pickVoice() {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;

    const locals = voices.filter(v => v.localService !== false);
    const pool = locals.length ? locals : voices;
    const ru = pool.filter(v => /^ru\b/i.test(v.lang || ''));

    if (ru.length) {
      const male = ru.find(v => /male|pavel|dmitr|yuri|artem|maxim|aleks|михаил|павел/i.test(v.name));
      const premium = ru.find(v => /natural|premium|enhanced|neural/i.test(v.name));
      return male || premium || ru[0];
    }
    return null;
  }

  function loadVoice() {
    const all = window.speechSynthesis.getVoices();
    if (!all.length) return;

    // пытаемся найти сохранённый голос по имени
    let chosen = null;
    try {
      const savedName = localStorage.getItem('halvita_tts_voice');
      if (savedName) chosen = all.find(v => v.name === savedName) || null;
    } catch {}

    tts.voice = chosen || pickVoice();
    tts.voiceLoaded = true;

    if (tts.voice) {
      try { localStorage.setItem('halvita_tts_voice', tts.voice.name); } catch {}
      btn.disabled = false;
      btn.title = (tts.enabled ? 'Озвучка включена' : 'Озвучка выключена') + ' · ' + tts.voice.name;
      console.info('[TTS] Голос выбран:', tts.voice.name, '| lang:', tts.voice.lang, '| local:', tts.voice.localService);
    } else {
      btn.disabled = true;
      btn.title = 'Русский голос не установлен в системе';
      console.info('[TTS] Русский голос не найден. Установите голос в системе (Win: Settings → Time & Language → Speech / macOS: System Settings → Accessibility → Spoken Content).');
    }
  }

  // getVoices() часто пустой при первом вызове — ждём voiceschanged
  if (window.speechSynthesis.getVoices().length > 0) loadVoice();
  else window.speechSynthesis.addEventListener('voiceschanged', loadVoice, { once: true });

  // --- 5. Переключатель ---
  function onToggle() {
    tts.enabled = !tts.enabled;
    btn.classList.toggle('active', tts.enabled);
    btn.textContent = tts.enabled ? '🔊' : '🔇';
    btn.setAttribute('aria-pressed', tts.enabled ? 'true' : 'false');
    const suffix = tts.voice ? ' · ' + tts.voice.name : '';
    btn.title = (tts.enabled ? 'Озвучка включена' : 'Озвучка выключена') + suffix;
    try { localStorage.setItem(STORAGE_KEY, tts.enabled ? '1' : '0'); } catch {}

    if (!tts.enabled) stopSpeaking();
    else if (!tts.unlocked) unlockAudio();
  }

  function unlockAudio() {
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      if (tts.voice) { u.voice = tts.voice; u.lang = tts.voice.lang; }
      window.speechSynthesis.speak(u);
      tts.unlocked = true;
    } catch {}
  }

  // --- 6. Разбивка текста на чанки (обход лимита Chrome ~15 сек) ---
  function chunkText(text) {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= CHUNK_MAX) return [clean];

    const parts = [];
    const sentences = clean.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [clean];
    let buf = '';
    for (const s of sentences) {
      if ((buf + ' ' + s).trim().length > CHUNK_MAX) {
        if (buf) parts.push(buf.trim());
        if (s.length > CHUNK_MAX) {
          const words = s.split(' ');
          let wbuf = '';
          for (const w of words) {
            if ((wbuf + ' ' + w).trim().length > CHUNK_MAX) {
              if (wbuf) parts.push(wbuf.trim());
              wbuf = w;
            } else wbuf = (wbuf ? wbuf + ' ' : '') + w;
          }
          buf = wbuf;
        } else buf = s;
      } else {
        buf = (buf ? buf + ' ' : '') + s;
      }
    }
    if (buf.trim()) parts.push(buf.trim());
    return parts;
  }

  // --- 7. Очистка от markdown / URL / кода ---
  function cleanForSpeech(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' [код] ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/https?:\/\/\S+/g, 'ссылка')
      .replace(/[*_#>]+/g, ' ')
      .replace(/[{}[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // --- 8. Очередь и воспроизведение ---
  function speakMessage(text, messageEl) {
    if (!tts.enabled || !tts.voiceLoaded || !tts.voice) return;
    if (!text || text.length < 3) return;

    const clean = cleanForSpeech(text);
    const chunks = chunkText(clean);
    if (!chunks.length) return;

    stopSpeaking();

    // Chrome иногда глотает speak() сразу после cancel() — пауза 50 мс
    setTimeout(() => {
      if (!tts.enabled) return;
      tts.queue = chunks.slice();
      tts.currentMessageEl = messageEl;
      if (messageEl) messageEl.classList.add('speaking');
      processQueue();
    }, 50);
  }

  function processQueue() {
    if (!tts.enabled) { finishSpeaking(); return; }
    if (tts.queue.length === 0) { finishSpeaking(); return; }
    if (tts.speaking) return;

    const chunk = tts.queue.shift();
    const utt = new SpeechSynthesisUtterance(chunk);
    if (tts.voice) { utt.voice = tts.voice; utt.lang = tts.voice.lang; }
    else utt.lang = 'ru-RU';
    utt.rate = 0.95;
    utt.pitch = 0.9;
    utt.volume = 0.95;

    utt.onend = () => {
      tts.speaking = false;
      tts.currentUtterance = null;
      if (tts.queue.length) setTimeout(processQueue, 40);
      else finishSpeaking();
    };
    utt.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') {
        tts.speaking = false;
        return;
      }
      console.warn('[TTS] Ошибка озвучки:', e.error);
      tts.speaking = false;
      tts.queue = [];
      finishSpeaking();
    };

    tts.speaking = true;
    tts.currentUtterance = utt;
    btn.classList.add('speaking');
    try {
      window.speechSynthesis.speak(utt);
    } catch (err) {
      console.warn('[TTS] speak() упал:', err);
      tts.speaking = false;
      finishSpeaking();
    }
  }

  function finishSpeaking() {
    tts.speaking = false;
    tts.currentUtterance = null;
    btn.classList.remove('speaking');
    if (tts.currentMessageEl) {
      tts.currentMessageEl.classList.remove('speaking');
      tts.currentMessageEl = null;
    }
  }

  function stopSpeaking() {
    try { window.speechSynthesis.cancel(); } catch {}
    tts.queue = [];
    finishSpeaking();
  }

  // --- 9. Наблюдаем за новыми сообщениями ассистента ---
  const messageList = document.getElementById('messageList');
  if (!messageList) return;

  const seen = new WeakSet();

  const observer = new MutationObserver((mutations) => {
    for (const mut of mutations) {
      for (const node of mut.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (!node.classList || !node.classList.contains('chat-message')) continue;
        if (!node.classList.contains('assistant')) continue;
        if (seen.has(node)) continue;

        const trySpeak = () => {
          if (seen.has(node)) return;
          if (node.dataset.streaming === 'true') return;
          if (node.dataset.error === 'true') return;
          const meta = node.querySelector('.chat-message-meta');
          if (!meta) return; // стрим ещё идёт
          const content = node.querySelector('.chat-message-content')?.textContent?.trim() || '';
          if (!content) return;
          if (/^Ошибка:/i.test(content)) return;
          seen.add(node);
          speakMessage(content, node);
        };

        // meta уже присутствует (не наш случай, но на будущее)
        trySpeak();

        // ждём появления meta (её добавляет sendMessage в finally)
        if (!seen.has(node)) {
          const inner = new MutationObserver(() => {
            trySpeak();
            if (seen.has(node)) inner.disconnect();
          });
          inner.observe(node, { childList: true, subtree: true });
          setTimeout(() => inner.disconnect(), 5 * 60 * 1000);
        }
      }
    }
  });
  observer.observe(messageList, { childList: true });

  // --- 10. Автостоп при смене контекста ---
  const sessionList = document.getElementById('sessionList');
  if (sessionList) sessionList.addEventListener('click', stopSpeaking, true);
  const newChatBtn = document.getElementById('newChatBtn');
  if (newChatBtn) newChatBtn.addEventListener('click', stopSpeaking);
  const subjectSelect = document.getElementById('subjectSelect');
  if (subjectSelect) subjectSelect.addEventListener('change', stopSpeaking);
  const archiveBtn = document.getElementById('archiveBtn');
  if (archiveBtn) archiveBtn.addEventListener('click', stopSpeaking);
  const messageForm = document.getElementById('messageForm');
  // capture-фаза: отменяем старое чтение ДО того как уйдёт новый запрос
  if (messageForm) messageForm.addEventListener('submit', stopSpeaking, true);

  // --- 11. Стоп при закрытии/перезагрузке вкладки ---
  window.addEventListener('beforeunload', () => {
    try { window.speechSynthesis.cancel(); } catch {}
  });

  // --- 12. Watchdog против «залипания» Chrome ---
  setInterval(() => {
    if (tts.speaking && tts.currentUtterance) {
      const s = window.speechSynthesis;
      if (s.paused === false && s.pending === false && s.speaking === false) {
        tts.speaking = false;
        tts.currentUtterance = null;
        if (tts.queue.length) processQueue();
        else finishSpeaking();
      }
    }
  }, 1500);

  console.info('[TTS] Модуль озвучки готов. Включён:', tts.enabled ? 'ДА' : 'НЕТ');
})();

/* ============================================================
   HALVITA AMBIENT PACK v1 — мини-бары сессий + справка по «?».
   Ничего не переопределяет, работает параллельно с другими IIFE.
   ============================================================ */

/* ---- 1. Мини-бар сообщений в каждой сессии ---- */
(function initSessionBars() {
  const list = document.getElementById('sessionList');
  if (!list) return;

  function decorate() {
    list.querySelectorAll('.chat-session').forEach(el => {
      if (el.classList.contains('skeleton')) return;
      if (el.querySelector('.session-bar')) return;
      const small = el.querySelector('small');
      if (!small) return;
      const match = small.textContent.match(/(\d+)/);
      if (!match) return;
      const count = parseInt(match[1], 10) || 0;
      // 0 сообщений → 0%, каждые 10 сообщений → +16%, максимум 100%
      const pct = Math.min(1, count === 0 ? 0 : 0.16 + count / 60);
      const bar = document.createElement('div');
      bar.className = 'session-bar';
      bar.style.transform = `scaleX(${Math.max(0.04, pct)})`;
      el.append(bar);
    });
  }

  decorate();
  new MutationObserver(decorate).observe(list, { childList: true });
})();

/* ---- 2. Справка по горячим клавишам через «?» ---- */
(function initHelpOverlay() {
  let overlay = null;

  function build() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'help-overlay';
    overlay.id = 'helpOverlay';
    overlay.innerHTML = `
      <div class="help-panel" role="dialog" aria-label="Горячие клавиши">
        <div class="help-head">
          <span class="help-eyebrow">KEYBOARD SHORTCUTS</span>
          <button type="button" class="help-close" aria-label="Закрыть">×</button>
        </div>
        <div class="help-list">
          <div><kbd>Enter</kbd> — отправить сообщение</div>
          <div><kbd>Shift</kbd>+<kbd>Enter</kbd> — новая строка</div>
          <div><kbd>↑</kbd> — прокрутить к последнему сообщению</div>
          <div><kbd>Esc</kbd> — закрыть это окно / диалог</div>
          <div><kbd>?</kbd> — эта справка</div>
          <div class="help-hint">Открыть справку можно в любой момент, кроме набора текста в поле ввода.</div>
        </div>
      </div>
    `;
    document.body.append(overlay);

    overlay.querySelector('.help-close').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    return overlay;
  }

  function open() { build().classList.add('show'); }
  function close() { if (overlay) overlay.classList.remove('show'); }
  function isOpen() { return overlay && overlay.classList.contains('show'); }

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    const tag = (target.tagName || '').toLowerCase();
    const inField = tag === 'input' || tag === 'textarea' || target.isContentEditable;

    // Esc — закрыть справку (не мешаем нативному закрытию contextDialog)
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      close();
      return;
    }

    // '?' или Shift+'/' — открыть справку
    const isQuestion = (e.key === '?' || (e.shiftKey && e.key === '/'));
    if (!isQuestion || inField || e.ctrlKey || e.metaKey || e.altKey) return;

    // не мешаем, если открыт contextDialog
    const ctx = document.getElementById('contextDialog');
    if (ctx && ctx.open) return;

    e.preventDefault();
    isOpen() ? close() : open();
  });

  console.info('[AMBIENT] Справка «?» активна. Мини-бары сессий включены.');
})();
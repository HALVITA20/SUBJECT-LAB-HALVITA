'use strict';

/* MIRROR VORTEX CORE v1
 * Read-only observer for verified AXIOM runtime events.
 * No eval, shell execution, SQL endpoint, file access or destructive commands.
 */
(() => {
  const $ = id => document.getElementById(id);
  const state = {
    cursor: 0,
    events: [],
    selectedSeq: null,
    paused: false,
    filter: 'all',
    commandHistory: [],
    historyIndex: 0,
    connected: false,
    polling: false
  };

  const COMMANDS = ['help', 'status', 'events', 'inspect', 'filter', 'pause', 'resume', 'clear'];
  const FILTERS = ['all', 'system', 'chat', 'ollama', 'error'];
  const MAX_RENDERED_EVENTS = 300;

  function setOutput(message) {
    $('mvCommandOutput').textContent = String(message || '');
  }

  async function getJson(url) {
    const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function setConnection(connected, message) {
    state.connected = connected;
    $('mvConnection').textContent = message || (connected ? 'ONLINE' : 'OFFLINE');
    $('mvConnection').parentElement.classList.toggle('connected', connected);
    $('mvConnection').parentElement.classList.toggle('disconnected', !connected);
    $('mvNodeState').textContent = connected ? 'ONLINE' : 'OFFLINE';
  }

  function formatUptime(totalSeconds) {
    const seconds = Math.max(0, Number(totalSeconds) || 0);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = Math.floor(seconds % 60);
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m ${remainder}s`;
  }

  async function refreshStatus() {
    try {
      const status = await getJson('/api/mirror/status');
      setConnection(status.state === 'online', status.state === 'online' ? 'ONLINE' : 'OFFLINE');
      $('mvModel').textContent = status.model || '—';
      $('mvSessions').textContent = String(status.activeSessions ?? '—');
      $('mvUptime').textContent = formatUptime(status.uptimeSeconds);
      $('mvEventCount').textContent = String(status.traceEvents ?? state.events.length);
      $('mvJournalState').textContent = status.access === 'local-read-only' ? 'LOCAL / READ-ONLY' : 'LOCAL';
    } catch (error) {
      setConnection(false, 'NO LINK');
      $('mvModel').textContent = 'НЕТ ДАННЫХ';
      $('mvJournalState').textContent = 'ЖУРНАЛ НЕДОСТУПЕН';
      setOutput(`Связь с локальным журналом потеряна: ${error.message}`);
    }
  }

  function eventMatches(event) {
    if (state.filter === 'all') return true;
    if (state.filter === 'error') return event.severity === 'error';
    return String(event.eventType || '').startsWith(`${state.filter}.`);
  }

  function timeLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '--:--:--';
    return date.toLocaleTimeString('ru-RU', { hour12: false });
  }

  function renderInspector(event) {
    if (!event) {
      $('mvSelectedId').textContent = 'НЕ ВЫБРАНО';
      $('mvInspector').textContent = 'Выбери событие в потоке, чтобы увидеть его технические метаданные.';
      return;
    }
    $('mvSelectedId').textContent = `SEQ ${event.seq}`;
    const safeView = {
      id: event.id,
      seq: event.seq,
      type: event.eventType,
      severity: event.severity,
      createdAt: event.createdAt,
      subjectId: event.subjectId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      summary: event.summary,
      details: event.details || {}
    };
    $('mvInspector').textContent = JSON.stringify(safeView, null, 2);
  }

  function selectEvent(event) {
    state.selectedSeq = event.seq;
    renderInspector(event);
    renderFeed();
  }

  function renderFeed() {
    const feed = $('mvFeed');
    const filtered = state.events.filter(eventMatches);
    feed.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('li');
      empty.className = 'mv-empty';
      empty.textContent = state.paused
        ? 'Поток приостановлен. Нажми RESUME для продолжения.'
        : 'Подходящих событий пока нет. Журнал не генерирует демонстрационные сообщения.';
      feed.append(empty);
      return;
    }

    for (const event of filtered) {
      const item = document.createElement('li');
      item.className = `mv-event severity-${event.severity || 'info'}`;
      item.dataset.seq = String(event.seq);
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.setAttribute('aria-selected', String(event.seq === state.selectedSeq));

      const time = document.createElement('span');
      time.className = 'mv-event-time';
      time.textContent = timeLabel(event.createdAt);

      const body = document.createElement('span');
      body.className = 'mv-event-body';
      const type = document.createElement('span');
      type.className = 'mv-event-type';
      type.textContent = String(event.eventType || 'unknown').toUpperCase();
      const seq = document.createElement('span');
      seq.className = 'mv-event-seq';
      seq.textContent = `#${event.seq}`;
      type.append(seq);
      const summary = document.createElement('span');
      summary.className = 'mv-event-summary';
      summary.textContent = event.summary || '';
      body.append(type, summary);
      item.append(time, body);
      item.addEventListener('click', () => selectEvent(event));
      item.addEventListener('keydown', keyboardEvent => {
        if (keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ') {
          keyboardEvent.preventDefault();
          selectEvent(event);
        }
      });
      feed.append(item);
    }
  }

  function appendEvents(events) {
    if (!Array.isArray(events) || !events.length) return;
    for (const event of events) {
      if (!Number.isSafeInteger(Number(event.seq))) continue;
      if (state.events.some(existing => existing.seq === event.seq)) continue;
      state.events.push(event);
      if (event.seq > state.cursor) state.cursor = event.seq;
    }
    state.events.sort((a, b) => a.seq - b.seq);
    if (state.events.length > MAX_RENDERED_EVENTS) {
      state.events.splice(0, state.events.length - MAX_RENDERED_EVENTS);
    }
    renderFeed();
  }

  async function loadInitialEvents() {
    const data = await getJson('/api/mirror/events?limit=80');
    state.cursor = Number(data.nextCursor) || 0;
    state.events = Array.isArray(data.events) ? data.events.slice(-MAX_RENDERED_EVENTS) : [];
    $('mvEventCount').textContent = String(data.total ?? state.events.length);
    renderFeed();
    const latest = state.events[state.events.length - 1];
    if (latest) renderInspector(latest);
  }

  async function pollEvents() {
    if (state.paused || state.polling || document.hidden) return;
    state.polling = true;
    try {
      const data = await getJson(`/api/mirror/events?after=${encodeURIComponent(state.cursor)}&limit=100`);
      if (Array.isArray(data.events) && data.events.length) appendEvents(data.events);
      $('mvEventCount').textContent = String(data.total ?? state.events.length);
      setConnection(true, 'ONLINE');
    } catch (error) {
      setConnection(false, 'NO LINK');
      setOutput(`Ошибка чтения потока: ${error.message}`);
    } finally {
      state.polling = false;
    }
  }

  function helpText() {
    return [
      'ДОСТУПНЫЕ КОМАНДЫ MIRROR CORE',
      'help              — список команд',
      'status            — фактический статус локального узла',
      'events [1..80]    — последние события в терминале',
      'inspect [SEQ]     — подробности выбранного события',
      'filter <all|system|chat|ollama|error> — фильтр ленты',
      'pause / resume    — остановить или продолжить обновление ленты',
      'clear             — очистить только экран, не журнал SQLite',
      '',
      'Режим: READ-ONLY. Команды ОС, SQL, eval и изменение данных не поддерживаются.'
    ].join('\n');
  }

  async function commandStatus() {
    const status = await getJson('/api/mirror/status');
    setOutput([
      `NODE: ${status.state}`,
      `MODEL: ${status.model}`,
      `ACTIVE SUBJECTS: ${status.subjects}`,
      `ACTIVE SESSIONS: ${status.activeSessions}`,
      `TRACE EVENTS: ${status.traceEvents}`,
      `UPTIME: ${formatUptime(status.uptimeSeconds)}`,
      `ACCESS: ${status.access}`
    ].join('\n'));
  }

  async function commandEvents(rawCount) {
    const parsed = rawCount ? Number(rawCount) : 12;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 80) {
      setOutput('Формат: events [1..80]');
      return;
    }
    const data = await getJson(`/api/mirror/events?limit=${parsed}`);
    if (!data.events.length) {
      setOutput('Журнал пока пуст.');
      return;
    }
    setOutput(data.events.map(event => `#${event.seq} ${timeLabel(event.createdAt)} ${event.eventType} — ${event.summary}`).join('\n'));
  }

  function commandInspect(rawSeq) {
    const seq = rawSeq ? Number(rawSeq) : state.selectedSeq;
    if (!Number.isSafeInteger(seq) || seq < 1) {
      setOutput('Сначала выбери событие или укажи его номер: inspect 12');
      return;
    }
    const event = state.events.find(item => item.seq === seq);
    if (!event) {
      setOutput(`Событие #${seq} отсутствует в текущем буфере. Используй events, чтобы посмотреть последние записи.`);
      return;
    }
    selectEvent(event);
    setOutput(`Открыто событие #${seq} (${event.eventType}). Содержимое сообщений и промптов в журнал не записывается.`);
  }

  async function runCommand(raw) {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    const command = (parts.shift() || '').toLowerCase();
    const argument = parts[0] || '';
    if (!command) return;
    if (!COMMANDS.includes(command)) {
      setOutput(`Команда «${command}» не входит в read-only whitelist. Серверное действие не выполнялось.`);
      return;
    }

    try {
      switch (command) {
        case 'help': setOutput(helpText()); break;
        case 'status': await commandStatus(); break;
        case 'events': await commandEvents(argument); break;
        case 'inspect': commandInspect(argument); break;
        case 'filter': {
          if (!FILTERS.includes(argument)) {
            setOutput('Формат: filter all|system|chat|ollama|error');
            break;
          }
          state.filter = argument;
          $('mvFilter').value = argument;
          renderFeed();
          setOutput(`Фильтр установлен: ${argument.toUpperCase()}`);
          break;
        }
        case 'pause':
          state.paused = true;
          $('mvPauseBtn').textContent = 'ПРОДОЛЖИТЬ';
          $('mvJournalState').textContent = 'PAUSED / READ-ONLY';
          renderFeed();
          setOutput('Обновление ленты приостановлено. Журнал SQLite продолжает принимать события.');
          break;
        case 'resume':
          state.paused = false;
          $('mvPauseBtn').textContent = 'ПАУЗА';
          $('mvJournalState').textContent = 'LIVE / READ-ONLY';
          await pollEvents();
          renderFeed();
          setOutput('Обновление ленты возобновлено.');
          break;
        case 'clear':
          state.events = [];
          state.selectedSeq = null;
          renderFeed();
          renderInspector(null);
          setOutput('Экран очищен. Записи в SQLite не изменялись и не удалялись.');
          break;
        default: setOutput('Команда не реализована.');
      }
    } catch (error) {
      setOutput(`Команда завершилась ошибкой: ${error.message}`);
    }
  }

  $('mvCommandForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('mvCommandInput');
    const value = input.value.trim();
    if (!value) return;
    state.commandHistory.push(value);
    if (state.commandHistory.length > 80) state.commandHistory.shift();
    state.historyIndex = state.commandHistory.length;
    input.value = '';
    await runCommand(value);
  });

  $('mvCommandInput').addEventListener('keydown', event => {
    const input = $('mvCommandInput');
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      state.historyIndex = Math.max(0, state.historyIndex - 1);
      input.value = state.commandHistory[state.historyIndex] || '';
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      state.historyIndex = Math.min(state.commandHistory.length, state.historyIndex + 1);
      input.value = state.commandHistory[state.historyIndex] || '';
    } else if (event.key === 'Tab') {
      event.preventDefault();
      const typed = input.value.trim().toLowerCase();
      const matches = COMMANDS.filter(command => command.startsWith(typed));
      if (matches.length === 1) input.value = `${matches[0]} `;
      else if (matches.length > 1) setOutput(`Совпадения: ${matches.join(', ')}`);
    }
  });

  $('mvPauseBtn').addEventListener('click', () => {
    runCommand(state.paused ? 'resume' : 'pause');
  });
  $('mvClearBtn').addEventListener('click', () => runCommand('clear'));
  $('mvFilter').addEventListener('change', event => {
    state.filter = event.target.value;
    renderFeed();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.paused) pollEvents();
  });

  async function init() {
    setOutput('Инициализация MIRROR CORE. Проверяется локальный журнал AXIOM…');
    await refreshStatus();
    try {
      await loadInitialEvents();
      setOutput('MIRROR CORE подключён. Только проверяемые события. Введите help.');
    } catch (error) {
      setConnection(false, 'NO LINK');
      setOutput(`Не удалось загрузить журнал: ${error.message}`);
    }
    window.setInterval(refreshStatus, 6000);
    window.setInterval(pollEvents, 1800);
  }

  init();
})();

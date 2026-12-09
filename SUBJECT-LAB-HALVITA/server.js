'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase, seedDefaultSubject } = require('./src/database');
const subjectService = require('./src/subject-service');
const experimentService = require('./src/experiment-service');
const { checkOllama } = require('./src/ollama');
const { buildSystemPrompt } = require('./src/prompt-builder');
const { text } = require('./src/validation');
const { ensureChatSchema } = require('./src/chat-schema');
const chatService = require('./src/chat-service');
const { chatOllamaStream } = require('./src/ollama-chat');
const { ensureMirrorTraceSchema } = require('./src/mirror-trace-schema');
const mirrorTrace = require('./src/mirror-trace');
const entryGate = require('./src/entry-gate');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'axiom.config.json');
const DEFAULT_CONFIG = {
  server: { host: '127.0.0.1', port: 3002, maxBodyBytes: 65536 },
  database: { file: 'data/axiom.sqlite' },
  model: { name: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434', timeoutMs: 120000, numPredict: 260 },
  experiment: { maxSubjects: 20, defaultCandidates: 3 },
  chat: { temperature: 0.7, numPredict: 500, historyLimit: 20, memoryLimit: 12, experienceLimit: 8 }
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
  catch (error) { throw new Error(`Конфигурация ${CONFIG_PATH} повреждена. Файл не перезаписан. Исправь JSON или восстанови резервную копию. ${error.message}`); }
  const config = {
    server: { ...DEFAULT_CONFIG.server, ...(parsed.server || {}) },
    database: { ...DEFAULT_CONFIG.database, ...(parsed.database || {}) },
    model: { ...DEFAULT_CONFIG.model, ...(parsed.model || {}) },
    experiment: { ...DEFAULT_CONFIG.experiment, ...(parsed.experiment || {}) },
    chat: { ...DEFAULT_CONFIG.chat, ...(parsed.chat || {}) }
  };
  if (!Number.isInteger(config.server.port) || config.server.port < 1024 || config.server.port > 65535) throw new Error('Порт должен быть целым числом от 1024 до 65535.');
  if (!['127.0.0.1', 'localhost'].includes(config.server.host)) throw new Error('AXIOM-NODE 2.0 alpha разрешает только локальный host 127.0.0.1 или localhost.');
  const modelUrl = new URL(config.model.baseUrl);
  if (!['127.0.0.1', 'localhost', '::1'].includes(modelUrl.hostname)) throw new Error('Ollama должна быть доступна только через локальный адрес.');
  if (!/^[-\w.:/]+$/.test(config.model.name)) throw new Error('Некорректное имя модели Ollama.');
  return config;
}

const CONFIG = loadConfig();
const DB_PATH = path.resolve(ROOT, CONFIG.database.file);
const db = openDatabase(DB_PATH);
seedDefaultSubject(db);
ensureChatSchema(db);
ensureMirrorTraceSchema(db);
entryGate.ensureConsentSchema(db);
const SERVER_STARTED_AT = Date.now();
const HOST = CONFIG.server.host;
const PORT = CONFIG.server.port;
const PUBLIC = path.join(ROOT, 'public');

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

function localHost(hostHeader) {
  const host = String(hostHeader || '').toLowerCase().split(':')[0].replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function checkBrowserOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) && Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)) === PORT;
  } catch { return false; }
}

function securityHeaders(res) {
  res.setHeader('content-security-policy', "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('x-content-type-options', 'nosniff');
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > CONFIG.server.maxBodyBytes) throw Object.assign(new Error('Тело запроса слишком большое.'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error('Некорректный JSON.'), { status: 400 }); }
}

function getCookie(req, name) {
  const header = String(req.headers.cookie || '');
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}

function appendSetCookie(res, cookie) {
  const current = res.getHeader('Set-Cookie');
  const values = current ? (Array.isArray(current) ? current : [current]) : [];
  values.push(cookie);
  res.setHeader('Set-Cookie', values);
}

function sendEntryPage(req, res, requestedPath) {
  let nonce = getCookie(req, 'axiom_entry_nonce');
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(nonce)) nonce = require('node:crypto').randomBytes(32).toString('base64url');
  appendSetCookie(res, `axiom_entry_nonce=${encodeURIComponent(nonce)}; Path=/api/entry; HttpOnly; SameSite=Strict; Max-Age=3600`);
  const nextPath = requestedPath === '/chat' || requestedPath === '/chat/' || requestedPath === '/chat.html' ? '/chat' : '/';
  const filePath = path.join(PUBLIC, 'entry.html');
  fs.readFile(filePath, 'utf8', (error, html) => {
    if (error) return json(res, 500, { error: 'Не удалось прочитать экран входа.' });
    const body = html.replace('data-next="/"', `data-next="${nextPath}"`);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store, max-age=0',
      'pragma': 'no-cache',
      'vary': 'Cookie'
    });
    if (req.method === 'HEAD') return res.end();
    res.end(body);
  });
}

function sendStatic(res, pathname) {
  const files = {
    '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/styles.css': 'styles.css',
    '/chat': 'chat.html', '/chat/': 'chat.html', '/chat.html': 'chat.html', '/chat.js': 'chat.js', '/chat.css': 'chat.css',
    '/mirror-vortex.js': 'mirror-vortex.js', '/mirror-vortex.css': 'mirror-vortex.css',
    '/home-matrix.js': 'home-matrix.js',
    '/entry': 'entry.html', '/entry.html': 'entry.html',
    '/entry.css': 'entry.css', '/entry.js': 'entry.js', '/entry-guard.js': 'entry-guard.js'
  };
  const file = files[pathname];
  if (!file) return json(res, 404, { error: 'Страница не найдена.' });
  const filePath = path.join(PUBLIC, file);
  fs.readFile(filePath, (error, content) => {
    if (error) return json(res, 500, { error: 'Не удалось прочитать файл интерфейса.' });
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    let body = content;
    if (file.endsWith('.html') && file !== 'entry.html') {
      const html = content.toString('utf8');
      const guardScript = '<script src="/entry-guard.js" defer></script>';
      body = html.includes('</body>') ? html.replace('</body>', `  ${guardScript}\n</body>`) : `${html}\n${guardScript}`;
    }
    res.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-cache' });
    res.end(body);
  });
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method;

  // The entry challenge is deliberately separate from application access.
  // It records acknowledgement, not identity or authentication of a person.
  if (method === 'POST' && pathname === '/api/entry/challenge') {
    const body = await readBody(req);
    const result = entryGate.issueChallenge(getCookie(req, 'axiom_entry_nonce'), body.acknowledgements);
    if (!result.ok) return json(res, result.status, result);
    return json(res, 200, result);
  }
  if (method === 'POST' && pathname === '/api/entry/verify') {
    const body = await readBody(req);
    const result = entryGate.verifyChallenge(getCookie(req, 'axiom_entry_nonce'), body.challengeId, body.code);
    if (!result.ok) return json(res, result.status, result);
    try {
      entryGate.recordConsent(db, result);
    } catch (error) {
      console.error(`[ENTRY] Не удалось записать подтверждение: ${error.message}`);
      return json(res, 500, { error: 'CONSENT_RECORD_FAILED', message: 'The acknowledgement could not be recorded. Reload the entry screen and try again.' });
    }
    appendSetCookie(res, `axiom_entry_session=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${result.expiresInSeconds}`);
    appendSetCookie(res, 'axiom_entry_nonce=; Path=/api/entry; HttpOnly; SameSite=Strict; Max-Age=0');
    return json(res, 200, {
      ok: true,
      accepted: true,
      policyVersion: result.policyVersion,
      acceptedAt: result.acceptedAt,
      expiresInSeconds: result.expiresInSeconds
    });
  }

  const hasEntryConsent = Boolean(entryGate.validateSessionToken(getCookie(req, 'axiom_entry_session')));
  const entryPagePaths = new Set(['/', '/index.html', '/chat', '/chat/', '/chat.html', '/entry', '/entry.html']);
  const protectedStaticPaths = new Set(['/styles.css', '/app.js', '/chat.js', '/chat.css', '/mirror-vortex.js', '/mirror-vortex.css', '/home-matrix.js', '/entry-guard.js']);
  const entryAssetPaths = new Set(['/entry.css', '/entry.js']);
  if (!hasEntryConsent && !entryAssetPaths.has(pathname)) {
    if ((method === 'GET' || method === 'HEAD') && entryPagePaths.has(pathname)) {
      return sendEntryPage(req, res, pathname);
    }
    if (pathname.startsWith('/api/') || protectedStaticPaths.has(pathname)) {
      return json(res, 401, { error: 'ENTRY_ACKNOWLEDGEMENT_REQUIRED', message: 'Read and confirm the AXIOM entry notice before accessing the laboratory.', entryRequired: true });
    }
  }

  if (method === 'GET' && pathname === '/api/health') {
    return json(res, 200, { ok: true, service: 'AXIOM-NODE', codename: 'HALVITA', version: '2.0.0-alpha.1', chat: true, database: 'sqlite', model: CONFIG.model.name, host: HOST, port: PORT });
  }
  if (method === 'POST' && pathname === '/api/ollama/check') {
    try { return json(res, 200, await checkOllama(CONFIG.model.baseUrl, CONFIG.model.name)); }
    catch (error) { return json(res, 503, { connected: false, error: error.message }); }
  }
  if (method === 'GET' && pathname === '/api/mirror/status') {
    return json(res, 200, mirrorTrace.getStatus(db, {
      model: CONFIG.model.name, host: HOST, port: PORT,
      uptimeSeconds: (Date.now() - SERVER_STARTED_AT) / 1000
    }));
  }
  if (method === 'GET' && pathname === '/api/mirror/events') {
    const afterValue = url.searchParams.get('after');
    const after = afterValue === null ? null : Number(afterValue);
    if (after !== null && (!Number.isSafeInteger(after) || after < 0)) {
      return json(res, 400, { error: 'Некорректный курсор событий.' });
    }
    const limitValue = url.searchParams.get('limit');
    const limit = limitValue === null ? 60 : Number(limitValue);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return json(res, 400, { error: 'Лимит событий должен быть от 1 до 100.' });
    }
    const sessionId = url.searchParams.get('sessionId');
    if (sessionId && !/^[0-9a-f-]{36}$/i.test(sessionId)) {
      return json(res, 400, { error: 'Некорректный идентификатор сессии.' });
    }
    return json(res, 200, mirrorTrace.listEvents(db, { after, limit, sessionId }));
  }
  const chatSubjectMatch = pathname.match(/^\/api\/chat\/subjects\/([0-9a-f-]{36})\/sessions$/i);
  if (chatSubjectMatch) {
    const subjectId = chatSubjectMatch[1];
    if (method === 'GET') return json(res, 200, { sessions: chatService.listSessions(db, subjectId) });
    if (method === 'POST') {
      const body = await readBody(req);
      const session = chatService.createSession(db, subjectId, body.title);
      recordMirrorEvent({
        eventType: 'chat.session.created', severity: 'success', subjectId, sessionId: session.id,
        summary: 'Создан новый диалог субъекта.'
      });
      return json(res, 201, { session });
    }
  }

  const chatContextMatch = pathname.match(/^\/api\/chat\/subjects\/([0-9a-f-]{36})\/context$/i);
  if (method === 'GET' && chatContextMatch) {
    const subjectId = chatContextMatch[1];
    const sessionId = url.searchParams.get('sessionId');
    const context = chatService.getTurnContext(db, subjectId, sessionId, CONFIG.chat.historyLimit, { memoryLimit: CONFIG.chat.memoryLimit, experienceLimit: CONFIG.chat.experienceLimit });
    return json(res, 200, { context });
  }

  const chatSessionMatch = pathname.match(/^\/api\/chat\/sessions\/([0-9a-f-]{36})(?:\/(.*))?$/i);
  if (chatSessionMatch) {
    const sessionId = chatSessionMatch[1];
    const action = chatSessionMatch[2] || '';
    const session = chatService.getSession(db, sessionId);
    if (!session) return json(res, 404, { error: 'Диалог не найден.' });
    if (method === 'GET' && !action) return json(res, 200, { session, messages: chatService.listMessages(db, sessionId) });
    if (method === 'POST' && action === 'archive') {
      const result = chatService.archiveSession(db, sessionId, session.subjectId);
      if (result) recordMirrorEvent({
        eventType: 'chat.session.archived', severity: 'warn', subjectId: session.subjectId, sessionId,
        summary: 'Диалог перемещён в архив.'
      });
      return result ? json(res, 200, { session: result }) : json(res, 404, { error: 'Диалог не найден.' });
    }
    const rememberMatch = action.match(/^messages\/([0-9a-f-]{36})\/remember$/i);
    if (method === 'POST' && rememberMatch) {
      const body = await readBody(req);
      const memory = chatService.saveMessageToMemory(db, sessionId, rememberMatch[1], session.subjectId, body);
      recordMirrorEvent({
        eventType: 'chat.memory.saved', severity: 'success', subjectId: session.subjectId, sessionId,
        summary: 'Сообщение сохранено в память субъекта.',
        details: { memoryId: memory.id, messageId: rememberMatch[1] }
      });
      return json(res, 201, { memory });
    }
    if (method === 'POST' && action === 'messages') {
      const body = await readBody(req);
      const userContent = text(body.content, 'Сообщение', 6000);
      if (session.status !== 'active') return json(res, 409, { error: 'Диалог архивирован.' });
      const turnId = crypto.randomUUID();
      recordMirrorEvent({
        eventType: 'chat.turn.accepted', severity: 'info', subjectId: session.subjectId, sessionId, turnId,
        summary: 'Принято новое сообщение для обработки.', details: { messageChars: userContent.length }
      });
      const modelMessages = chatService.buildModelMessages(db, session.subjectId, sessionId, userContent, CONFIG.chat.historyLimit, { memoryLimit: CONFIG.chat.memoryLimit, experienceLimit: CONFIG.chat.experienceLimit });
      recordMirrorEvent({
        eventType: 'chat.context.assembled', severity: 'success', subjectId: session.subjectId, sessionId, turnId,
        summary: 'Контекст хода собран и передан в конвейер генерации.',
        details: {
          modelMessageCount: modelMessages.length,
          historyMessageCount: Math.max(0, modelMessages.length - 2),
          systemPromptChars: modelMessages[0]?.content?.length || 0
        }
      });
      const savedUserMessage = chatService.addMessage(db, sessionId, 'user', userContent);
      recordMirrorEvent({
        eventType: 'chat.user_message.persisted', severity: 'success', subjectId: session.subjectId, sessionId, turnId,
        summary: 'Пользовательское сообщение сохранено в истории диалога.',
        details: { messageId: savedUserMessage.id }
      });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff'
      });
      const emit = payload => { if (!res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`); };
      const generationStartedAt = Date.now();
      recordMirrorEvent({
        eventType: 'ollama.request.started', severity: 'info', subjectId: session.subjectId, sessionId, turnId,
        summary: 'Запрос передан локальной модели Ollama.', details: { model: CONFIG.model.name }
      });
      try {
        const result = await chatOllamaStream({
          baseUrl: CONFIG.model.baseUrl,
          model: CONFIG.model.name,
          messages: modelMessages,
          temperature: CONFIG.chat.temperature,
          numPredict: CONFIG.chat.numPredict,
          timeoutMs: CONFIG.model.timeoutMs,
          onToken: token => emit({ token })
        });
        chatService.addMessage(db, sessionId, 'assistant', result.text);
        recordMirrorEvent({
          eventType: 'ollama.response.completed', severity: 'success', subjectId: session.subjectId, sessionId, turnId,
          summary: 'Модель завершила генерацию; ответ сохранён в истории.',
          details: {
            model: result.model || CONFIG.model.name,
            elapsedMs: Date.now() - generationStartedAt,
            outputChars: result.text.length
          }
        });
        emit({ done: true, model: result.model });
      } catch (error) {
        recordMirrorEvent({
          eventType: 'ollama.request.failed', severity: 'error', subjectId: session.subjectId, sessionId, turnId,
          summary: 'Генерация ответа завершилась ошибкой.',
          details: { elapsedMs: Date.now() - generationStartedAt, code: 'GENERATION_FAILED' }
        });
        emit({ error: error.message || 'Ошибка генерации ответа.' });
      }
      if (!res.destroyed) res.end();
      return;
    }
  }

  if (method === 'GET' && pathname === '/api/subjects') {
    return json(res, 200, { subjects: subjectService.listSubjects(db, url.searchParams.get('archived') === '1') });
  }
  if (method === 'POST' && pathname === '/api/subjects') {
    const body = await readBody(req);
    return json(res, 201, { subject: subjectService.createSubject(db, body) });
  }
  if (method === 'GET' && pathname === '/api/experiments') return json(res, 200, { experiments: experimentService.listExperiments(db) });
  if (method === 'POST' && pathname === '/api/experiments') {
    const body = await readBody(req);
    const result = await experimentService.runExperiment(db, {
      title: body.title, prompt: body.prompt, subjectIds: body.subjectIds,
      candidatesPerSubject: body.candidatesPerSubject || CONFIG.experiment.defaultCandidates,
      modelConfig: CONFIG.model
    });
    return json(res, 201, { experiment: result });
  }
  const expMatch = pathname.match(/^\/api\/experiments\/([0-9a-f-]{36})$/i);
  if (method === 'GET' && expMatch) {
    const experiment = experimentService.getExperiment(db, expMatch[1]);
    return experiment ? json(res, 200, { experiment }) : json(res, 404, { error: 'Эксперимент не найден.' });
  }

  const subjectMatch = pathname.match(/^\/api\/subjects\/([0-9a-f-]{36})(?:\/(.*))?$/i);
  if (subjectMatch) {
    const id = subjectMatch[1], action = subjectMatch[2] || '';
    if (method === 'GET' && !action) {
      const subject = subjectService.getSubject(db, id);
      return subject ? json(res, 200, { subject }) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'PUT' && !action) {
      const body = await readBody(req);
      const subject = subjectService.updateSubject(db, id, body);
      return subject ? json(res, 200, { subject }) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'POST' && action === 'clone') {
      const body = await readBody(req);
      const subject = subjectService.cloneSubject(db, id, body.name);
      return subject ? json(res, 201, { subject }) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'POST' && action === 'archive') {
      const subject = subjectService.archiveSubject(db, id);
      return subject ? json(res, 200, { subject }) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'GET' && action === 'prompts') return json(res, 200, { versions: subjectService.promptHistory(db, id) });
    if (method === 'GET' && action === 'prompt-preview') {
      const subject = subjectService.getSubject(db, id);
      return subject ? json(res, 200, { prompt: buildSystemPrompt(subject) }) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'POST' && action === 'prompts/restore') {
      const body = await readBody(req);
      const subject = subjectService.restorePromptVersion(db, id, text(body.versionId, 'Версия промпта', 80));
      return subject ? json(res, 200, { subject }) : json(res, 404, { error: 'Версия промпта не найдена.' });
    }
    if (method === 'GET' && action === 'experiences') return json(res, 200, { experiences: subjectService.listExperiences(db, id) });
    if (method === 'POST' && action === 'experiences') return json(res, 201, { experience: subjectService.addExperience(db, id, await readBody(req)) });
    if (method === 'GET' && action === 'memories') return json(res, 200, { memories: subjectService.listMemories(db, id) });
    if (method === 'POST' && action === 'memories') return json(res, 201, { memory: subjectService.addMemory(db, id, await readBody(req)) });
    if (method === 'GET' && action === 'state') {
      const state = subjectService.getState(db, id);
      return state ? json(res, 200, state) : json(res, 404, { error: 'Субъект не найден.' });
    }
    if (method === 'PUT' && action === 'state') return json(res, 200, subjectService.updateState(db, id, await readBody(req)));
    if (method === 'GET' && action === 'relationships') return json(res, 200, { relationships: subjectService.listRelationships(db, id) });
    if (method === 'POST' && action === 'relationships') {
      const body = await readBody(req);
      return json(res, 200, { relationship: subjectService.setRelationship(db, id, body.targetSubjectId, body) });
    }
  }
  if (method === 'GET' || method === 'HEAD') return sendStatic(res, pathname);
  return json(res, 405, { error: 'Метод не поддерживается.' });
}

function recordMirrorEvent(event) {
  try { return mirrorTrace.recordEvent(db, event); }
  catch (error) {
    // Трассировка не должна прерывать основной чат при локальной ошибке журнала.
    console.error(`[MIRROR] Не удалось записать событие: ${error.message}`);
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  if (!localHost(req.headers.host)) return json(res, 403, { error: 'Разрешены только локальные подключения.' });
  if (!checkBrowserOrigin(req)) return json(res, 403, { error: 'Запрос с постороннего источника отклонён.' });
  try { await route(req, res); }
  catch (error) {
    const status = error.status || (error.message.includes('UNIQUE constraint') ? 409 : 400);
    console.error(`[AXIOM] ${error.message}`);
    if (!res.headersSent) json(res, status, { error: error.message || 'Ошибка AXIOM-NODE.' });
    else res.destroy();
  }
});

server.listen(PORT, HOST, () => {
  recordMirrorEvent({
    eventType: 'system.server.started', severity: 'success',
    summary: 'Локальный сервер AXIOM-NODE запущен.',
    details: { model: CONFIG.model.name }
  });
  console.log(`\n[ AXIOM-NODE 2.0.0-alpha.1 / HALVITA CHAT / MIRROR CORE ]`);
  console.log(`Интерфейс: http://${HOST}:${PORT}`);
  console.log(`База SQLite: ${DB_PATH}`);
  console.log(`Модель: ${CONFIG.model.name} (${CONFIG.model.baseUrl})`);
  console.log(`HALVITA Chat: http://${HOST}:${PORT}/chat`);
  console.log('Локальный режим: внешний сетевой доступ отключён.');
  console.log('Entry gate: acknowledgement required for each server runtime.');
  console.log(`MIRROR VORTEX: http://${HOST}:${PORT}/api/mirror/status (READ-ONLY)`);
});

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

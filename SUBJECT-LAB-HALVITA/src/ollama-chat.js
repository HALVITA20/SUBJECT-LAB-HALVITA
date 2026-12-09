'use strict';

function buildAbort(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  };
}

async function chatOllamaStream({
  baseUrl, model, messages, temperature = 0.7, numPredict = 500,
  timeoutMs = 120000, onToken = () => {}, signal
} = {}) {
  const { signal: combined, cleanup } = buildAbort(timeoutMs, signal);
  try {
    const response = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        options: { temperature, top_p: 0.9, num_predict: numPredict }
      }),
      signal: combined
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Ollama HTTP ${response.status}: ${detail.slice(0, 300)}`);
    }
    if (!response.body) throw new Error('Ollama не вернула поток ответа.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let modelName = model;
    let doneReason = null;

    const parseLine = (line) => {
      if (!line.trim()) return;
      let packet;
      try { packet = JSON.parse(line); }
      catch { throw new Error('Ollama вернула некорректный поток JSON.'); }
      if (packet.error) throw new Error(`Ollama: ${packet.error}`);
      if (packet.model) modelName = packet.model;
      const token = packet.message?.content;
      if (typeof token === 'string' && token) { fullText += token; onToken(token); }
      if (packet.done) doneReason = packet.done_reason || 'stop';
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) parseLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) parseLine(buffer);

    if (!fullText.trim()) throw new Error('Ollama вернула пустой ответ.');
    return { text: fullText.trim(), model: modelName, doneReason };
  } catch (error) {
    if (error.name === 'AbortError') {
      if (signal?.aborted) throw Object.assign(new Error('Запрос отменён.'), { name: 'AbortError', clientAborted: true });
      throw new Error('Истекло время ожидания Ollama.');
    }
    throw error;
  } finally {
    cleanup();
  }
}

module.exports = { chatOllamaStream };
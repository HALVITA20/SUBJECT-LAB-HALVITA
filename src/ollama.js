'use strict';

async function chatOllama({ baseUrl, model, system, user, temperature, numPredict, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        stream: false,
        options: { temperature, top_p: 0.9, num_predict: numPredict }
      }), signal: controller.signal
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Ollama HTTP ${response.status}: ${detail.slice(0, 300)}`);
    }
    const data = await response.json();
    const content = data?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('Ollama вернула пустой ответ.');
    return { text: content.trim(), model: data.model || model, totalDurationNs: data.total_duration || null };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Истекло время ожидания Ollama.');
    throw error;
  } finally { clearTimeout(timer); }
}

async function checkOllama(baseUrl, model) {
  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/tags`, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
  const data = await response.json();
  const models = (data.models || []).map(x => x.name);
  return { connected: true, modelAvailable: models.some(x => x === model || x.startsWith(`${model}:`)), models };
}

module.exports = { chatOllama, checkOllama };

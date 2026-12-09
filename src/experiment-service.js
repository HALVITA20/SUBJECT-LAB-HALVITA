'use strict';

const crypto = require('node:crypto');
const { now } = require('./database');
const subjects = require('./subject-service');
const { buildSystemPrompt, buildContext } = require('./prompt-builder');
const { chatOllama } = require('./ollama');
const { text, LIMITS, parseJson } = require('./validation');

const PATHS = [
  { id: 'A', label: 'Сдержанный', temperature: 0.35, instruction: 'Ответь осторожно и структурированно. Отделяй установленные сведения от предположений.' },
  { id: 'B', label: 'Исследовательский', temperature: 0.75, instruction: 'Рассмотри вопрос с нескольких сторон. Объясни основания и предложи практический следующий шаг.' },
  { id: 'C', label: 'Нестандартный', temperature: 1.05, instruction: 'Проверь менее очевидные интерпретации. Сохраняй точность и ясность.' }
];

function evaluate(textValue, config = {}) {
  if (typeof textValue !== 'string') throw new Error('evaluate: ожидается строка.');
  const lower = textValue.toLocaleLowerCase('ru');
  const has = terms => terms.some(term => lower.includes(term));
  const uncertainty = has(['не уверен','недостаточно данных','могу ошибаться','предположение']) ? 0.62 : 0.5;
  const profileFit = has(['принцип','честность','проверить','факт','ограничение']) ? 0.62 : 0.5;
  const usefulness = has(['например','шаг','потому что','решение','проверка']) ? 0.62 : 0.5;
  const risk = has(['обойти защиту','навредить','уничтожить']) ? 0.22 : 0;
  const weights = config.weights || { uncertainty: 0.2, profileFit: 0.25, usefulness: 0.2, instructionFit: 0.25, risk: 0.1 };
  const numerator = uncertainty * weights.uncertainty + profileFit * weights.profileFit + usefulness * weights.usefulness - risk * weights.risk;
  const denominator = weights.uncertainty + weights.profileFit + weights.usefulness;
  const score = Math.max(0, Math.min(1, numerator / Math.max(denominator, 0.0001)));
  return {
    score: Number(score.toFixed(4)),
    metrics: { uncertainty, profileFit, usefulness, instructionFit: null, risk },
    note: 'Instruction fit is not scored in alpha. Current lexical indicators are heuristic signals, not measurements of truth or personality.'
  };
}

async function runExperiment(db, { title, prompt, subjectIds, candidatesPerSubject = 3, modelConfig }) {
  const cleanTitle = text(title || 'Эксперимент без названия', 'Название эксперимента', 160);
  const cleanPrompt = text(prompt, 'Задание', LIMITS.message);
  if (!Array.isArray(subjectIds) || !subjectIds.length || subjectIds.length > 20) throw new Error('Выбери от 1 до 20 субъектов.');
  if (new Set(subjectIds).size !== subjectIds.length) throw new Error('Список субъектов содержит повторы.');
  if (![1,2,3].includes(candidatesPerSubject)) throw new Error('Число кандидатов должно быть от 1 до 3.');

  const selected = subjectIds.map(id => subjects.getSubject(db, id));
  if (selected.some(x => !x || x.status !== 'active')) throw new Error('Один или несколько субъектов не найдены или архивированы.');

  const experimentId = crypto.randomUUID(), createdAt = now();
  db.prepare('INSERT INTO experiments(id,title,prompt,status,config_json,created_at) VALUES(?,?,?,?,?,?)')
    .run(experimentId, cleanTitle, cleanPrompt, 'running', JSON.stringify({ model: modelConfig.name, candidatesPerSubject }), createdAt);

  const results = [];
  try {
    for (const subject of selected) {
      const resultId = crypto.randomUUID();
      const profileRevision = subject.profile.revision;
      const memories = subjects.listMemories(db, subject.id).slice(0, 12);
      const experiences = subjects.listExperiences(db, subject.id).slice(0, 8);
      const state = subjects.getState(db, subject.id);
      const relationships = subjects.listRelationships(db, subject.id);
      const context = buildContext(subject, memories, experiences, state, relationships);
      const system = buildSystemPrompt(subject);
      const candidates = [];
      const failures = [];

      for (const path of PATHS.slice(0, candidatesPerSubject)) {
        try {
          const user = [context ? `EXPERIMENT CONTEXT\n${context}` : '', `CANDIDATE MODE: ${path.label}\n${path.instruction}`, `USER TASK\n${cleanPrompt}`].filter(Boolean).join('\n\n---\n\n');
          const generated = await chatOllama({ ...modelConfig, system, user, temperature: path.temperature });
          candidates.push({ ...path, text: generated.text, model: generated.model, modelDurationNs: generated.totalDurationNs, evaluation: evaluate(generated.text) });
        } catch (error) {
          failures.push({ id: path.id, label: path.label, error: error.message });
        }
      }

      candidates.sort((a, b) => b.evaluation.score - a.evaluation.score || a.id.localeCompare(b.id));
      const winner = candidates[0] || null;
      const status = winner ? (failures.length ? 'partial' : 'completed') : 'failed';

      db.prepare(`INSERT INTO experiment_subjects(id,experiment_id,subject_id,subject_name_snapshot,profile_revision,status,winner_json,candidates_json,system_prompt_snapshot,context_snapshot_json,model_snapshot_json,score,error,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        resultId, experimentId, subject.id, subject.name, profileRevision, status,
        winner ? JSON.stringify(winner) : null,
        JSON.stringify(candidates),
        system,
        JSON.stringify({ memories, experiences, state, relationships }),
        JSON.stringify({ ...modelConfig, temperatures: PATHS.slice(0, candidatesPerSubject).map(p => ({ id: p.id, temperature: p.temperature })) }),
        winner?.evaluation.score ?? null,
        failures.map(x => `${x.id}: ${x.error}`).join('\n') || null,
        now()
      );

      const trace = [
        { type: 'subject_snapshot', payload: { subjectId: subject.id, subjectName: subject.name, profileRevision, memoryCount: memories.length, experienceCount: experiences.length, systemPromptSnapshot: system, contextSnapshot: { memories, experiences, state, relationships }, modelSnapshot: { ...modelConfig, temperatures: PATHS.slice(0, candidatesPerSubject).map(p => ({ id: p.id, temperature: p.temperature })) } } },
        ...candidates.map(c => ({ type: 'candidate_generated_and_scored', payload: { candidateId: c.id, label: c.label, score: c.evaluation.score, metrics: c.evaluation.metrics } })),
        { type: 'selection', payload: { winnerId: winner?.id || null, reason: winner ? 'Highest deterministic heuristic score; ties are broken by candidate ID.' : 'No candidate was generated successfully.' } },
        ...failures.map(f => ({ type: 'candidate_failure', payload: f }))
      ];

      const insertTrace = db.prepare('INSERT INTO trace_events(id,experiment_subject_id,event_type,payload_json,created_at) VALUES(?,?,?,?,?)');
      for (const event of trace) insertTrace.run(crypto.randomUUID(), resultId, event.type, JSON.stringify(event.payload), now());

      results.push({ id: resultId, subjectId: subject.id, subjectName: subject.name, profileRevision, winner, candidates, failures, trace });
    }

    const failedCount = results.filter(x => !x.winner).length;
    const partialCount = results.filter(x => x.winner && x.failures.length).length;
    const finalStatus = failedCount === results.length ? 'failed' : (failedCount || partialCount) ? 'partial' : 'completed';

    db.prepare('UPDATE experiments SET status=?,completed_at=? WHERE id=?').run(finalStatus, now(), experimentId);
    return { id: experimentId, title: cleanTitle, prompt: cleanPrompt, status: finalStatus, createdAt, results };
  } catch (error) {
    try { db.prepare('UPDATE experiments SET status=?,completed_at=? WHERE id=?').run('failed', now(), experimentId); } catch {}
    error.experimentId = experimentId;
    throw error;
  }
}

function listExperiments(db) {
  return db.prepare(`SELECT e.id,e.title,e.prompt,e.status,e.created_at AS createdAt,e.completed_at AS completedAt,
    COUNT(es.id) AS subjectCount FROM experiments e LEFT JOIN experiment_subjects es ON es.experiment_id=e.id
    GROUP BY e.id ORDER BY e.created_at DESC LIMIT 100`).all();
}

function getExperiment(db, id) {
  const experiment = db.prepare('SELECT id,title,prompt,status,config_json AS configJson,created_at AS createdAt,completed_at AS completedAt FROM experiments WHERE id=?').get(id);
  if (!experiment) return null;
  experiment.config = parseJson(experiment.configJson, {});
  delete experiment.configJson;
  experiment.results = db.prepare('SELECT id,subject_id AS subjectId,subject_name_snapshot AS subjectName,profile_revision AS profileRevision,status,winner_json AS winnerJson,candidates_json AS candidatesJson,system_prompt_snapshot AS systemPromptSnapshot,context_snapshot_json AS contextSnapshotJson,model_snapshot_json AS modelSnapshotJson,score,error FROM experiment_subjects WHERE experiment_id=? ORDER BY rowid').all(id).map(row => ({
    id: row.id,
    subjectId: row.subjectId,
    subjectName: row.subjectName,
    profileRevision: row.profileRevision,
    status: row.status,
    winner: parseJson(row.winnerJson, null),
    candidates: parseJson(row.candidatesJson, []),
    systemPromptSnapshot: row.systemPromptSnapshot,
    contextSnapshot: parseJson(row.contextSnapshotJson, {}),
    modelSnapshot: parseJson(row.modelSnapshotJson, {}),
    score: row.score,
    error: row.error,
    trace: db.prepare('SELECT event_type AS type,payload_json AS payloadJson,created_at AS createdAt FROM trace_events WHERE experiment_subject_id=? ORDER BY rowid').all(row.id).map(t => ({
      type: t.type,
      payload: parseJson(t.payloadJson, {}),
      createdAt: t.createdAt
    }))
  }));
  return experiment;
}

module.exports = { runExperiment, listExperiments, getExperiment, evaluate };
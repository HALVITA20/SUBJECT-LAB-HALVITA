'use strict';

const LIMITS = Object.freeze({
  name: 80, role: 180, description: 1200, personality: 4000,
  principle: 500, systemPrompt: 12000, biography: 8000,
  message: 6000, memory: 5000, experience: 8000
});

function text(value, field, max, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return '';
    throw new Error(`${field}: поле обязательно.`);
  }
  if (typeof value !== 'string') throw new Error(`${field}: ожидается текст.`);
  const result = value.trim();
  if (!result && !optional) throw new Error(`${field}: поле не может быть пустым.`);
  if (result.length > max) throw new Error(`${field}: превышен лимит ${max} символов.`);
  return result;
}

function stringArray(value, field, maxItems = 30, maxLength = LIMITS.principle) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${field}: ожидается список до ${maxItems} элементов.`);
  return value.map((item, index) => text(item, `${field}[${index}]`, maxLength));
}

function number(value, field, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') throw new Error(`${field}: ожидается число.`);
  if (typeof value === 'string' && !value.trim()) throw new Error(`${field}: ожидается число.`);
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${field}: значение должно быть от ${min} до ${max}.`);
  }
  return n;
}

function slugify(value) {
  return value.toLocaleLowerCase('ru').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9а-яё]+/giu, '-')
    .replace(/^-+|-+$/g, '').slice(0, 60) || 'subject';
}

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value); } catch { return fallback; }
}

module.exports = { LIMITS, text, stringArray, number, slugify, parseJson };
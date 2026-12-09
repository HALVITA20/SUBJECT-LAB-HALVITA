'use strict';

(() => {
  const root = document.getElementById('entryGate');
  if (!root) return;

  const requestButton = document.getElementById('requestKey');
  const verifyButton = document.getElementById('verifyKey');
  const reissueButton = document.getElementById('reissueKey');
  const keyStage = document.getElementById('keyStage');
  const codeDisplay = document.getElementById('entryCode');
  const copyButton = document.getElementById('copyKey');
  const keyInput = document.getElementById('keyInput');
  const keyStatus = document.getElementById('keyStatus');
  const countdown = document.getElementById('keyCountdown');
  const gateSequence = document.getElementById('gateSequence');
  const noticeActions = document.getElementById('noticeActions');
  const acknowledgements = [...document.querySelectorAll('[data-ack]')];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let challengeId = null;
  let expiryAt = 0;
  let countdownTimer = null;
  let busy = false;
  const noticeScroll = document.getElementById('noticeScroll');
  let noticeRead = false;

  function setStatus(message, kind = '') {
    keyStatus.textContent = message;
    keyStatus.className = `key-status ${kind}`.trim();
  }

  function allAcknowledged() {
    return acknowledgements.length === 5 && acknowledgements.every(input => input.checked);
  }

  function updateRequestButton() {
    requestButton.disabled = !allAcknowledged() || !noticeRead || busy;
  }

  function updateNoticeReadState() {
    if (!noticeScroll) return;
    if (noticeScroll.scrollTop + noticeScroll.clientHeight >= noticeScroll.scrollHeight - 6) {
      noticeRead = true;
      const hint = document.querySelector('.acknowledgement-title span:last-child');
      if (hint) hint.textContent = 'NOTICE REVIEWED';
    }
    updateRequestButton();
  }

  acknowledgements.forEach(input => input.addEventListener('change', updateRequestButton));
  if (noticeScroll) {
    noticeScroll.addEventListener('scroll', updateNoticeReadState, { passive: true });
    if (noticeScroll.scrollHeight <= noticeScroll.clientHeight + 6) noticeRead = true;
  }

  async function postJson(url, payload) {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let data = {};
    try { data = await response.json(); } catch { /* handled below */ }
    if (!response.ok) {
      const error = new Error(data.message || data.error || `Request failed (${response.status})`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function getAcknowledgements() {
    return Object.fromEntries(acknowledgements.map(input => [input.dataset.ack, input.checked]));
  }

  function beginCountdown(seconds) {
    clearInterval(countdownTimer);
    expiryAt = Date.now() + seconds * 1000;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((expiryAt - Date.now()) / 1000));
      const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
      const ss = String(remaining % 60).padStart(2, '0');
      countdown.textContent = `${mm}:${ss}`;
      if (remaining === 0) {
        clearInterval(countdownTimer);
        challengeId = null;
        keyInput.disabled = true;
        verifyButton.disabled = true;
        reissueButton.hidden = false;
        setStatus('KEY EXPIRED · REQUEST A NEW KEY', 'error');
      }
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  async function requestEntryKey() {
    if (!allAcknowledged() || busy) return;
    busy = true;
    requestButton.disabled = true;
    requestButton.querySelector('span').textContent = 'OPENING ACKNOWLEDGEMENT CHANNEL…';
    gateSequence.textContent = '02 — HANDSHAKE';
    try {
      const result = await postJson('/api/entry/challenge', { acknowledgements: getAcknowledgements() });
      challengeId = result.challengeId;
      codeDisplay.textContent = result.code;
      keyInput.value = '';
      keyInput.disabled = false;
      verifyButton.disabled = true;
      reissueButton.hidden = true;
      keyStage.hidden = false;
      noticeActions.hidden = true;
      setStatus('KEY ISSUED · COPY AND PASTE TO CONFIRM', 'success');
      beginCountdown(result.expiresInSeconds || 180);
      copyButton.textContent = 'COPY KEY';
      keyInput.focus({ preventScroll: true });
      if (!reduceMotion) keyStage.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) {
      requestButton.querySelector('span').textContent = 'ACKNOWLEDGE & REQUEST ENTRY KEY';
      requestButton.disabled = !allAcknowledged() || !noticeRead;
      keyStage.hidden = false;
      noticeActions.hidden = false;
      setStatus(error.message || 'ENTRY KEY COULD NOT BE ISSUED', 'error');
    } finally {
      busy = false;
      if (keyStage.hidden) updateRequestButton();
    }
  }

  requestButton.addEventListener('click', requestEntryKey);
  reissueButton.addEventListener('click', requestEntryKey);

  async function copyEntryKey() {
    const value = codeDisplay.textContent.trim();
    if (!value || value.includes('•')) return;
    try {
      await navigator.clipboard.writeText(value);
      copyButton.textContent = 'COPIED';
      setStatus('KEY COPIED · PASTE IT INTO THE FIELD', 'success');
      setTimeout(() => { copyButton.textContent = 'COPY KEY'; }, 1400);
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeDisplay);
      selection.removeAllRanges();
      selection.addRange(range);
      setStatus('KEY SELECTED · PRESS CTRL+C', '');
    }
  }
  copyButton.addEventListener('click', copyEntryKey);

  function normalizeCode(value) {
    const clean = String(value || '').toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, 8);
    return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
  }

  keyInput.addEventListener('input', () => {
    keyInput.value = normalizeCode(keyInput.value);
    verifyButton.disabled = keyInput.value.length !== 9 || busy || !challengeId;
  });

  keyInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !verifyButton.disabled) {
      event.preventDefault();
      verifyEntryKey();
    }
  });

  async function verifyEntryKey() {
    if (!challengeId || keyInput.value.length !== 9 || busy) return;
    busy = true;
    keyInput.disabled = true;
    verifyButton.disabled = true;
    verifyButton.querySelector('span').textContent = 'VERIFYING ENTRY KEY…';
    try {
      await postJson('/api/entry/verify', { challengeId, code: keyInput.value });
      clearInterval(countdownTimer);
      challengeId = null;
      setStatus('ACKNOWLEDGEMENT VERIFIED · ACCESS GRANTED', 'success');
      gateSequence.textContent = '03 — ACCEPTED';
      document.body.classList.add('entry-accepted');
      if (!reduceMotion) {
        await new Promise(resolve => setTimeout(resolve, 1250));
      }
      window.location.replace(root.dataset.next || '/');
    } catch (error) {
      const remaining = error.data && Number.isInteger(error.data.attemptsRemaining)
        ? error.data.attemptsRemaining
        : null;
      keyInput.value = '';
      if (error.status === 410 || error.status === 429 || (remaining === 0)) {
        challengeId = null;
        keyInput.disabled = true;
        reissueButton.hidden = false;
        setStatus(error.message || 'CHALLENGE CLOSED · REQUEST A NEW KEY', 'error');
      } else {
        keyInput.disabled = false;
        verifyButton.querySelector('span').textContent = 'VERIFY & ENTER LABORATORY';
        setStatus(remaining === null ? error.message : `${error.message} ${remaining} ATTEMPT(S) REMAINING.`, 'error');
        keyInput.focus();
      }
    } finally {
      busy = false;
    }
  }

  verifyButton.addEventListener('click', verifyEntryKey);

  // Restrained local clock: visual metadata only, no network request.
  const clock = document.getElementById('entryClock');
  const updateClock = () => {
    const now = new Date();
    clock.textContent = `LOCAL TIME / ${now.toLocaleTimeString('en-GB', { hour12: false })}`;
  };
  updateClock();
  setInterval(updateClock, 1000);

  // Cursor response affects only the decorative field and core highlight.
  if (!reduceMotion && window.matchMedia('(pointer: fine)').matches) {
    let raf = 0;
    let px = 0, py = 0;
    document.addEventListener('pointermove', event => {
      const x = event.clientX / Math.max(1, window.innerWidth);
      const y = event.clientY / Math.max(1, window.innerHeight);
      px = (x - .5) * 2;
      py = (y - .5) * 2;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        document.documentElement.style.setProperty('--entry-px', px.toFixed(3));
        document.documentElement.style.setProperty('--entry-py', py.toFixed(3));
        document.documentElement.style.setProperty('--entry-glint-x', `${(px * 5).toFixed(1)}px`);
        document.documentElement.style.setProperty('--entry-glint-y', `${(py * 4).toFixed(1)}px`);
        raf = 0;
      });
    }, { passive: true });
  }

  // Low-density monochrome glyph field. Stops while the tab is hidden.
  const canvas = document.getElementById('entryMatrix');
  const ctx = canvas && canvas.getContext ? canvas.getContext('2d', { alpha: true }) : null;
  if (ctx && !reduceMotion) {
    const glyphs = '01 01 · : + /'.split('');
    let columns = [];
    let width = 0, height = 0, frame = 0, animationId = 0, lastDraw = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.ceil(width / 34);
      columns = Array.from({ length: count }, (_, i) => ({ x: i * 34, y: Math.random() * height, speed: .18 + Math.random() * .28, alpha: .06 + Math.random() * .13 }));
    };
    const draw = timestamp => {
      animationId = 0;
      if (document.hidden) return;
      if (timestamp - lastDraw < 45) { animationId = requestAnimationFrame(draw); return; }
      lastDraw = timestamp;
      ctx.clearRect(0, 0, width, height);
      ctx.font = '9px monospace';
      for (const column of columns) {
        const glyph = glyphs[(Math.floor(column.y / 17) + frame) % glyphs.length];
        ctx.fillStyle = `rgba(125, 207, 200, ${column.alpha})`;
        ctx.fillText(glyph, column.x, column.y);
        column.y += column.speed;
        if (column.y > height + 12) column.y = -10;
      }
      frame++;
      animationId = requestAnimationFrame(draw);
    };
    const start = () => { if (!animationId && !document.hidden) animationId = requestAnimationFrame(draw); };
    const stop = () => { if (animationId) cancelAnimationFrame(animationId); animationId = 0; };
    resize();
    start();
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());
  }

  updateRequestButton();
})();

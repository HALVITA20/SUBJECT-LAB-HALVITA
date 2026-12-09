'use strict';

/*
 * HALVITA MATRIX FIELD v1.0
 * Homepage-only enhancement layer.
 * Reads existing same-origin AXIOM endpoints; never sends or changes data.
 * No simulated telemetry, no message/prompt/memory content, no storage.
 */
(() => {
  const select = name => document.querySelector(`[data-home-${name}]`);
  const write = (name, value) => {
    const node = select(name);
    if (node) node.textContent = String(value ?? '—');
  };

  function formatUptime(value) {
    const seconds = Math.max(0, Math.floor(Number(value) || 0));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    if (hours > 0) return `${hours}ч ${minutes}м`;
    if (minutes > 0) return `${minutes}м ${remainder}с`;
    return `${remainder}с`;
  }

  function updateClock() {
    const now = new Date();
    const clock = select('clock');
    const date = select('date');
    if (clock) {
      clock.textContent = new Intl.DateTimeFormat('ru-RU', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).format(now);
    }
    if (date) {
      date.textContent = new Intl.DateTimeFormat('ru-RU', {
        day: '2-digit', month: 'short', year: 'numeric'
      }).format(now).toUpperCase();
    }
  }

  async function getJson(path) {
    const response = await fetch(path, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store'
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
  }

  function setLinkState(state) {
    const value = select('state');
    const led = select('led');
    const stateClass = state === 'ONLINE' ? 'is-online' : state === 'PARTIAL' ? 'is-partial' : 'is-offline';
    if (value) value.textContent = state;
    if (value) value.dataset.state = state.toLowerCase();
    if (led) {
      led.classList.remove('is-online', 'is-partial', 'is-offline');
      led.classList.add(stateClass);
    }
  }

  async function refreshReadout() {
    const [healthResult, mirrorResult] = await Promise.allSettled([
      getJson('/api/health'),
      getJson('/api/mirror/status')
    ]);

    const health = healthResult.status === 'fulfilled' ? healthResult.value : null;
    const mirror = mirrorResult.status === 'fulfilled' ? mirrorResult.value : null;

    if (health && mirror && mirror.state === 'online') setLinkState('ONLINE');
    else if (health || mirror) setLinkState('PARTIAL');
    else setLinkState('OFFLINE');

    const host = mirror?.host || health?.host;
    const port = mirror?.port || health?.port;
    write('endpoint', host && port ? `${host}:${port}` : '—');
    write('model', mirror?.model || health?.model || '—');
    write('subjects', Number.isFinite(Number(mirror?.subjects)) ? mirror.subjects : '—');
    write('sessions', Number.isFinite(Number(mirror?.activeSessions)) ? mirror.activeSessions : '—');
    write('traces', Number.isFinite(Number(mirror?.traceEvents)) ? mirror.traceEvents : '—');
    write('uptime', mirror ? formatUptime(mirror.uptimeSeconds) : '—');
  }

  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-home-action="new-subject"]');
    if (!trigger) return;
    const createButton = document.getElementById('newSubjectBtn');
    if (createButton) createButton.click();
  });

  updateClock();
  refreshReadout().catch(() => setLinkState('OFFLINE'));
  window.setInterval(updateClock, 1000);
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshReadout().catch(() => setLinkState('OFFLINE'));
  }, 20000);
})();

/* ============================================================
 * HALVITA SPHERE ATMOSPHERE v1.0
 * Visual-only layer for the existing AXIOM-NODE homepage.
 * No API writes, storage, external libraries, or application hooks.
 * ============================================================ */
(() => {
  'use strict';

  const root = document.documentElement;
  const body = document.body;
  if (!body || body.dataset.hvAtmosphere === 'ready') return;
  body.dataset.hvAtmosphere = 'ready';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const hexagon = document.querySelector('.hv-hexagon');
  const topology = document.querySelector('.hv-topology');
  const core = document.querySelector('.hv-core-node');

  // Static screens and touch devices keep the same visual design without cursor effects.
  if (reducedMotion || !finePointer) {
    body.classList.add('hv-atmo-static');
    return;
  }

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const pointer = {
    targetX: window.innerWidth / 2,
    targetY: window.innerHeight / 2,
    currentX: window.innerWidth / 2,
    currentY: window.innerHeight / 2,
    raf: 0
  };

  function updateLocalLight(element, clientX, clientY, prefix) {
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const x = clamp((clientX - rect.left) / Math.max(1, rect.width), 0.18, 0.82);
    const y = clamp((clientY - rect.top) / Math.max(1, rect.height), 0.18, 0.82);
    element.style.setProperty(`--${prefix}-light-x`, `${(x * 100).toFixed(1)}%`);
    element.style.setProperty(`--${prefix}-light-y`, `${(y * 100).toFixed(1)}%`);
    element.style.setProperty(`--${prefix}-drift-x`, `${((x - 0.5) * 5).toFixed(2)}px`);
    element.style.setProperty(`--${prefix}-drift-y`, `${((y - 0.5) * 5).toFixed(2)}px`);
    element.style.setProperty(`--${prefix}-svg-drift-x`, `${((x - 0.5) * 2.7).toFixed(2)}px`);
    element.style.setProperty(`--${prefix}-svg-drift-y`, `${((y - 0.5) * 2.7).toFixed(2)}px`);
  }

  function resetLocalLight(element, prefix) {
    if (!element) return;
    element.style.setProperty(`--${prefix}-light-x`, '45%');
    element.style.setProperty(`--${prefix}-light-y`, '34%');
    element.style.setProperty(`--${prefix}-drift-x`, '0px');
    element.style.setProperty(`--${prefix}-drift-y`, '0px');
    element.style.setProperty(`--${prefix}-svg-drift-x`, '0px');
    element.style.setProperty(`--${prefix}-svg-drift-y`, '0px');
  }

  function animatePointer() {
    pointer.currentX += (pointer.targetX - pointer.currentX) * 0.085;
    pointer.currentY += (pointer.targetY - pointer.currentY) * 0.085;

    const nx = pointer.currentX / Math.max(1, window.innerWidth) - 0.5;
    const ny = pointer.currentY / Math.max(1, window.innerHeight) - 0.5;
    root.style.setProperty('--hv-pointer-x', `${pointer.currentX.toFixed(1)}px`);
    root.style.setProperty('--hv-pointer-y', `${pointer.currentY.toFixed(1)}px`);
    root.style.setProperty('--hv-grid-shift-x', `${(-nx * 7).toFixed(2)}px`);
    root.style.setProperty('--hv-grid-shift-y', `${(-ny * 7).toFixed(2)}px`);

    const unsettled = Math.abs(pointer.targetX - pointer.currentX) > 0.25 ||
      Math.abs(pointer.targetY - pointer.currentY) > 0.25;
    if (unsettled && document.visibilityState === 'visible') {
      pointer.raf = window.requestAnimationFrame(animatePointer);
    } else {
      pointer.raf = 0;
    }
  }

  function onPointerMove(event) {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    pointer.targetX = event.clientX;
    pointer.targetY = event.clientY;
    if (!pointer.raf && document.visibilityState === 'visible') {
      pointer.raf = window.requestAnimationFrame(animatePointer);
    }

    if (hexagon) {
      const rect = hexagon.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (inside) updateLocalLight(hexagon, event.clientX, event.clientY, 'hv-sphere');
      else resetLocalLight(hexagon, 'hv-sphere');
    }

    if (topology && core) {
      const rect = topology.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (inside) updateLocalLight(core, event.clientX, event.clientY, 'hv-orb');
      else resetLocalLight(core, 'hv-orb');
    }

    addTrailPoint(event.clientX, event.clientY);
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', () => {
    pointer.targetX = window.innerWidth / 2;
    pointer.targetY = window.innerHeight / 2;
    resetLocalLight(hexagon, 'hv-sphere');
    resetLocalLight(core, 'hv-orb');
    if (!pointer.raf && document.visibilityState === 'visible') {
      pointer.raf = window.requestAnimationFrame(animatePointer);
    }
  }, { passive: true });

  // One bounded canvas trail, rendered only while recent pointer marks are fading.
  const trailCanvas = document.createElement('canvas');
  trailCanvas.className = 'hv-atmo-trail-canvas';
  trailCanvas.setAttribute('aria-hidden', 'true');
  body.appendChild(trailCanvas);
  const trailContext = trailCanvas.getContext('2d', { alpha: true });
  let trailWidth = 0;
  let trailHeight = 0;
  let trailDpr = 1;
  let trailRaf = 0;
  const trailPoints = [];
  const maxTrailPoints = 14;

  function resizeTrail() {
    trailWidth = window.innerWidth;
    trailHeight = window.innerHeight;
    trailDpr = Math.min(window.devicePixelRatio || 1, 1.5);
    trailCanvas.width = Math.max(1, Math.round(trailWidth * trailDpr));
    trailCanvas.height = Math.max(1, Math.round(trailHeight * trailDpr));
    trailCanvas.style.width = `${trailWidth}px`;
    trailCanvas.style.height = `${trailHeight}px`;
    if (trailContext) trailContext.setTransform(trailDpr, 0, 0, trailDpr, 0, 0);
  }

  function addTrailPoint(x, y) {
    if (!trailContext) return;
    const previous = trailPoints[0];
    if (previous && Math.hypot(previous.x - x, previous.y - y) < 3) return;
    trailPoints.unshift({ x, y, life: 1 });
    if (trailPoints.length > maxTrailPoints) trailPoints.length = maxTrailPoints;
    if (!trailRaf && document.visibilityState === 'visible') {
      trailRaf = window.requestAnimationFrame(drawTrail);
    }
  }

  function drawTrail() {
    if (!trailContext || document.visibilityState !== 'visible') {
      trailRaf = 0;
      return;
    }

    trailContext.clearRect(0, 0, trailWidth, trailHeight);
    for (let i = trailPoints.length - 1; i >= 0; i -= 1) {
      const point = trailPoints[i];
      const ratio = 1 - i / Math.max(1, maxTrailPoints);
      const radius = 4.5 * ratio + 0.8;
      const alpha = point.life * ratio;

      if (i < trailPoints.length - 1) {
        const next = trailPoints[i + 1];
        trailContext.beginPath();
        trailContext.moveTo(point.x, point.y);
        trailContext.lineTo(next.x, next.y);
        trailContext.strokeStyle = `rgba(119, 218, 224, ${alpha * 0.12})`;
        trailContext.lineWidth = Math.max(0.5, ratio * 1.15);
        trailContext.stroke();
      }

      const glow = trailContext.createRadialGradient(
        point.x, point.y, 0, point.x, point.y, radius * 2.2
      );
      glow.addColorStop(0, `rgba(211, 250, 247, ${alpha * 0.25})`);
      glow.addColorStop(0.32, `rgba(104, 207, 215, ${alpha * 0.13})`);
      glow.addColorStop(1, 'rgba(63, 139, 151, 0)');
      trailContext.beginPath();
      trailContext.arc(point.x, point.y, radius * 2.2, 0, Math.PI * 2);
      trailContext.fillStyle = glow;
      trailContext.fill();

      point.life -= 0.075;
    }

    for (let i = trailPoints.length - 1; i >= 0; i -= 1) {
      if (trailPoints[i].life <= 0) trailPoints.splice(i, 1);
    }

    if (trailPoints.length) {
      trailRaf = window.requestAnimationFrame(drawTrail);
    } else {
      trailRaf = 0;
      trailContext.clearRect(0, 0, trailWidth, trailHeight);
    }
  }

  window.addEventListener('resize', resizeTrail, { passive: true });
  resizeTrail();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (pointer.raf) window.cancelAnimationFrame(pointer.raf);
      if (trailRaf) window.cancelAnimationFrame(trailRaf);
      pointer.raf = 0;
      trailRaf = 0;
      trailPoints.length = 0;
      if (trailContext) trailContext.clearRect(0, 0, trailWidth, trailHeight);
    }
  });
})();

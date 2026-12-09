'use strict';

(() => {
  if (window.__AXIOM_ENTRY_GUARD__) return;
  window.__AXIOM_ENTRY_GUARD__ = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await originalFetch(...args);
    if (response.status === 401) {
      try {
        const payload = await response.clone().json();
        if (payload && payload.entryRequired === true) {
          const returnPath = window.location.pathname.startsWith('/chat') ? '/chat' : '/';
          window.location.replace(returnPath);
        }
      } catch {
        // Ignore non-JSON and unrelated authorization responses.
      }
    }
    return response;
  };
})();

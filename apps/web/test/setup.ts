import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());

// AURA's responsive components read these browser APIs. Files that opt into the node environment
// (`// @vitest-environment node`) have no window at all.
const hasWindow = typeof window !== 'undefined';

// Always the stub, though jsdom 31 has its own matchMedia: no query matches, so a test renders the
// phone branch unless it says otherwise.
if (hasWindow) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (hasWindow && !('ResizeObserver' in window)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(window, { ResizeObserver: ResizeObserverStub });
}

/**
 * useVSCodeAPI — Hook for communicating with the Extension Host.
 *
 * Wraps the `acquireVsCodeApi()` singleton and provides type-safe
 * message sending and receiving.
 */

import { useEffect, useRef, useCallback } from 'react';
import type {
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from '../types';

// ---------------------------------------------------------------------------
// VSCode API singleton
// ---------------------------------------------------------------------------

interface VSCodeAPI {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare const acquireVsCodeApi: undefined | (() => VSCodeAPI);

declare global {
  interface Window {
    acquireVsCodeApi?: () => VSCodeAPI;
  }
}

let _vscodeApi: VSCodeAPI | undefined;

function getVSCodeAPI(): VSCodeAPI {
  if (!_vscodeApi) {
    try {
      const acquire =
        (typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi : undefined) ??
        window.acquireVsCodeApi ??
        (globalThis as typeof globalThis & {
          acquireVsCodeApi?: () => VSCodeAPI;
        }).acquireVsCodeApi;

      if (typeof acquire !== 'function') {
        throw new Error('acquireVsCodeApi is not available in this webview runtime.');
      }

      _vscodeApi = acquire();
    } catch {
      // Running outside VSCode (e.g. browser dev), provide a mock
      console.warn('[BlockViewer] Running outside VSCode — using mock API');
      _vscodeApi = {
        postMessage: (msg: unknown) => console.log('[mock postMessage]', msg),
        getState: () => ({}),
        setState: () => {},
      };
    }
  }
  return _vscodeApi;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Hook that provides type-safe VSCode message passing.
 *
 * @param onMessage — handler called when the Extension Host sends a message
 * @returns `postMessage` — send a message to the Extension Host
 */
export function useVSCodeAPI(
  onMessage?: (message: ExtensionToWebviewMessage) => void
) {
  const api = useRef(getVSCodeAPI());
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  // Listen for messages from Extension Host
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data as ExtensionToWebviewMessage;
      onMessageRef.current?.(message);
    };

    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  // Send a message to Extension Host
  const postMessage = useCallback(
    (message: WebviewToExtensionMessage) => {
      api.current.postMessage(message);
    },
    []
  );

  // Persist state across Webview visibility changes
  const setState = useCallback((state: unknown) => {
    api.current.setState(state);
  }, []);

  const getState = useCallback(() => {
    return api.current.getState();
  }, []);

  return { postMessage, setState, getState };
}

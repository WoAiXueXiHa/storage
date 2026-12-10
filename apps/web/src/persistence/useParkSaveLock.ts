import { useLayoutEffect, useRef, useState } from 'react';
import { ParkStorageAdapter } from './parkStorageAdapter';

// Readers have no mutation methods. Each writer gets its own revocable storage port.
export const parkReader: Pick<ParkStorageAdapter, 'detectLegacyV1' | 'load' | 'exportJson'> =
  new ParkStorageAdapter();

interface ParkWriter {
  storage: Pick<ParkStorageAdapter, 'save' | 'importJson' | 'loadForWriter'>;
  isCurrent: () => boolean;
  release: () => void;
}

export type ParkSaveAccess =
  { mode: 'writer'; writer: ParkWriter } | { mode: 'reader'; reason: string; canRetry: boolean };

export function useParkSaveLock() {
  const [access, setAccess] = useState<ParkSaveAccess | { mode: 'checking' }>({ mode: 'checking' });
  const [attempt, setAttempt] = useState(0);
  const lastRequest = useRef(Promise.resolve());

  useLayoutEffect(() => {
    let active = true;
    let unlock: (() => void) | undefined;
    function revoke() {
      active = false;
      unlock?.();
    }
    function release() {
      if (!active) return;
      revoke();
      setAccess({ mode: 'reader', reason: '本页已释放写入权。', canRetry: true });
    }

    async function acquire() {
      if (!active) return;
      try {
        if (!navigator.locks?.request) {
          revoke();
          setAccess({
            mode: 'reader',
            reason:
              '当前环境不支持 Web Locks。请在支持此功能的浏览器中通过 HTTPS 或 localhost 打开园区。',
            canRetry: false,
          });
          return;
        }
        await navigator.locks.request(
          'storage.park.v2',
          { mode: 'exclusive', ifAvailable: true },
          (lock) => {
            if (!active) return;
            if (!lock) {
              revoke();
              setAccess({
                mode: 'reader',
                reason: '另一页正在经营。请先在该页释放写入权或关闭该页，再尝试接管。',
                canRetry: true,
              });
              return;
            }
            return new Promise<void>((resolve) => {
              unlock = resolve;
              const storage = new ParkStorageAdapter(() => {
                if (!active) throw new Error('本页已失去存档写入权');
                return window.localStorage;
              });
              setAccess({ mode: 'writer', writer: { storage, isCurrent: () => active, release } });
            });
          },
        );
      } catch (error) {
        if (!active) return;
        revoke();
        setAccess({
          mode: 'reader',
          reason: '无法取得存档写入权：' + String(error),
          canRetry: true,
        });
      }
    }

    // StrictMode may start the second setup before the browser releases the first request.
    // Wait for our own revoked grant to finish, never queue behind another tab.
    lastRequest.current = lastRequest.current.then(acquire);
    // pagehide also covers the back/forward cache, where React stays mounted.
    window.addEventListener('pagehide', release);
    return () => {
      revoke();
      window.removeEventListener('pagehide', release);
    };
  }, [attempt]);

  function retry() {
    setAccess({ mode: 'checking' });
    setAttempt((n) => n + 1);
  }
  return { access, attempt, retry };
}

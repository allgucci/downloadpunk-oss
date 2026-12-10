import { useCallback, useEffect, useRef, useState } from 'react';
import { absoluteApiUrl, type JobView } from '../lib/api';
import { canShareVideoFiles } from '../lib/device';

export type ShareState =
  | { status: 'unsupported' }
  | { status: 'idle' }
  | { status: 'loading'; received: number; total?: number }
  | { status: 'ready'; file: File; url?: string }
  | { status: 'shared'; file: File; url?: string }
  | { status: 'error'; message: string };

/**
 * The Web Share API needs the actual file, so sharing means holding the video in memory. To keep memory use in
 * check this only happens on demand, or automatically for videos under the user's size limit. The file is
 * released as soon as the job changes or the component unmounts.
 *
 * The same in-memory file also feeds the preview player through an object URL (`objectUrl`), so a video that is
 * loaded for Save Video is never downloaded a second time for the preview. The URL points at the existing Blob (no
 * copy) and is revoked when the file is released, replaced, or the component unmounts.
 */
export function useShareFile(job: JobView | undefined, autoPrepareMaxBytes: number | null) {
  const supported = canShareVideoFiles();
  const [state, setState] = useState<ShareState>(supported ? { status: 'idle' } : { status: 'unsupported' });
  const abortRef = useRef<AbortController | null>(null);
  const jobId = job?.status === 'ready' ? job.id : undefined;
  const downloadUrl = job?.status === 'ready' ? job.downloadUrl : undefined;
  const size = job?.result?.sizeBytes;
  const fileName = job?.result?.fileName ?? 'DownloadPunk.mp4';

  // One object URL per in-memory file (shared by the preview player), created with the file and revoked as soon as
  // the file is released, replaced, dropped after an error, or the component unmounts.
  const urlRef = useRef<string | undefined>(undefined);
  const dropUrl = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = undefined;
  }, []);

  // The owning component is keyed by job id, so state starts fresh per job; abort any transfer on unmount.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      dropUrl();
    },
    [dropUrl],
  );

  /** Loads the video for sharing. Resolves true when it is ready to share. */
  const prepare = useCallback(async (): Promise<boolean> => {
    const url = absoluteApiUrl(downloadUrl, 'share-preload');
    if (!url) return false;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setState({ status: 'loading', received: 0, total: size });
    try {
      const res = await fetch(url, { signal: abort.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok || !res.body) throw new Error(res.status === 401 ? 'The link expired - reopen the result.' : `Download failed (${res.status}).`);
      const total = Number(res.headers.get('content-length')) || size;
      const reader = res.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      let lastReport = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value as Uint8Array<ArrayBuffer>);
        received += value.byteLength;
        if (received - lastReport > 512 * 1024) {
          lastReport = received;
          setState({ status: 'loading', received, total });
        }
      }
      const file = new File(chunks, fileName, { type: 'video/mp4' });
      if (abort.signal.aborted) return false;
      dropUrl();
      urlRef.current = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined;
      setState({ status: 'ready', file, url: urlRef.current });
      return true;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return false;
      setState({ status: 'error', message: (err as Error).message || 'Could not prepare the video for sharing.' });
      return false;
    }
  }, [downloadUrl, size, fileName, dropUrl]);

  // Automatic background preparation for small files so one tap opens the share sheet.
  useEffect(() => {
    if (!supported || !jobId || autoPrepareMaxBytes === null || !size || size > autoPrepareMaxBytes) return;
    void prepare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, supported, autoPrepareMaxBytes]);

  /** Must be called directly from a tap handler (iOS requires a user gesture). */
  const share = useCallback(async (title?: string): Promise<'shared' | 'cancelled' | 'retry' | 'error'> => {
    if (state.status !== 'ready' && state.status !== 'shared') return 'error';
    const { file, url } = state;
    try {
      await navigator.share({ files: [file], title: title ?? file.name });
      // The OS only tells us the share sheet completed - not which action (e.g. "Save Video") was chosen.
      setState({ status: 'shared', file, url });
      return 'shared';
    } catch (err) {
      const name = (err as Error).name;
      if (name === 'AbortError') return 'cancelled';
      if (name === 'NotAllowedError') return 'retry';
      dropUrl();
      setState({ status: 'error', message: 'The share sheet could not be opened.' });
      return 'error';
    }
  }, [state, dropUrl]);

  const release = useCallback(() => {
    abortRef.current?.abort();
    dropUrl();
    setState(supported ? { status: 'idle' } : { status: 'unsupported' });
  }, [supported, dropUrl]);

  const objectUrl = state.status === 'ready' || state.status === 'shared' ? state.url : undefined;
  return { state, prepare, share, release, supported, objectUrl };
}

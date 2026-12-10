/**
 * Saving helpers and user-facing messages. Messages never claim a video reached Photos / Gallery / Google Photos:
 * browsers only report that a share sheet closed or that a download started.
 */

export type ShareOutcome = 'shared' | 'cancelled' | 'retry' | 'error';

/** Note shown after the share sheet closes. iOS strings are unchanged from earlier versions. */
export function shareOutcomeNote(os: 'ios' | 'android', outcome: ShareOutcome): string | null {
  if (outcome === 'shared') {
    return os === 'ios'
      ? 'Share sheet completed. If you picked “Save Video”, it is in Photos.'
      : 'Share sheet completed. Android does not report which app received the video.';
  }
  if (outcome === 'retry') return os === 'ios' ? 'iOS needs one more tap - press Save Video again.' : 'Android needs one more tap - press Save Video again.';
  return null;
}

/** Where Android puts a downloaded file. Completion is not detectable for browser downloads, so say "started". */
export function androidDownloadNote(samsung: boolean): string {
  return samsung
    ? 'Download started. When it finishes, find the video in My Files › Downloads (Gallery usually lists it in its Download album).'
    : 'Download started. When it finishes, find the video in your Downloads folder (Files › Downloads); gallery apps usually list it under Download.';
}

/**
 * Saves a file that is already in memory through the browser's download manager, without a network request or a
 * navigation (so no extra browser window). The object URL is released shortly afterwards.
 */
export function downloadFile(file: File, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(file);
  const a = doc.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  doc.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // Revoking immediately can cancel the download in some browsers; a minute is ample for a local blob.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

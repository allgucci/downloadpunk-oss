import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import { detectPlatform, PLATFORM_LABEL, PLATFORMS } from '../lib/platform';
import { IconClipboard, IconX, PlatformGlyph } from './icons';


interface Props {
  busy: boolean;
  /** Returns false when the submission was ignored (duplicate / unsupported). */
  onSubmit: (text: string, opts?: { force?: boolean }) => boolean;
  /** Text to show after an external submission (e.g. ?url= launch parameter). */
  externalValue?: string;
}

export function PasteCard({ busy, onSubmit, externalValue }: Props) {
  const [value, setValue] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const debounce = useRef<number | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const detected = detectPlatform(value);

  useEffect(() => {
    if (externalValue) setValue(externalValue);
  }, [externalValue]);

  useEffect(() => () => window.clearTimeout(debounce.current), []);

  const submitNow = (text: string, force = false) => {
    window.clearTimeout(debounce.current);
    const d = detectPlatform(text);
    if (!d) {
      setHint(text.trim() ? 'That is not a supported video link (TikTok, Instagram, Facebook or X).' : null);
      return;
    }
    setHint(null);
    onSubmit(text, { force });
    inputRef.current?.blur(); // dismiss the iOS keyboard so the result is visible
  };

  // A paste fires both `paste` and `change`; the submission guard drops the duplicate.
  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (text) submitNow(text);
  };

  const handleChange = (text: string) => {
    setValue(text);
    setHint(null);
    window.clearTimeout(debounce.current);
    // Typed or autofilled links start automatically once they look complete.
    if (detectPlatform(text)) debounce.current = window.setTimeout(() => submitNow(text), 450);
  };

  const pasteFromClipboard = async () => {
    // Some Android browsers (and older WebViews) have no clipboard read API at all.
    if (typeof navigator.clipboard?.readText !== 'function') {
      setHint('This browser cannot read the clipboard. Long-press the box and choose Paste.');
      inputRef.current?.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        setHint('Your clipboard is empty.');
        return;
      }
      setValue(text);
      submitNow(text, true);
    } catch {
      setHint('Clipboard access was blocked. Long-press the box and choose Paste.');
      inputRef.current?.focus();
    }
  };

  const onFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitNow(value, true);
  };

  return (
    <section className={`panel p-4 transition-shadow ${detected ? 'panel-hot' : ''}`} aria-label="Paste a video link">
      <form onSubmit={onFormSubmit} className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="label shrink-0">Target link</span>
          <div className="flex items-center gap-1" aria-label="Supported platforms">
            {PLATFORMS.map((p) => {
              const on = detected?.platform === p;
              return (
                <span
                  key={p}
                  title={PLATFORM_LABEL[p]}
                  aria-label={PLATFORM_LABEL[p]}
                  className={`grid size-7 place-items-center rounded-lg transition ${on ? 'bg-magenta/20 text-magenta ring-1 ring-magenta/60' : 'text-dim'}`}
                >
                  <PlatformGlyph platform={p} className="size-4" />
                </span>
              );
            })}
          </div>
        </div>

        <div className="relative">
          <input
            ref={inputRef}
            type="url"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            value={value}
            onPaste={handlePaste}
            onChange={(e) => handleChange(e.target.value)}
            placeholder="Paste a video link…"
            aria-label="Video link"
            className="readout w-full rounded-xl bg-void/80 py-3.5 pl-4 pr-11 text-[16px] text-ink placeholder:font-sans placeholder:text-dim outline-none ring-1 ring-line transition focus:ring-2 focus:ring-cyan"
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                setValue('');
                setHint(null);
                inputRef.current?.focus();
              }}
              className="absolute right-1.5 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-lg text-muted active:bg-white/5"
              aria-label="Clear"
            >
              <IconX width={18} height={18} />
            </button>
          )}
        </div>

        {detected && (
          <p className="readout -mt-1 text-xs text-cyan">
            ▸ {PLATFORM_LABEL[detected.platform]} link detected{busy ? ' — processing' : ''}
          </p>
        )}
        {hint && <p className="-mt-1 text-sm text-warn">{hint}</p>}

        <button type="button" onClick={pasteFromClipboard} disabled={busy} className="btn btn-primary w-full text-[0.9rem]">
          <IconClipboard /> Paste &amp; go
        </button>
      </form>
    </section>
  );
}

/**
 * Resource settings are saved in this browser only.
 */
import { useEffect, useState } from 'react';
import { LIMITS, LIMIT_RANGES, validateLimits, type LimitsConfig } from '../lib/limits';

const MB = 1024 * 1024;

interface Props {
  limits: LimitsConfig;
  /** Current working-set usage, for the already-over-limit note. */
  currentBytes: number;
  currentPageCount: number;
  onSave: (limits: LimitsConfig) => void;
  onClose: () => void;
}

export default function LimitsDialog({ limits, currentBytes, currentPageCount, onSave, onClose }: Props) {
  const [fileMB, setFileMB] = useState(String(limits.maxFileBytes / MB));
  const [combinedMB, setCombinedMB] = useState(String(limits.maxCombinedBytes / MB));
  const [pages, setPages] = useState(String(limits.maxTotalPages));
  const [seconds, setSeconds] = useState(String(limits.maxProcessingMs / 1000));
  const [outputMB, setOutputMB] = useState(String(limits.maxOutputBytes / MB));

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const draft: LimitsConfig = {
    maxFileBytes: Math.round(Number(fileMB) * MB),
    maxCombinedBytes: Math.round(Number(combinedMB) * MB),
    maxTotalPages: Number(pages),
    maxProcessingMs: Number(seconds) * 1000,
    maxOutputBytes: Number(outputMB) * MB,
  };
  const errors = validateLimits(draft);
  const valid = errors.length === 0;
  const overLimit =
    valid && (currentBytes > draft.maxCombinedBytes || currentPageCount > draft.maxTotalPages);

  function resetToDefaults() {
    setFileMB(String(LIMITS.maxFileBytes / MB));
    setCombinedMB(String(LIMITS.maxCombinedBytes / MB));
    setPages(String(LIMITS.maxTotalPages));
    setSeconds(String(LIMITS.maxProcessingMs / 1000));
    setOutputMB(String(LIMITS.maxOutputBytes / MB));
  }

  return (
    <div className="sign-overlay">
      <div className="sign-modal limits-modal" role="dialog" aria-modal="true" aria-label="Resource limits">
        <header className="sign-modal-header">
          <div>
            <h2>Resource limits</h2>
            <p className="sign-modal-sub">Applied to the next operation — saved in this browser only</p>
          </div>
          <button className="icon-close" onClick={onClose} aria-label="Close limits" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body limits-body">
          <label className="sign-field">
            Per-file limit (MB)
            <input
              type="number"
              min={LIMIT_RANGES.maxFileBytes.min / MB}
              max={LIMIT_RANGES.maxFileBytes.max / MB}
              value={fileMB}
              onChange={(e) => setFileMB(e.target.value)}
            />
          </label>
          <label className="sign-field">
            Combined input limit (MB)
            <input
              type="number"
              min={LIMIT_RANGES.maxCombinedBytes.min / MB}
              max={LIMIT_RANGES.maxCombinedBytes.max / MB}
              value={combinedMB}
              onChange={(e) => setCombinedMB(e.target.value)}
            />
          </label>
          <label className="sign-field">
            Total pages
            <input
              type="number"
              min={LIMIT_RANGES.maxTotalPages.min}
              max={LIMIT_RANGES.maxTotalPages.max}
              value={pages}
              onChange={(e) => setPages(e.target.value)}
            />
          </label>

          <label className="sign-field">
            Processing time per operation (seconds)
            <input
              type="number"
              min={LIMIT_RANGES.maxProcessingMs.min / 1000}
              max={LIMIT_RANGES.maxProcessingMs.max / 1000}
              value={seconds}
              onChange={(e) => setSeconds(e.target.value)}
            />
          </label>
          <label className="sign-field">
            Output size per PDF (MB)
            <input
              type="number"
              min={LIMIT_RANGES.maxOutputBytes.min / MB}
              max={LIMIT_RANGES.maxOutputBytes.max / MB}
              value={outputMB}
              onChange={(e) => setOutputMB(e.target.value)}
            />
          </label>
          <p className="side-hint">
            PDF loading, building, and signing stop when time runs out. DOCX conversion checks
            time between rendering steps; a single browser rendering step cannot be interrupted.
            Output size is checked after generation, before preview or download. These are not memory limits.
          </p>

          {errors.length > 0 && (
            <ul className="limits-errors" role="alert">
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}
          {overLimit && (
            <p className="cover-warn" role="note">
              The current working set already exceeds this limit — no further files can be added
              until it is raised again or pages are removed.
            </p>
          )}
        </div>

        <footer className="sign-modal-footer">
          <button className="btn" onClick={resetToDefaults}>
            Reset to defaults
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!valid} onClick={() => onSave(draft)}>
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}

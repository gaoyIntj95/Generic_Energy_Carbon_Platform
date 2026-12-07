import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isDataYear } from '../../modules/data-management/dataYear';
import styles from './YearInput.module.css';

type YearInputProps = {
  value?: string; defaultValue?: string; onChange?: (year: string) => void;
  'aria-label'?: string; 'aria-invalid'?: boolean; id?: string; name?: string;
  required?: boolean; disabled?: boolean; readOnly?: boolean;
  allowAll?: boolean; allValue?: string; allLabel?: string; picker?: boolean;
};

export function YearInput({ value: controlled, defaultValue = '', onChange, ...props }: YearInputProps) {
  const [internal, setInternal] = useState(defaultValue);
  return <YearPicker {...props} value={controlled ?? internal} onChange={(year) => {
    if (controlled === undefined) setInternal(year);
    onChange?.(year);
  }} />;
}

function YearPicker({ value = '', onChange, 'aria-label': label = '年度', 'aria-invalid': invalid, id: triggerId,
  name, required, disabled, readOnly, allowAll = false, allValue = '', allLabel = '全部年度' }: YearInputProps) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(1);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 288 });
  const field = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null), jump = useRef<HTMLInputElement>(null);
  const focusYear = useRef<number | null>(null);
  const id = useId();
  const lastStart = Number.MAX_SAFE_INTEGER - 11;
  const close = () => { setOpen(false); setError(false); trigger.current?.focus(); };
  const show = () => {
    if (disabled || readOnly) return;
    const current = isDataYear(value) ? Number(value) : new Date().getFullYear();
    setStart(Math.min(lastStart, Math.floor((current - 1) / 12) * 12 + 1));
    setDraft(isDataYear(value) ? value : ''); setError(false); setOpen(true); focusYear.current = current;
  };
  const select = (year: string) => { setError(false); close(); onChange?.(year); };
  const commit = () => {
    const year = draft.trim();
    if (isDataYear(year)) select(year); else { setError(true); jump.current?.focus(); }
  };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(288, Math.max(0, window.innerWidth - 24));
      const height = panel.current?.getBoundingClientRect().height ?? 280;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const below = rect.bottom + 7;
      const top = below + height <= window.innerHeight - 12 ? below : Math.max(12, rect.top - height - 7);
      setPosition((old) => old.top === top && old.left === left && old.width === width ? old : { top, left, width });
    };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, error, start]);
  useEffect(() => {
    if (!open || focusYear.current === null) return;
    panel.current?.querySelector<HTMLButtonElement>(`[data-year="${focusYear.current}"]`)?.focus(); focusYear.current = null;
  }, [open, start]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!field.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) { setOpen(false); setError(false); }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return <div className={styles.picker} ref={field}>
    <button id={triggerId} type="button" ref={trigger} className={styles.trigger} aria-label={`选择${label}`} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? id : undefined} aria-required={required} aria-invalid={invalid || error}
      aria-describedby={error ? `${id}-error` : undefined} disabled={disabled || readOnly} onClick={() => open ? close() : show()}>
      <span>{isDataYear(value) ? <>{value}<span className={styles.suffix}>年</span></> : allowAll ? allLabel : '请选择年度'}</span>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 11h18M7 15h3M14 15h3" /></svg>
    </button>
    {(name || required) && <input className={styles.formValue} aria-hidden="true" tabIndex={-1} name={name} autoComplete="off" value={value}
      required={required} disabled={disabled} onChange={() => {}} onInvalid={(event) => { event.preventDefault(); show(); setError(true); }} />}
    {open && createPortal(<div id={id} ref={panel} className={styles.panel} style={position} role="dialog" aria-label={`选择${label}`} onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Tab') {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input')];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <div className={styles.panelHeader}>
        <button type="button" aria-label="上一组年份" disabled={start === 1} onClick={() => setStart(Math.max(1, start - 12))}>‹</button>
        <strong aria-live="polite">{start}—{start + 11}</strong>
        <button type="button" aria-label="下一组年份" disabled={start === lastStart} onClick={() => setStart(Math.min(lastStart, start + 12))}>›</button>
      </div>
      {allowAll && <button type="button" className={styles.allYears} onClick={() => select(allValue)}>{allLabel}</button>}
      <div className={styles.years}>{Array.from({ length: 12 }, (_, index) => String(start + index)).map((year, index) => <button type="button" key={year}
        data-year={year} aria-pressed={year === value} onClick={() => select(year)} onKeyDown={(event) => {
          const movement: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
          if (!(event.key in movement) && event.key !== 'Home' && event.key !== 'End') return;
          event.preventDefault(); let next = event.key === 'Home' ? 0 : event.key === 'End' ? 11 : index + movement[event.key]; let group = start;
          if (next < 0 && start > 1) { group = Math.max(1, start - 12); next += 12; }
          if (next > 11 && start < lastStart) { group = Math.min(lastStart, start + 12); next -= 12; }
          next = Math.max(0, Math.min(11, next));
          if (group !== start) { focusYear.current = group + next; setStart(group); }
          else panel.current?.querySelector<HTMLButtonElement>(`[data-year="${group + next}"]`)?.focus();
        }}>{year}</button>)}</div>
      <div className={styles.jump}>
        <input ref={jump} data-year-input aria-label={label} name="target-year" type="text" inputMode="numeric" autoComplete="off" spellCheck={false}
          value={draft} aria-invalid={error} aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => { setDraft(event.target.value); setError(false); }}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} />
        <button type="button" onClick={commit}>跳转年度</button>
      </div>
      {error && <p id={`${id}-error`} className={styles.error} role="alert">请输入正整数年度，当前年度未改变</p>}
    </div>, document.body)}
  </div>;
}

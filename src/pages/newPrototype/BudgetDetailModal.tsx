import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './PrototypeUI';
import ui from './BudgetAssistantResult.module.css';

/** Portal keeps auxiliary queries out of the drawer's scroll layout. */
export function BudgetDetailModal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { ref.current?.querySelector('[role="dialog"]')?.setAttribute('aria-label', title); }, [title]);
  return createPortal(<div ref={ref} className={ui.queryModal} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') onClose();
    if (event.key === 'Tab') {
      const controls = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}><Modal title={title} onClose={onClose} width={760} footer={<button type="button" onClick={onClose}>关闭</button>}>
    {children}
  </Modal></div>, document.body);
}

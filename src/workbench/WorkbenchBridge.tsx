import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { requirementForLocation, requirements, resolveRequirementPath, validPagePath } from './requirements';

export function WorkbenchBridge() {
  const location = useLocation();
  const navigate = useNavigate();
  const requested = useRef<{ id: string; requestId?: string } | null>(null);

  useEffect(() => {
    if (window.parent === window || !document.referrer) return;
    const referrer = new URL(document.referrer);
    if (referrer.origin !== window.location.origin || !referrer.pathname.endsWith('/workbench.html')) return;
    let inspecting = false;
    const requirement = requirementForLocation(location.pathname, location.search);
    const surface = document.querySelector<HTMLElement>('[aria-label="页面内容"]');
    if (surface && requirement) surface.dataset.prd = requirement.id;
    const style = document.createElement('style');
    style.textContent = '.wb-selected{outline:2px solid #009b68!important;outline-offset:-2px}body.wb-inspect [data-prd]{cursor:crosshair!important}body.wb-inspect [data-prd]:hover{outline:2px dashed #009b68!important;outline-offset:-2px}';
    document.head.append(style);
    const send = (message: object) => window.parent.postMessage({ source: 'prd-prototype', protocol: 2, ...message }, window.location.origin);
    const controls = () => [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('main input, main select, main textarea')];
    const conditions = () => controls().filter((control) => !['password', 'file', 'hidden'].includes(control.type) && control.value && control.getClientRects().length).slice(0, 12).map((control) => {
      const name = control.getAttribute('aria-label') ?? control.closest('label')?.querySelector('span')?.textContent ?? control.getAttribute('placeholder') ?? '筛选项';
      const value = control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent : control.value;
      return name.trim() + '：' + String(value).trim();
    });
    const measure = () => ({ contentWidth: Math.max(1280, document.documentElement.scrollWidth), conditions: conditions(), regions: [...new Set([...document.querySelectorAll<HTMLElement>('[data-prd]')].filter((element) => element.getClientRects().length).map((element) => element.dataset.prd))] });
    const announce = () => {
      const target = requested.current;
      const wanted = requirements.find((item) => item.id === target?.id);
      const matches = wanted && (wanted.id === requirement?.id || wanted.parentId === requirement?.id);
      send({ type: 'route', id: matches ? target!.id : requirement?.id, requestId: target?.requestId, pathname: location.pathname, search: location.search, ...measure() });
      if (matches) { highlight(target!.id); requested.current = null; }
    };
    const clear = () => document.querySelectorAll('.wb-selected').forEach((element) => element.classList.remove('wb-selected'));
    const highlight = (id: string, clicked?: Element) => {
      clear();
      const targets = [...document.querySelectorAll<HTMLElement>('[data-prd]')].filter((element) => element.dataset.prd === id);
      targets.forEach((target) => target.classList.add('wb-selected'));
      (clicked ?? targets[0])?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      return targets.length;
    };
    let values = new Map<Element, { value: string; checked: boolean }>();
    const setInspect = (enabled: boolean) => {
      inspecting = enabled;
      document.body.classList.toggle('wb-inspect', enabled);
      values = enabled ? new Map(controls().map((control) => [control, { value: control.value, checked: control instanceof HTMLInputElement && control.checked }])) : new Map();
      if (!enabled) clear();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.source !== 'prd-workbench') return;
      const message = event.data;
      if (message.type === 'ready') announce();
      if (message.type === 'inspect') setInspect(Boolean(message.value));
      if (message.type === 'context') send({ type: 'context', ...measure() });
      if (message.type === 'select') {
        const target = requirements.find((item) => item.id === message.id);
        if (!target) return;
        let path: string;
        try {
          path = message.path ?? resolveRequirementPath(target.id, location.pathname + location.search);
          const parsed = new URL(path, window.location.origin);
          const pageId = requirementForLocation(parsed.pathname, parsed.search)?.id;
          if (!validPagePath(path) || pageId !== (target.parentId ?? target.id)) throw new Error('当前页面与需求不对应。');
        } catch (error) {
          send({ type: 'rejected', requestId: message.requestId, text: error instanceof Error ? error.message : String(error) });
          return;
        }
        if ((target.id === requirement?.id || target.parentId === requirement?.id) && path === location.pathname + location.search) {
          const count = highlight(target.id);
          send({ type: 'selected', id: target.id, requestId: message.requestId, count, ...measure() });
        } else {
          try {
            requested.current = { id: target.id, requestId: message.requestId };
            void navigate(path);
          } catch (error) {
            send({ type: 'rejected', requestId: message.requestId, text: error instanceof Error ? error.message : String(error) });
          }
        }
      }
    };
    const inspectEvent = (event: Event) => {
      if (!inspecting || !(event.target instanceof Element)) return;
      if (event instanceof KeyboardEvent && event.type === 'keydown' && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setInspect(false);
        send({ type: 'inspect-exit' });
        return;
      }
      const target = event.target;
      if (!target.closest('main, [data-prd], [role="dialog"]')) return;
      if (event instanceof KeyboardEvent && event.type === 'keydown') {
        if (event.key === 'Tab' || ['PageUp', 'PageDown'].includes(event.key)) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const previous = values.get(target);
      if (previous && (event.type === 'input' || event.type === 'change') && 'value' in target) {
        (target as HTMLInputElement).value = previous.value;
        if (target instanceof HTMLInputElement) target.checked = previous.checked;
      }
      if (event.type === 'click' || event instanceof KeyboardEvent && ['Enter', ' '].includes(event.key)) {
        const region = target.closest<HTMLElement>('[data-prd]') ?? surface;
        if (region?.dataset.prd) { highlight(region.dataset.prd, region); send({ type: 'select', id: region.dataset.prd, ...measure() }); }
      }
    };
    const blockedEvents = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'keydown', 'beforeinput', 'input', 'change', 'submit', 'dragstart', 'drop', 'touchstart'];
    blockedEvents.forEach((name) => document.addEventListener(name, inspectEvent, { capture: true, passive: false }));
    window.addEventListener('message', onMessage);
    const updateContext = () => { if (!inspecting) send({ type: 'context', ...measure() }); };
    document.addEventListener('change', updateContext);
    const observer = new MutationObserver(() => send({ type: 'context', ...measure() }));
    observer.observe(document.body, { childList: true, subtree: true });
    const heartbeat = window.setInterval(() => send({ type: 'heartbeat', ...measure() }), 1500);
    announce();
    return () => {
      window.clearInterval(heartbeat);
      observer.disconnect();
      window.removeEventListener('message', onMessage);
      document.removeEventListener('change', updateContext);
      blockedEvents.forEach((name) => document.removeEventListener(name, inspectEvent, true));
      document.body.classList.remove('wb-inspect');
      clear();
      if (surface) delete surface.dataset.prd;
      style.remove();
    };
  }, [location.pathname, location.search, navigate]);

  return null;
}

import { readdirSync, readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

it('returns through linked documents to the original PRD section and scroll position', async () => {
  const originalUrl = location.href;
  const originalState = history.state;
  vi.spyOn(window, 'setInterval').mockImplementation(() => 0);
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('开发服务未连接')));
  document.body.innerHTML = readFileSync('workbench.html', 'utf8');
  const page = '/asset-strategy/balance';
  history.replaceState({}, '', '/workbench.html?' + new URLSearchParams({ page, req: 'REQ-AI-BALANCE' }));
  try {
    await import('../src/workbench/main');
    const pane = document.getElementById('document')!;
    const back = document.getElementById('backToDocument') as HTMLButtonElement;
    const mode = document.getElementById('documentMode') as HTMLSelectElement;
    const prototype = document.querySelector('iframe')!;
    const prototypeUrl = prototype.src;
    const findReference = (prefix: string) => {
      const link = [...pane.querySelectorAll<HTMLAnchorElement>('a')].find((item) =>
        decodeURIComponent(new URL(item.href).pathname).includes('/docs/' + prefix));
      expect(link).toBeDefined();
      return link!;
    };
    const checklist = readdirSync('docs').find((file) => file.startsWith('43-'))!;
    const nextReference = document.createElement('a');
    nextReference.href = '/docs/' + encodeURIComponent(checklist);

    expect(back.hidden).toBe(true);
    pane.scrollTop = 240;
    findReference('41-').click();
    expect(back.hidden).toBe(false);
    expect(mode.value).toBe('full');
    expect(pane.querySelector('h1')).toHaveTextContent('业务规则与计算口径');
    expect(pane.scrollTop).toBe(0);

    pane.scrollTop = 120;
    pane.append(nextReference);
    nextReference.click();
    expect(pane.querySelector('h1')).toHaveTextContent('测试验收清单');
    back.click();
    await vi.waitFor(() => expect(pane.querySelector('h1')).toHaveTextContent('业务规则与计算口径'));
    expect(back.hidden).toBe(false);
    expect(pane.scrollTop).toBe(120);

    back.click();
    await vi.waitFor(() => expect(pane.querySelector('#REQ-AI-BALANCE')).not.toBeNull());
    expect(back.hidden).toBe(true);
    expect(mode.value).toBe('page');
    expect(pane.scrollTop).toBe(240);
    expect(prototype.src).toBe(prototypeUrl);
    expect(new URL(location.href).searchParams.get('req')).toBe('REQ-AI-BALANCE');

    history.forward();
    await vi.waitFor(() => expect(pane.querySelector('h1')).toHaveTextContent('业务规则与计算口径'));
    expect(back.hidden).toBe(false);
    expect(pane.scrollTop).toBe(120);
  } finally {
    history.replaceState(originalState, '', originalUrl);
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

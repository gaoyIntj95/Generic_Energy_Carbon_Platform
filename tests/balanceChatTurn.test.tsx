import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BalanceChatTurn } from '../src/pages/newPrototype/BalanceChatTurn';

it('按回答渲染标题、步骤及对比表，展开本轮依据并复制原回答', async () => {
  const host=document.createElement('div');
  const root=createRoot(host);
  const writeText=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator',{clipboard:{writeText}});
  const answer='### 核查路径\n\n1. **对齐计量期间**\n2. 复核去向\n\n|对象|读数|\n|---|---|\n|总表|待核实|';
  try {
    await act(async()=>root.render(<BalanceChatTurn message={{text:'怎么核查？',answer,attachments:[],sources:[{id:'E1',label:'能源分配记录'}]}} historical={false} attachmentSize={String}/>));
    expect(host.querySelector('h4')?.textContent).toBe('核查路径');
    expect(host.querySelector('ol strong')?.textContent).toBe('对齐计量期间');
    expect(host.querySelectorAll('tbody td')).toHaveLength(2);
    const evidence=host.querySelector<HTMLButtonElement>('button[aria-controls]')!;
    expect(evidence.getAttribute('aria-expanded')).toBe('false');
    await act(async()=>evidence.click());
    expect(host.querySelector('ul:not([hidden])')?.textContent).toBe('能源分配记录');
    await act(async()=>host.querySelectorAll('button')[1].click());
    expect(writeText).toHaveBeenCalledWith(answer);
    expect(host.querySelector('[role=status]')?.textContent).toBe('已复制');
    await act(async()=>root.render(<BalanceChatTurn message={{text:'请研判「动力中心」',answer:'需核对计量范围。\n来源记录 v11-er-46、v11-er-47。',mode:'local',attachments:[]}} historical attachmentSize={String}/>));
    expect(host.querySelector('table, ol, button[aria-controls]')).toBeNull();
    expect(host.textContent).toContain('历史回答');
    expect(host.textContent).toContain('需核对计量范围。');
    expect(host.textContent).not.toContain('v11-er-46');
  } finally {
    await act(async()=>root.unmount());
    vi.unstubAllGlobals();
  }
});

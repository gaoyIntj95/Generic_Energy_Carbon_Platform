import assistantStyles from './BalanceAiAssistant.module.css';

export function AssistantIcon() {
  return <span className={assistantStyles.avatar} aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="M16 5v4M8 15H5v7h3m16-7h3v7h-3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="16" cy="4" r="2" fill="currentColor" /><rect x="8" y="9" width="16" height="17" rx="6" fill="currentColor" /><circle cx="12.5" cy="17" r="1.5" fill="white" /><circle cx="19.5" cy="17" r="1.5" fill="white" /><path d="M13 22h6" stroke="white" strokeWidth="1.5" strokeLinecap="round" /></svg></span>;
}

const assistantShortcuts = [
  { tab: 'chat', title: '智能对话', icon: 'M4 5h16v11H9l-5 4V5Zm4 5h.01M12 10h.01M16 10h.01' },
  { tab: 'report', title: '诊断报告', icon: 'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6' },
] as const;

export function AiAssistantEntry({ requirementId, title, description, chatTitle = '智能对话', chatDetail, reportDetail, onOpen, onStart }: {
  requirementId?: string;
  title: string;
  description: string;
  chatTitle?: string;
  chatDetail: string;
  reportDetail: string;
  onOpen?: (tab: 'chat' | 'report') => void;
  onStart: () => void;
}) {
  return (
    <section data-prd={requirementId} className={assistantStyles.entry} aria-label={`${title}入口`}>
      <div className={assistantStyles.entryIntro}>
        <AssistantIcon />
        <div className={assistantStyles.entryCopy}>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
      </div>
      <div className={assistantStyles.entryControls}>
        <div className={assistantStyles.shortcuts}>
          {assistantShortcuts.map((shortcut) => {
            const content = <>
              <span className={assistantStyles.shortcutIcon} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={shortcut.icon} /></svg></span>
              <span><strong>{shortcut.tab === 'chat' ? chatTitle : shortcut.title}</strong><small>{shortcut.tab === 'chat' ? chatDetail : reportDetail}</small></span>
            </>;
            return onOpen
              ? <button key={shortcut.tab} type="button" className={assistantStyles.shortcut} aria-haspopup="dialog" onClick={() => onOpen(shortcut.tab)}>{content}</button>
              : <div key={shortcut.tab} className={assistantStyles.shortcut}>{content}</div>;
          })}
        </div>
        <button className={`${assistantStyles.primary} ${assistantStyles.entryPrimary}`} type="button" aria-haspopup="dialog" onClick={onStart}>开始智能分析</button>
      </div>
    </section>
  );
}

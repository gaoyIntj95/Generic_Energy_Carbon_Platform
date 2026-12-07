import { useId, useMemo, useState } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import type { AssistantMessage } from './assistantConversationHistory';
import type { BalanceSupplement } from '../../modules/energy-efficiency/balanceAiContract';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import styles from './BalanceChatTurn.module.css';

const markdown = new Marked({
  gfm: true, breaks: true,
  renderer: {
    html: () => '',
    image: () => '',
    heading(token) { return '<h4>' + this.parser.parseInline(token.tokens) + '</h4>'; },
    link(token) { return this.parser.parseInline(token.tokens); },
  },
});

type Turn = {
  text: string;
  answer: string;
  mode?: string;
  attachments: AssistantMessage['attachments'];
  sources?: Array<{id:string; label:string}>;
  supplement?: BalanceSupplement;
};

export function BalanceChatTurn({message, historical, attachmentSize, assistantName = 'AI能效优化助手', corrected, onCorrect}:{
  message:Turn; historical:boolean; attachmentSize:(bytes:number)=>string; assistantName?:string; corrected?:boolean; onCorrect?:()=>void;
}) {
  const answer = message.mode === 'local' && message.text.startsWith('请研判「')
    ? message.answer.replace(/\n来源记录 [A-Za-z0-9_.:-]+(?:、[A-Za-z0-9_.:-]+)*。\s*$/, '')
    : message.answer;
  return <article className={styles.turn}>
    {historical && <small>历史回答 · 基于此前分析</small>}
    <div className={styles.question} aria-label={message.supplement ? '现场说明' : '用户问题'}>{message.text}
      {message.supplement && <small>{message.supplement.object} · {message.supplement.period} · {corrected ? '关联已更正' : message.supplement.status}
        {message.supplement.provider !== '未注明' && ' · 提供者 ' + message.supplement.provider} · 来源 {message.supplement.source}</small>}
      {message.attachments.map(file=><small key={file.id}>{file.fileName} · {attachmentSize(file.size)}</small>)}</div>
    <AssistantReply answer={answer} mode={message.mode} sources={message.sources} assistantName={assistantName} />
    {onCorrect && !corrected && !historical && <button type="button" className={styles.correct} onClick={onCorrect}>更正关联</button>}
    {message.attachments.map(file => file.preview && <details key={file.id} className={styles.logEvidence}>
      <summary>查看附件预览 · {file.fileName}</summary>
      {file.preview.notices.map(notice => <p key={notice}>{notice}</p>)}
      <ul>{file.preview.excerpts.map(row => <li key={row.location}><b>{row.location}</b> · {row.text}</li>)}</ul>
    </details>)}
    {message.supplement?.operatingLog && <details className={styles.logEvidence}><summary>查看台账摘录</summary>
      <ul>{message.supplement.operatingLog.excerpts.map(row => <li key={row.location}><b>{row.location}</b> · {row.text}</li>)}</ul>
    </details>}
  </article>;
}

export function AssistantReply({ answer, mode, sources: references, assistantName }: {
  answer: string;
  mode?: string;
  sources?: Turn['sources'];
  assistantName: string;
}) {
  const [expanded,setExpanded]=useState(false);
  const [copyStatus,setCopyStatus]=useState('');
  const evidenceId=useId();
  const body=useMemo(()=>DOMPurify.sanitize(markdown.parse(answer,{async:false}),{
    ALLOWED_TAGS:['p','br','strong','em','del','h4','ul','ol','li','table','thead','tbody','tr','th','td','blockquote','code','pre'],
    ALLOWED_ATTR:['start'],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
  }),[answer]);
  const sources=[...new Set(references?.map(source=>source.label).filter(Boolean))];
  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(answer);
      setCopyStatus('已复制');
    } catch {
      setCopyStatus('复制失败，可选中正文手动复制。');
    }
  }
  return <div className={styles.reply} role="group" aria-label={assistantName + '回答'}>
    <span className={styles.avatar}><BalanceDrawerIcon name="assistant"/></span>
    <div className={styles.content}>
      <header><strong>{assistantName}</strong>{mode==='local' && <small>基础分析</small>}</header>
      <div className={styles.prose} dangerouslySetInnerHTML={{__html:body}}/>
      <div className={styles.actions}>
        {sources.length>0 && <button type="button" aria-expanded={expanded} aria-controls={evidenceId} onClick={()=>setExpanded(!expanded)}>
          <BalanceDrawerIcon name="database"/>{expanded?'收起回答依据':'查看回答依据'}（{sources.length}）</button>}
        <button type="button" onClick={()=>void copyAnswer()}><BalanceDrawerIcon name="copy"/>复制回答</button>
        <span role="status">{copyStatus}</span>
      </div>
      {sources.length>0 && <ul id={evidenceId} hidden={!expanded} className={styles.evidence}>{sources.map(label=><li key={label}>{label}</li>)}</ul>}
    </div>
  </div>;
}

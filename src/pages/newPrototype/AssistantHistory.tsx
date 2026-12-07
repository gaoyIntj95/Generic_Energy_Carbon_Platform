import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import { BalanceChatTurn } from './BalanceChatTurn';
import { Button } from './PrototypeUI';
import { historyComparisonPeriod, historyScenarioLabel, requestRecordAnswer, type AssistantConversationRecord,
  type AssistantHistoryCursor, type AssistantHistoryPage, type AssistantMessagePage } from './assistantConversationHistory';
import type { BudgetScenarioContext } from '../../modules/energy-efficiency/budgetAnalysis';
import styles from './BalanceAiAssistant.module.css';

interface Props {
  records: AssistantConversationRecord[];
  title: string;
  formatSize: (bytes: number) => string;
  current: Pick<AssistantConversationRecord, 'kind' | 'period' | 'scope' | 'fingerprint' | 'comparisonPeriod'>;
  onSave: (record: AssistantConversationRecord) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  onReturn: () => void;
  onAnalyze: (scenario?: BudgetScenarioContext['kind']) => void;
  onApplyScope?: (record: AssistantConversationRecord) => (() => void) | undefined;
  analysisBusy: boolean;
  reportIds: string[];
  onReport: (analysisId: string) => void;
  serverOrganization?: string;
  onSavedReport?: (record: AssistantConversationRecord) => void;
}

function recordScope(record: AssistantConversationRecord) {
  const type = record.kind === 'energy' ? '用能预算' : record.kind === 'carbon' ? '碳排放预算' : '';
  const comparison = historyComparisonPeriod(record);
  return [record.organization, record.scope === record.organization ? '' : record.scope, record.period,
    comparison ? '基期 ' + comparison : '', type, historyScenarioLabel(record.scenario, record.kind)].filter(Boolean).join(' · ');
}

const activityTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function AssistantHistory({ records, title, formatSize, current, onSave, onUnsavedChange, onReturn, onAnalyze, onApplyScope,
  analysisBusy, reportIds, onReport, serverOrganization, onSavedReport }: Props) {
  const [selectedId, setSelectedId] = useState('');
  const [showAnalyses, setShowAnalyses] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [filters, setFilters] = useState({ period: '', object: '' });
  const [page, setPage] = useState<AssistantHistoryPage>({ records: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const query = useRef(0);
  const listScroller = useRef<HTMLDivElement>(null);
  const listScrollTop = useRef(0);
  const selected = (page.records.find(record => record.id === selectedId) ?? records.find(record => record.id === selectedId));

  useEffect(() => { heading.current?.focus(); }, [selectedId]);
  useLayoutEffect(() => {
    if (!selectedId && listScroller.current) listScroller.current.scrollTop = listScrollTop.current;
  }, [selectedId]);

  useEffect(() => {
    if (!serverOrganization) return;
    const id = ++query.current;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setLoading(true);
      setError('');
      requestAssistant<AssistantHistoryPage>('history', { organization: serverOrganization, ...filters })
        .then(result => { if (active && query.current === id) setPage(result); })
        .catch(() => { if (active && query.current === id) setError('分析记录加载失败。'); })
        .finally(() => { if (active && query.current === id) setLoading(false); });
    });
    return () => { active = false; };
  }, [filters, serverOrganization, retry]);

  async function loadMore(cursor: AssistantHistoryCursor) {
    const id = ++query.current;
    setLoading(true);
    setError('');
    try {
      const result = await requestAssistant<AssistantHistoryPage>('history', { organization: serverOrganization, ...filters, cursor });
      if (query.current === id) setPage(currentPage => ({ ...result,
        records: [...currentPage.records, ...result.records.filter(record => !currentPage.records.some(item => item.id === record.id))],
      }));
    } catch {
      if (query.current === id) setError('更早的分析记录加载失败。');
    } finally { if (query.current === id) setLoading(false); }
  }

  function renderRecords(items: AssistantConversationRecord[]) {
    return <ul className={styles.historyList}>{items.map((record) => <li key={record.id}>
      <button type="button" onClick={() => setSelectedId(record.id)}>
        <strong className={styles.historyExcerpt}>{record.firstQuestion || record.messages[0]?.text || record.summary || '查看分析结果'}</strong>
        <span>最近活动 {activityTime.format(record.updatedAt)}</span>
        <span className={styles.historyScope}>{recordScope(record)}{record.revision !== undefined && ' · 修订 ' + record.revision}</span>
      </button>
    </li>)}</ul>;
  }

  const legacy = records.filter(record => !record.serverSaved && record.period.replace(/\s/g, '').includes(filters.period.replace(/\s/g, ''))
    && (record.scope.includes(filters.object) || record.summary.includes(filters.object)));
  const ordered = [...page.records, ...legacy].sort((left, right) => right.updatedAt - left.updatedAt);
  const withQuestions = ordered.filter(record => record.firstQuestion || record.messages.length);
  const analysisOnly = ordered.filter(record => !record.firstQuestion && !record.messages.length);

  return <section className={styles.historyView}>
    <div className={styles.historyHeading}>
      <h3 ref={heading} tabIndex={-1}>{selected ? '历史对话' : '分析记录'}</h3>
      {!selected && <Button onClick={onReturn}>返回当前对话</Button>}
    </div>
    {selected ? <HistoryDetail key={selected.id} record={selected} current={current} title={title} formatSize={formatSize}
      onSave={record => {
        onSave(record);
        if (record.serverSaved) setPage(previous => ({ ...previous, records: previous.records.map(item => item.id === record.id ? {
          ...item, firstQuestion: record.firstQuestion, updatedAt: record.updatedAt,
        } : item) }));
      }} onUnsavedChange={onUnsavedChange} onReturn={onReturn} onBack={() => setSelectedId('')} onAnalyze={onAnalyze}
      applyScope={onApplyScope?.(selected)} analysisBusy={analysisBusy}
      onReport={(selected.budgetVersion || (selected.serverSaved && selected.reportAvailable)) && onSavedReport ? () => onSavedReport(selected) :
        reportIds.includes(selected.analysisId) && (!selected.scenario || selected.scenario.kind === 'baseline')
          ? () => onReport(selected.analysisId) : undefined} />
      : <div className={styles.historyListScroll} ref={listScroller} onScroll={event => { listScrollTop.current = event.currentTarget.scrollTop; }}>
        {serverOrganization ? <form className={styles.historyFilters} onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          setPage({ records: [] });
          setFilters({ period: String(data.get('period') ?? '').trim(), object: String(data.get('object') ?? '').trim() });
        }}>
          <label>分析期间<input name="period" defaultValue={filters.period} placeholder="例如 2026 年 6 月" /></label>
          <label>用能对象<input name="object" defaultValue={filters.object} placeholder="输入对象名称" /></label>
          <Button type="submit">筛选</Button>
        </form> : <p className={styles.historyMeta}>记录保存在此浏览器。</p>}
        {withQuestions.length ? renderRecords(withQuestions)
          : !loading && !error && <p className={styles.historyEmpty}>{analysisOnly.length ? '暂无已完成问答。' : '暂无匹配的分析记录。'}</p>}
        {analysisOnly.length > 0 && <details className={styles.historyAnalysisOnly} open={showAnalyses}
          onToggle={(event) => setShowAnalyses(event.currentTarget.open)}>
          <summary>仅分析（{analysisOnly.length}）</summary>
          {renderRecords(analysisOnly)}
        </details>}
        {loading && <p role="status" className={styles.historyMeta}>正在加载分析记录…</p>}
        {error && <p role="alert" className={styles.historyMeta}>{error}</p>}
        {page.next && <Button disabled={loading} onClick={() => void loadMore(page.next!)}>加载更多记录</Button>}
        {error && !page.next && <Button onClick={() => setRetry(value => value + 1)}>重试加载</Button>}
      </div>}
  </section>;
}

interface DetailProps extends Pick<Props, 'current' | 'title' | 'formatSize' | 'onSave' | 'onUnsavedChange' | 'onReturn' | 'onAnalyze' | 'analysisBusy'> {
  record: AssistantConversationRecord;
  onBack: () => void;
  onReport?: () => void;
  applyScope?: () => void;
}

function HistoryDetail({ record, current, title, formatSize, onSave, onUnsavedChange, onReturn, onBack, onAnalyze, onReport, applyScope, analysisBusy }: DetailProps) {
  const [verification, setVerification] = useState<'checking' | 'ready' | 'expired' | 'basis-changed' | 'scenario-changed' | 'unknown'>('checking');
  const [check, setCheck] = useState(0);
  const [resumed, setResumed] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [unsaved, setUnsaved] = useState<AssistantConversationRecord>();
  const [messagePage, setMessagePage] = useState<AssistantMessagePage>();
  const [messageLoading, setMessageLoading] = useState(false);
  const [messageError, setMessageError] = useState('');
  const [messageCheck, setMessageCheck] = useState(0);
  const [visibleCount, setVisibleCount] = useState(20);
  const [showLatest, setShowLatest] = useState(false);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const endOfConversation = useRef<HTMLDivElement>(null);
  const messageScroller = useRef<HTMLDivElement>(null);
  const messageScrollAnchor = useRef<{ height: number; top: number }>(undefined);
  const keepPositionAfterReply = useRef(false);
  const inFlight = useRef(false);
  const sameComparison = record.kind !== 'cost' || !record.period.endsWith('月')
    || (historyComparisonPeriod(record)?.replace(/\s/g, '') ?? '') === (current.comparisonPeriod?.replace(/\s/g, '') ?? '');
  const samePeriod = record.period.replace(/\s/g, '') === current.period.replace(/\s/g, '');
  const sameScope = record.scope === current.scope && samePeriod && record.kind === current.kind && sameComparison;
  const currentFingerprint = current.fingerprint;
  const cachedBasisMatches = record.fingerprint === currentFingerprint;
  const sameBasis = record.serverSaved ? verification !== 'basis-changed' : cachedBasisMatches;
  const recordId = record.analysisId;
  const serverSaved = record.serverSaved;
  const scenario = record.scenario;
  const expectedScenario = record.scenarioKey;

  useEffect(() => {
    if (!sameScope || (!serverSaved && !cachedBasisMatches) || scenario?.pending) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setVerification('checking');
      requestAssistant<{ available: boolean; scenarioKey?: string; basisChanged?: boolean }>('conversation-status', {
        analysisId: recordId, scenarioContext: scenario, ...(serverSaved ? { fingerprint: currentFingerprint } : {}),
      }).then((result) => {
        if (active) setVerification(!result.available ? 'expired' : result.basisChanged ? 'basis-changed' : result.scenarioKey !== expectedScenario ? 'scenario-changed' : 'ready');
      }).catch(() => { if (active) setVerification('unknown'); });
    });
    return () => { active = false; };
  }, [sameScope, cachedBasisMatches, currentFingerprint, recordId, serverSaved, scenario, expectedScenario, check]);

  useEffect(() => {
    if (!serverSaved) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setMessageLoading(true);
      setMessageError('');
      requestAssistant<AssistantMessagePage>('history-messages', { analysisId: recordId })
        .then(result => { if (active) setMessagePage(result); })
        .catch(() => { if (active) setMessageError('历史问答加载失败。'); })
        .finally(() => { if (active) setMessageLoading(false); });
    });
    return () => { active = false; };
  }, [serverSaved, recordId, messageCheck]);

  useLayoutEffect(() => {
    const anchor = messageScrollAnchor.current;
    const scroller = messageScroller.current;
    if (!anchor || !scroller) return;
    scroller.scrollTop = anchor.top + scroller.scrollHeight - anchor.height;
    messageScrollAnchor.current = undefined;
  }, [messagePage, visibleCount]);

  async function loadOlderMessages() {
    const scroller = messageScroller.current;
    if (!serverSaved) {
      if (scroller) messageScrollAnchor.current = { height: scroller.scrollHeight, top: scroller.scrollTop };
      setVisibleCount(count => count + 20);
      return;
    }
    if (!messagePage?.before || messageLoading) return;
    setMessageLoading(true);
    setMessageError('');
    try {
      const page = await requestAssistant<AssistantMessagePage>('history-messages', { analysisId: recordId, before: messagePage.before });
      if (scroller) messageScrollAnchor.current = { height: scroller.scrollHeight, top: scroller.scrollTop };
      setMessagePage(previous => ({ ...page, messages: [...page.messages, ...(previous?.messages ?? [])] }));
    } catch {
      setMessageError('更早的消息加载失败。');
    } finally { setMessageLoading(false); }
  }

  useEffect(() => { if (resumed) input.current?.focus(); }, [resumed]);
  const hasUnsavedContent = Boolean(draft.trim() || unsaved);
  useEffect(() => {
    onUnsavedChange(hasUnsavedContent);
    return () => onUnsavedChange(false);
  }, [hasUnsavedContent, onUnsavedChange]);

  function save(recordToSave: AssistantConversationRecord) {
    try {
      onSave(recordToSave);
      setUnsaved(undefined);
      setError('');
    } catch {
      setUnsaved(recordToSave);
      setError('回答尚未保存到此浏览器，请重试保存。');
    }
  }

  function navigate(action: () => void) {
    if (draft.trim() || unsaved) setLeave(() => action);
    else action();
  }

  async function send() {
    const text = draft.trim();
    if (!text || inFlight.current || unsaved || !sameScope || !sameBasis || verification !== 'ready' ||
      (serverSaved && (!messagePage || messageLoading))) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      const result = await requestRecordAnswer(serverSaved ? { ...record, fingerprint: currentFingerprint, messages: messagePage!.messages } : record, text);
      const scroller = messageScroller.current;
      if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 100) {
        keepPositionAfterReply.current = true;
        setShowLatest(true);
      }
      setDraft('');
      if (serverSaved) setMessagePage(previous => ({ ...previous, messages: result.messages }));
      save(result);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '本次问答未完成，请重试。';
      setError(message);
      if (message.includes('情景已更新')) setVerification('scenario-changed');
      else if (message.includes('数据依据已更新')) setVerification('basis-changed');
      else if (message.includes('已失效')) setVerification('expired');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const ready = sameScope && sameBasis && !scenario?.pending && verification === 'ready';
  const originalScenario = scenario && scenario.kind !== 'baseline' ? scenario.kind : undefined;
  const scenarioLabel = originalScenario && historyScenarioLabel({ kind: originalScenario, pending: false }, record.kind);
  const needsAnalysis = sameScope && (!sameBasis || scenario?.pending || verification === 'expired' || verification === 'scenario-changed');
  const status = !sameScope ? (applyScope ? '应用上方记录的范围后核验原分析。返回当前对话时会恢复切换前的范围和草稿。' : '请在业务页切回上方记录的范围，再打开记录核验。')
    : !sameBasis ? '原分析的数据依据已更新。'
      : scenario?.pending ? '原情景尚未完成试算。'
        : verification === 'checking' ? '正在核验分析依据…'
          : verification === 'expired' ? '原分析已失效，仍可回看这段对话。'
            : verification === 'scenario-changed' ? '原试算结果已更新，仍可回看这段对话。'
              : verification === 'unknown' ? '暂时无法核验分析依据。'
                : '';
  const allMessages = serverSaved ? messagePage?.messages ?? [] : (unsaved ?? record).messages;
  const hiddenMessages = serverSaved ? 0 : Math.max(0, allMessages.length - visibleCount);
  const messages = allMessages.slice(hiddenMessages);
  const latestMessage = allMessages.at(-1);
  useEffect(() => {
    if (keepPositionAfterReply.current) { keepPositionAfterReply.current = false; return; }
    if (resumed || serverSaved) endOfConversation.current?.scrollIntoView?.({ block: 'nearest' });
  }, [resumed, latestMessage, serverSaved]);

  return <div className={styles.historyDetail}>
    <div className={styles.historyDetailHeader}>
      <div className={styles.historyDetailMeta}>
        <strong>{recordScope(record)}</strong>
        <span>{record.generatedAt}{record.revision !== undefined && ' · 修订 ' + record.revision}{record.cutoff && !['未记录', '待数据源提供'].includes(record.cutoff)
          && (record.kind === 'balance' ? ' · 取数时间 ' : ' · 数据截止 ') + record.cutoff}</span>
      </div>
      <div className={styles.historyNavigation}>
        <Button disabled={sending} onClick={() => navigate(onBack)}>返回分析记录</Button>
        <Button disabled={sending} onClick={() => navigate(onReturn)}>返回当前对话</Button>
        {onReport && <Button onClick={onReport}>查看此版报告</Button>}
      </div>
    </div>
    <div className={styles.historyMessages} ref={messageScroller}>
      <p className={styles.historySummary}>{record.summary}</p>
      {record.budgetVersion && <p className={styles.historySummary}>预测方法 · {record.budgetVersion.diagnosis.modelForecast?.model ?? record.budgetVersion.diagnosis.method}
        {record.budgetVersion.diagnosis.forecastNotice && ' '+record.budgetVersion.diagnosis.forecastNotice}</p>}
      {record.judgmentText && <p className={styles.historySummary}>本轮预算研判 · {record.judgmentText}</p>}
      {(hiddenMessages > 0 || messagePage?.before) && <Button disabled={messageLoading || sending} onClick={() => void loadOlderMessages()}>加载更早消息</Button>}
      {messageLoading && <p role="status" className={styles.historyMeta}>正在加载问答…</p>}
      {messageError && <p role="alert" className={styles.historyMeta}>{messageError}
        {!messagePage && <Button onClick={() => setMessageCheck(value => value + 1)}>重试加载</Button>}
      </p>}
      {messages.length ? <div role="log" aria-label="历史对话记录">
        {messages.map((message, index) =>
          <BalanceChatTurn key={message.requestId ?? hiddenMessages + index} message={message} historical={false} attachmentSize={formatSize} assistantName={title} />,
        )}
      </div> : !messageLoading && !messageError && <p className={styles.historyEmpty}>本轮暂无已完成问答。</p>}
      <div ref={endOfConversation} />
    </div>
    <div className={styles.historyFooter} role="group" aria-label="历史对话操作">
      {showLatest && <Button onClick={() => {
        setShowLatest(false);
        endOfConversation.current?.scrollIntoView?.({ block: 'nearest' });
      }}>跳到最新回答</Button>}
      {leave && <div role="alert" className={styles.warning}>
        {unsaved ? '回答尚未保存。' : '有尚未发送的问题。'}
        <Button onClick={() => setLeave(null)}>留在此处</Button>
        <Button onClick={leave}>放弃并返回</Button>
      </div>}
      {status && <p role="status" className={styles.historyMeta}>{status}</p>}
      {!sameScope && applyScope && <Button primary onClick={() => {
        setVerification('checking');
        applyScope();
      }}>应用原范围并核验</Button>}
      {needsAnalysis && <div className={styles.historyRecovery}>
        {originalScenario && <p className={styles.historyMeta}>先更新基准预测。进入原情景后，请确认参数并重新试算。</p>}
        <div className={styles.historyNavigation}>
          {originalScenario && <Button primary disabled={analysisBusy} onClick={() => navigate(() => onAnalyze(originalScenario))}>打开{scenarioLabel}试算</Button>}
          <Button primary={!originalScenario} disabled={analysisBusy} onClick={() => navigate(() => onAnalyze('baseline'))}>
            {scenario ? '重新分析基准预测' : record.kind === 'balance' ? '重新分析' : '使用最新依据重新分析'}
          </Button>
        </div>
      </div>}
      {sameScope && sameBasis && !scenario?.pending && verification === 'unknown' &&
        <Button primary onClick={() => { setVerification('checking'); setCheck((attempt) => attempt + 1); }}>重新核验</Button>}
      {ready && !resumed && <Button primary onClick={() => setResumed(true)}>{messages.length ? '继续此对话' : '开始提问'}</Button>}
      {ready && resumed && <form className={styles.historyComposer} onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label htmlFor="assistant-history-message">继续提问 · {recordScope(record)}</label>
        <div>
          <textarea ref={input} id="assistant-history-message" value={draft} maxLength={2000} disabled={sending || Boolean(unsaved)}
            placeholder="在此分析下继续提问…" onChange={(event) => setDraft(event.target.value)} />
          <Button type="submit" primary disabled={!draft.trim() || sending || Boolean(unsaved) || (serverSaved && (!messagePage || messageLoading))}>{sending ? '回答中…' : '发送'}</Button>
        </div>
      </form>}
      {error && <div role="alert" className={styles.warning}>{error}
        {unsaved && <Button onClick={() => save(unsaved)}>重试保存</Button>}
      </div>}
    </div>
  </div>;
}

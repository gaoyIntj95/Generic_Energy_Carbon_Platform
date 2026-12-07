import type { ReactNode } from 'react';
import type { CostDiagnosis } from '../../modules/energy-efficiency/costAiContract';
import { buildCostReportAnalysis, costNumber, costReportIntensityThreshold, type CostFullReport } from '../../modules/energy-efficiency/costReportAnalysis';
import { costAmount, costBusinessState } from '../../modules/energy-efficiency/costOptimization';
import { ReportBars } from './BalanceDiagnosisReport';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { CostReportChangeCharts } from './CostReportChangeCharts';
import { costDonutSegments } from '../../modules/energy-efficiency/costChartData';

export const costReportNavigation = [
  ['overview', '成本结论与优先机会'], ['evidence', '费用变化与生产影响'], ['diagnostics', '增减支原因与核查重点'],
  ['potential', '节费测算与适用条件'], ['actions', '降本措施与实施条件'], ['followup', '分工与成效验证'],
].map(([id, label], index) => ({ id, label, number: String(index + 1).padStart(2, '0'), sub: false }));

export interface CostStrategyReportProps {
  title: string;
  scope: string;
  period: string;
  generatedAt: string;
  diagnosis: CostDiagnosis;
  analysisId?: string;
  revision?: number;
  fullReport?: CostFullReport;
  idPrefix?: string;
  onJump?: (id: string) => void;
}

function Prose({ paragraphs }: { paragraphs: string[] }) {
  return <div className="cost-narrative">{paragraphs.map((paragraph, index) =>
    <p key={index} className="cost-prose" data-report-prose="">{paragraph}</p>)}</div>;
}

function DataTable({ caption, headers, rows, numeric = false }: {
  caption: string; headers: string[]; rows: ReactNode[][]; numeric?: boolean;
}) {
  return <div className="table-wrap"><table className={'tasks ' + (numeric ? 'cost-report-table' : 'cost-text-table')}>
    <caption>{caption}</caption><thead><tr>{headers.map((header) => <th scope="col" key={header}>{header}</th>)}</tr></thead>
    <tbody>{rows.map(([label, ...cells], index) => <tr key={index}><th scope="row">{label}</th>
      {cells.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

function ScenarioAmount({ amount, max }: { amount: number | null; max: number }) {
  return <span className="cost-scenario-amount">
    {amount !== null && max > 0 && <span className="cost-scenario-axis" aria-hidden="true">
      <span style={{ width: (amount / max * 100) + '%' }} />
    </span>}
    <span>{costAmount(amount)}</span>
  </span>;
}

function CostStructure({ rows }: { rows: CostDiagnosis['rows'] }) {
  const { segments, total } = costDonutSegments(rows.flatMap(({ name, current }) =>
    current.cost !== null && current.cost > 0 ? [{ name, value: current.cost }] : []));
  if (!total) return null;
  return <figure className="card cost-contribution-figure">
    <figcaption className="card-title"><BalanceDrawerIcon name="chart" />本期已录入费用构成</figcaption>
    <div className="cost-contribution-layout">
      <svg className="cost-contribution-ring" viewBox="0 0 200 200" role="img" aria-label={'本期已录入用能费用 ' + costAmount(total) + ' 万元'}>
        {segments.map((row) => <path key={row.name} d={row.path} fill={row.color} stroke="#fff" strokeWidth="1" />)}
        <text x="100" y="95" textAnchor="middle" className="ring-amount">{costAmount(total)}</text>
        <text x="100" y="120" textAnchor="middle">费用 · 万元</text>
      </svg>
      <table className="cost-contribution-legend"><thead><tr><th scope="col">能源品种</th><th scope="col">费用（万元）</th><th scope="col">占比</th></tr></thead>
        <tbody>{segments.map((row) => <tr key={row.name}><th scope="row"><svg viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="5" fill={row.color} /></svg>{row.name}</th>
        <td>{costAmount(row.value)}</td><td>{costNumber(row.share * 100, 1)}%</td></tr>)}</tbody>
      </table>
    </div>
  </figure>;
}

const stageLabels = { technical: '经技术验证的节能潜力', estimated: '预计降本收益', realized: '已兑现降本收益' };

export function CostStrategyReport({ title, scope, period, generatedAt, diagnosis, fullReport, revision, idPrefix = '', onJump }: CostStrategyReportProps) {
  const analysis = fullReport?.analysis ?? buildCostReportAnalysis(diagnosis);
  const { state, production, contribution, energy, linked, split, scenarios, strategies, measures } = analysis;
  const narrative = fullReport?.narrative ?? analysis.narrative;
  const includesAi = fullReport?.mode === 'deepseek' || fullReport?.mode === 'partial';
  const chapterReading = (key: keyof typeof narrative) => <>
    {fullReport?.chapters?.[key]?.source === 'model' && <h3 className="subhead">AI 研判</h3>}
    <Prose paragraphs={narrative[key]} />
  </>;
  const { volume, unitRate } = production;
  const base = diagnosis.baseline ?? '暂无可比期间';
  const comparableRows = diagnosis.rows.filter((row) => row.change !== null);
  const checksByAction = new Map<string, Set<string>>();
  for (const { object, action } of diagnosis.checks) {
    const objects = checksByAction.get(action) ?? new Set<string>();
    objects.add(object);
    checksByAction.set(action, objects);
  }
  const feeChecks = [...checksByAction].map(([action, objects]) => `${[...objects].join('、')}：${action}`);
  const values = [
    { label: state.provisional || diagnosis.rows.some((row) => row.current.cost === null) ? '已录入用能成本' : '本期用能成本',
      value: costAmount(diagnosis.currentTotal), unit: diagnosis.currentTotal === null ? '' : '万元', icon: 'cost' as const, tone: 0 },
    { label: '用能成本变化', value: costAmount(diagnosis.change, true), unit: diagnosis.change === null ? '' : '万元', icon: 'chart' as const,
      detail: diagnosis.rate === null ? '' : costAmount(diagnosis.rate, true) + '%', tone: 0 },
    { label: '产品产量变化', value: production.rate === null ? '—' : costAmount(production.rate, true) + '%', unit: '', icon: 'layers' as const,
      detail: production.rate === null ? '待确认可比口径' : undefined, tone: 0 },
    { label: '单位产量用能成本', value: costAmount(volume?.current ?? null), unit: volume ? '元/' + production.production!.unit : '',
      detail: unitRate === null ? (volume ? '基期费用为零' : '待确认可比口径') : costAmount(unitRate, true) + '%',
      icon: 'target' as const, tone: unitRate !== null && Math.abs(unitRate) >= costReportIntensityThreshold ? unitRate : 0 },
  ];
  const other = diagnosis.rows.filter((row) => !energy.some((item) => item.row.name === row.name));
  const scenarioUnit = production.production?.unit;
  const section = (index: number, children: ReactNode) => {
    const item = costReportNavigation[index];
    return <section className="report-section" id={idPrefix + item.id} tabIndex={-1}>
      <h2 className="sec-title"><span className="no">{item.number}</span>{item.label}</h2>{children}
    </section>;
  };
  return <article className="balance-diagnosis-report report cost-strategy-report" data-word-page-numbers="" data-word-compact="" data-word-formal="">
    <header className="hero"><div className="hero-icon"><BalanceDrawerIcon name="report" /></div><div className="hero-body">
      <h1>{title}</h1><p className="meta"><span>{scope}</span><span>{period}</span><span>基期 {base}</span>{revision && <span>修订 {revision}</span>}{generatedAt && <span>分析时间 {generatedAt}</span>}<span>{includesAi ? '含 AI 研判' : '按台账计算'}</span></p>
    </div></header>
    {section(0, <>
      <div className="summary cost-core-summary"><span className="summary-symbol"><BalanceDrawerIcon name="idea" /></span>
        <div className="cost-summary-body"><h3>{analysis.title}</h3>
          <p className="cost-prose" data-report-prose=""><strong>费用变化</strong>{' '}{analysis.summary}</p>
          <p className="cost-prose" data-report-prose=""><strong>生产影响</strong>{' '}{analysis.operatingSummary}</p>
          <p className="cost-prose" data-report-prose=""><strong>先核查什么</strong>{' '}{analysis.managementSummary}</p>
          <p className={'cost-status' + (state.provisional ? ' cost-status-warning' : '')}>{costBusinessState(diagnosis)}</p>
          {fullReport?.mode === 'fallback' && <p className="cost-status">模型解读暂未完成，报告已按本轮计算结果生成。</p>}
        </div>
      </div>
      <div className="kpis cost-metric-matrix">{values.map(({ label, value, unit, detail, icon, tone }) =>
        <div key={label} className={tone > 0 ? 'kpi warn' : 'kpi'}><span className="kicon"><BalanceDrawerIcon name={icon} /></span>
          <dl><dt className="klabel">{label}</dt><dd className={'kvalue' + (tone > 0 ? ' cost-up' : tone < 0 ? ' cost-down' : '')}>
            {value}{unit && <> <small>{unit}</small></>}</dd>{detail && <dd className="cost-metric-detail">{detail}</dd>}</dl>
        </div>)}</div>
      <div className="two-col cost-overview-panels">
        <div className="card issue-list"><h3 className="card-title"><BalanceDrawerIcon name="target" />候选优化方向</h3>
          {strategies.length ? strategies.slice(0, 3).map((item, index) => <a className="issue-row" key={item.title} href={'#' + idPrefix + 'strategy-' + index}
            onClick={onJump ? (event) => { event.preventDefault(); onJump('strategy-' + index); } : undefined}>
            <span className="issue-icon"><BalanceDrawerIcon name={item.energy === '电力' ? 'energy' : 'fuel'} /></span>
            <span className="issue-main"><span className="line"><span className="tag">{item.priority}</span><strong>{item.title}</strong></span>
              <small>{item.outcome}</small></span><span className="chev" aria-hidden="true">›</span>
          </a>) : <p className="cost-overview-empty">{state.provisional ? '先核对已录入记录及结算状态。' : '先建立同口径费用与用量基线。'}</p>}
        </div>
        <div className="card cost-overview-decomposition"><h3 className="card-title"><BalanceDrawerIcon name="chart" />用能费用变化与贡献</h3>
          {comparableRows.length > 0 ? <p className="cost-measure-line">{base} 至 {period}，{comparableRows.length < diagnosis.rows.length ? '可比品种' : '企业'}
            费用净变化 {costAmount(contribution.net, true)} 万元。</p>
            : <p className="cost-overview-empty">缺少可比基期费用，当前展示已录入台账。</p>}
          {comparableRows.length > 0 && <p className="conclusion-note">
            正向增支 {costAmount(contribution.increase)} 万元，减支 {costAmount(contribution.decrease)} 万元。
            {comparableRows.length < diagnosis.rows.length ? '金额仅覆盖两期均有费用的品种。' : ''}
          </p>}
          <a className="cost-chart-link" href={'#' + idPrefix + 'evidence'} data-cost-screen-only=""
            onClick={onJump ? (event) => { event.preventDefault(); onJump('evidence'); } : undefined}>查看分解与贡献图 ›</a>
        </div>
      </div>
    </>)}
    {section(1, <>
      <h3 className="subhead">2.1 费用变化与经营规模</h3>
      {chapterReading('business')}
      {volume ? <div className="two-col cost-report-comparison">
        <div className="card"><ReportBars title="两期单位产量用能成本" unit={'元/' + scenarioUnit} digits={2}
          rows={[{ label: base, value: volume.previous }, { label: period, value: volume.current }]} /></div>
        <div className="card"><ReportBars title="费用变化的经营因素分解" unit="万元" signed digits={2}
          rows={[{ label: '生产规模变化', value: volume.scale }, { label: '单位产量成本变化', value: volume.intensity }]} /></div>
      </div> : diagnosis.production && <p className="section-intro">台账产量 {costNumber(diagnosis.production.previous)} → {costNumber(diagnosis.production.current)} {diagnosis.production.unit}。{production.basis}</p>}
      <h3 className="subhead">2.2 能源费用结构与增减支来源</h3>
      <p className="cost-measure-line">{diagnosis.coverage}</p>
      <CostReportChangeCharts diagnosis={diagnosis} analysis={analysis} period={period} />
      {diagnosis.rows.length > 0 && <div className="two-col cost-report-comparison">
        <CostStructure rows={diagnosis.rows} />
        <DataTable caption="各能源费用增减贡献（万元）" numeric
        headers={['能源', '基期费用', '本期费用', '增减金额']}
        rows={diagnosis.rows.map((row) => [row.name, costAmount(row.previous?.cost ?? null), costAmount(row.current.cost), costAmount(row.change, true)])} />
      </div>}
    </>)}
    {section(2, <>
      {chapterReading('drivers')}
      {(volume || linked.length > 0) && <p className="cost-measure-line">{costReportIntensityThreshold}% 用于本报告的稳定性判断与单耗试算。企业管理阈值需结合工艺和可比基线确认。</p>}
      {comparableRows.length > 0 && <DataTable caption="能源费用驱动分解（万元）" numeric
        headers={['能源', '用量变化', '平均综合成本', '未解释金额']}
        rows={comparableRows.map((row) => [row.name, costAmount(row.volumeEffect, true), costAmount(row.averageEffect, true), costAmount(row.unexplained, true)])} />}
      {split && <DataTable caption="可比品种用量变化的进一步分解（万元）" numeric
        headers={['能源', '生产规模', '单位产量用量', '用量变化小计']}
        rows={[...linked.map(({ row, effect }) => [row.name, costAmount(effect!.scale, true), costAmount(effect!.intensity, true), costAmount(row.volumeEffect, true)]),
          ['可分解品种合计', costAmount(split.scale, true), costAmount(split.intensity, true), costAmount(split.scale + split.intensity, true)]]} />}
      {energy.map(({ row, effect, narrative: text }, index) => <div key={row.name} className="detail-card cost-energy-finding">
        <h3 className="subhead">{'3.' + (index + 1) + ' ' + row.name + '专项分析'}</h3><Prose paragraphs={[text]} />
        <div className={effect ? 'two-col cost-report-comparison' : undefined}>
        <DataTable caption={row.name + '两期数据'} numeric headers={['指标', base, period]} rows={[
          ['实物量（' + row.unit + '）', costNumber(row.previous?.quantity ?? null), costNumber(row.current.quantity)],
          ['平均综合成本（元/' + row.unit + '）', costNumber(row.previousAverage), costNumber(row.currentAverage)],
        ]} />
        {effect && <ReportBars title={'单位产量' + (row.name === '电力' ? '用电量' : row.name === '原煤' ? '用煤量' : row.name + '用量')}
          unit={row.unit + '/' + scenarioUnit} digits={4} rows={[{ label: base, value: effect.previousIntensity }, { label: period, value: effect.currentIntensity }]} />}
        </div>
      </div>)}
      {other.length > 0 && <>
        <h3 className="subhead">{'3.' + (energy.length + 1) + ' 其他能源的管理取舍'}</h3>
        <Prose paragraphs={[other.filter((row) => row.change !== null).length
          ? '其余能源中，已有可比费用的品种按分项变化持续观察。若增减金额较小，优先复核数据和账单，待发现持续偏离后再安排专项。'
          : '其余能源当前缺少可比费用，先核对两期费用与用量的统计范围及结算周期。']} />
      </>}
    </>)}
    {section(3, <>
      {chapterReading('potential')}
      {scenarios.map((item, index) => {
        const maxAmount = Math.max(...item.cases.map(({ amount }) => amount ?? 0));
        return <div key={item.energy + item.kind} className="cost-scenario">
          <h3 className="subhead">{'4.' + (index + 1) + ' ' + (item.kind === 'intensity' ? item.energy + '单耗改善敏感性' : '用电费用敏感性分析')}（理论试算）</h3>
          <p className="cost-measure-line">{item.basis}{item.unitCost !== null && ' 折算基准 ' + costNumber(item.unitCost) + ' 元/' + item.unit + '。'}</p>
          <DataTable caption="条件与参考结果" numeric headers={item.kind === 'intensity'
            ? ['条件', '目标单耗（' + item.unit + '/' + scenarioUnit + '）', '理论节能量（' + item.unit + '）', '参考金额（万元）']
            : ['条件', '目标单位费用（元/' + item.unit + '）', '参考金额（万元）']}
          rows={item.cases.map((row) => [row.label, costNumber(row.target ?? null),
            ...(item.kind === 'intensity' ? [costNumber(row.quantity)] : []), <ScenarioAmount amount={row.amount} max={maxAmount} />])} />
          <p className="cost-prose" data-report-prose="">{item.kind === 'intensity'
            ? '历史单耗用于衡量恢复空间。比较改善幅度时，需同步核对产品结构、质量和供能约束，再按可避免成本确认财务收益。'
            : '各档按同一用电量独立测算。假设降幅不代表电价或计费项目可下调的幅度，试算金额不计入预计或已兑现收益。实际收益须结合账单、可调整负荷及适用费率另算。'}</p>
        </div>;
      })}
      {measures.length > 0 && <DataTable caption="措施收益与依据（万元）"
        headers={['措施及阶段', '节能量与费用', '净收益与回收期', '实施与依据']}
        rows={measures.map((item) => [item.name + ' · ' + stageLabels[item.stage],
          (item.quantity === undefined ? '节能量待补充' : '节能量 ' + costNumber(item.quantity) + ' ' + diagnosis.rows.find((row) => row.name === item.energy)?.unit)
          + '，费用改善 ' + costAmount(item.gross ?? null) + '，实施成本 ' + costAmount(item.implementationCost ?? null),
          '净收益 ' + costAmount(item.net) + '，回收期 ' + (item.payback === null ? '—' : costNumber(item.payback, 2) + ' 年'),
          [item.cycle, item.impact, item.source].filter(Boolean).join('。')])} />}
      <p className="cost-measure-line">收益按理论空间、技术验证潜力、预计收益和已兑现收益分别查看。同一计量范围的情景金额独立展示。</p>
    </>)}
    {section(4, <>
      {chapterReading('strategy')}
      {strategies.map((item, index) => <div key={item.title} className="decision-card cost-strategy-card" id={idPrefix + 'strategy-' + index} tabIndex={-1}>
        <h3>{'5.' + (index + 1) + ' ' + item.title} <span className="tag">{item.priority}</span></h3>
        <p data-report-prose="">{item.reason}</p>
        <div className="cost-strategy-evidence">
          <p><strong>可以怎么做</strong>{item.mechanism}</p>
          <p><strong>实施前确认</strong>{item.constraint}</p>
        </div>
      </div>)}
      <h3 className="subhead">配套核查事项</h3>
      <Prose paragraphs={[analysis.causeCheck,
        ...(!production.comparable ? ['生产关联待补证。核对两期分产品产量、计量单位及用量范围。'] : []),
        ...new Set(diagnosis.allocationImpact),
        ...feeChecks]} />
      {measures.length > 1 && <DataTable caption="措施比选依据" headers={['措施', '验证阶段', '净收益（万元）', '兑现周期与生产影响']}
        rows={measures.map((item) => [item.name, stageLabels[item.stage], costAmount(item.net), [item.cycle, item.impact].filter(Boolean).join('。') || '待补充'])} />}
    </>)}
    {section(5, <>
      <h3 className="subhead">6.1 工作安排与责任分工</h3>
      <DataTable caption="工作安排与交付" headers={['时点', '建议责任角色', '核查任务', '预期成果']}
        rows={[...(strategies.length ? strategies.map((item) => ['专项启动时', item.role, item.title, item.outcome])
          : [[state.provisional ? '期间结算后' : '专项启动时', '生产与财务', '核对账单、用量、产量和产品范围', '形成可核对的基线资料']]),
        ['措施批准前', '生产、能源管理与财务', '确认可比工况、账单条款与组合措施的相互影响', '留存基线、预期收益和经营约束'],
        ['实施后同口径结算时', '能源管理与财务', '核对实际用量、单位产量用量和成本、可避免费用及实施支出', '确认净收益及预计偏差']]}/>
      <h3 className="subhead">6.2 收益验证与持续改进</h3>
      <Prose paragraphs={['验证时以同范围、相近产品结构和工况的基线对照实测量。对产量、产品结构及价格变化分别校正，按账单核对可避免费用，扣除新增实施支出后复核净收益。',
        '按措施比较预计与实际净收益，记录节能量、适用费率和实施成本中造成偏差的部分。负荷调整、采购或其他措施共用同一基线时，核验收益归属后再汇总。']} />
    </>)}
  </article>;
}

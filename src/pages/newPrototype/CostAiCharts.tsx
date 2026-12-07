import { useEffect, useRef, useState } from 'react';
import { init, use as registerECharts } from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { CostDiagnosis } from '../../modules/energy-efficiency/costAiContract';
import { costContribution, costRowJudgement } from '../../modules/energy-efficiency/costOptimization';
import { costBreakdown, costDonutSegments } from '../../modules/energy-efficiency/costChartData';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import styles from './BalanceAiAssistant.module.css';

registerECharts([BarChart, GridComponent, TooltipComponent, SVGRenderer]);
const signedFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const amountFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function CostBars({ values }: { values: Array<{ name: string; value: number }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element || element.clientWidth === 0) return;
    const chart = init(element, undefined, { renderer: 'svg' });
    const numeric = values.map((row) => row.value);
    const extent = Math.max(...numeric.map(Math.abs), 0.01);
    const padding = extent * .34;
    chart.setOption({
      animation: false,
      grid: { left: 128, right: 66, top: 10, bottom: 32 },
      xAxis: { type: 'value', min: numeric.some((value) => value < 0) ? Math.min(...numeric) - padding : 0,
        max: Math.max(...numeric, 0) + padding, splitNumber: 4,
        axisLine: { show: true, lineStyle: { color: '#899aab' } }, axisLabel: { color: '#496078', hideOverlap: true }, splitLine: { lineStyle: { color: '#e6edf3' } } },
      yAxis: { type: 'category', inverse: true, data: values.map((row) => row.name),
        axisLine: { onZero: true, lineStyle: { color: '#899aab' } }, axisLabel: { color: '#536c61', width: 116 }, axisTick: { show: false } },
      tooltip: { trigger: 'item', renderMode: 'richText', valueFormatter: (value: unknown) => `${signedFormat.format(Number(value))} 万元` },
      series: [{ type: 'bar', barMaxWidth: 20, data: values.map((row) => ({ value: row.value,
        itemStyle: { color: row.name === '费用净变化' ? '#476f88' : row.value < 0 ? '#009b68' : '#eb890c' },
        label: { show: true, position: row.value < 0 ? 'left' : 'right', color: '#243f58', formatter: signedFormat.format(row.value) },
      })) }],
    });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => chart.resize());
    observer?.observe(element);
    return () => { observer?.disconnect(); chart.dispose(); };
  }, [values]);
  const readings = values.map((row) => `${row.name} ${signedFormat.format(row.value)} 万元`).join('，');
  return <div role="img" aria-label={readings}>
    <div ref={host} style={{ height: Math.max(146, values.length * 34 + 40) }} aria-hidden="true" />
  </div>;
}

function CostContributionDonut({ rows, selected, onSelect }: { rows: Array<{ name: string; value: number }>; selected: string; onSelect: (name: string) => void }) {
  const { segments, total } = costDonutSegments(rows);
  return <div className={styles.costContributionLayout}>
    <svg className={styles.costContributionSvg} viewBox="0 0 200 200" role="group" aria-label="主要增支贡献环形图">
      {segments.map((row) => <path key={row.name} d={row.path} fill={row.color} stroke="#fff" strokeWidth="1"
        opacity={selected && selected !== row.name ? .35 : 1} role="button" tabIndex={0} aria-pressed={selected === row.name}
        aria-label={`${row.name}增支 ${amountFormat.format(row.value)} 万元，占 ${(row.value / total * 100).toFixed(1)}%`}
        onClick={() => onSelect(row.name)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(row.name); } }}>
        <title>{row.name}：{amountFormat.format(row.value)} 万元</title>
      </path>)}
      <text x="100" y="94" textAnchor="middle" className={styles.costDonutTotal} style={{ fontSize: Math.min(24, 170 / amountFormat.format(total).length) }}>{amountFormat.format(total)}</text>
      <text x="100" y="115" textAnchor="middle">万元</text><text x="100" y="134" textAnchor="middle">增支</text>
    </svg>
    <ul className={styles.costContributionLegend}>{segments.map((row) => <li key={row.name}>
      <button type="button" aria-pressed={selected === row.name} data-muted={Boolean(selected && selected !== row.name)} onClick={() => onSelect(row.name)} aria-label={`切换到${row.name}成本分析`}>
        <i style={{ background: row.color }} /><span>{row.name}</span><b>{amountFormat.format(row.value)} 万元</b><small>{(row.value / total * 100).toFixed(1)}%</small>
      </button>
    </li>)}</ul>
  </div>;
}

export default function CostAiCharts({ diagnosis }: { diagnosis: CostDiagnosis }) {
  const [selected, setSelected] = useState('');
  const comparable = diagnosis.rows.flatMap((row) => row.change === null ? [] : [{ name: row.name, value: row.change }]);
  const focus = diagnosis.rows.find((row) => row.name === selected);
  const breakdown = costBreakdown(diagnosis, selected);
  const contribution = costContribution(diagnosis);
  const fullyComparable = comparable.length === diagnosis.rows.length;
  return <div className={styles.costCharts}>
    <div className={styles.costEnergyTabs} role="group" aria-label="能源品种切换">
      <button type="button" aria-pressed={!selected} onClick={() => setSelected('')}>综合成本</button>
      {diagnosis.rows.map((row) => <button key={row.name} type="button" aria-pressed={selected === row.name} onClick={() => setSelected(row.name)}>{row.name}</button>)}
    </div>
    <div className={styles.costAnalysisGrid}>
      <figure className={`${styles.costChartPanel} ${styles.costBreakdownFigure}`} aria-label="成本变化分解">
        <figcaption><strong>{selected ? `${selected}成本` : '综合成本'}变化分解</strong><span>单位：万元</span></figcaption>
        {!selected && !fullyComparable && <p className={styles.costChartNote}>仅展示可比品种的变化，未代表企业整体变化。</p>}
        {breakdown.length ? <>
          <CostBars values={breakdown} />
          <p className={styles.costChartNote}>平均综合成本变化可能涉及多种费用，具体计费原因需结合账单核实。</p>
        </> : <p className={styles.costChartNote}>缺少可比基期费用，暂无法分解；补齐两期同口径费用和用量后重试。</p>}
      </figure>
      <section className={styles.costChartPanel} aria-label="增支贡献结构">
        <h4>{contribution.increases.length ? "主要增支贡献占比" : "费用变化"} {contribution.increases.length > 0 && <small>（增支 {amountFormat.format(contribution.increase)} 万元）</small>}</h4>
        {contribution.increases.length ? <CostContributionDonut rows={contribution.increases} selected={selected} onSelect={setSelected} /> : <p className={styles.costChartNote}>当前没有正向增支项{comparable.length ? '，费用持平或下降' : '，需补齐可比费用'}。</p>}
        {contribution.decrease > 0 && <p className={styles.costChartNote}>减支合计 {amountFormat.format(contribution.decrease)} 万元，{fullyComparable ? '整体' : '可比品种'}净变化 {signedFormat.format(contribution.net)} 万元。</p>}
        {!fullyComparable && <p className={styles.costChartNote}>贡献占比仅覆盖已有两期费用的能源品种。</p>}
      </section>
      {focus && <aside className={styles.costInsightCard} aria-label={`${focus.name}分析结论`} aria-live="polite"><h4><BalanceDrawerIcon name="chat" /> {focus.name}分析结论</h4><p>{costRowJudgement(focus, diagnosis)}</p></aside>}
    </div>
  </div>;
}

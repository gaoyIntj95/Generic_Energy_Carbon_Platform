import { useEffect, useRef } from 'react';
import { init, use as registerECharts } from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { BalanceDecomposition } from '../../modules/energy-efficiency/balanceAiContract';
import styles from './BalanceAiAssistant.module.css';

registerECharts([BarChart, GridComponent, TooltipComponent, SVGRenderer]);

export default function BalanceAiDecompositionChart({ data, productBased }: {
  data: BalanceDecomposition;
  productBased?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    const chart = init(host.current, undefined, { renderer: 'svg' });
    const values = [data.scale, data.intensity, data.net].map((value) => Number(value.toFixed(2)));
    const extent = Math.max(...values.map(Math.abs));
    const targetStep = Math.max(extent / 4, 1);
    const magnitude = 10 ** Math.floor(Math.log10(targetStep));
    const step = ([1, 2, 5, 10].find((factor) => factor * magnitude >= targetStep) ?? 10) * magnitude;
    const limit = Math.max(step, Math.ceil(extent * 1.12 / step) * step);
    const labels = [
      { title: '规模贡献', detail: productBased ? '产量变化影响' : '业务量变化影响' },
      { title: '强度贡献', detail: productBased ? '单位能耗变化影响' : '用能强度变化影响' },
      { title: '净变化', detail: '综合能耗变化' },
    ];
    chart.setOption({
      baseOption: {
        animation: false,
        grid: { left: 124, right: 50, top: 10, bottom: 24 },
        xAxis: { type: 'value', min: -limit, max: limit, interval: step, axisLabel: { color: '#62766c', fontSize: 11 }, splitLine: { lineStyle: { color: '#edf1ed' } } },
        yAxis: {
          type: 'category',
          inverse: true,
          data: labels.map(({ title }) => title),
          axisLine: { onZero: false, show: false },
          axisTick: { show: false },
          axisLabel: {
            interval: 0,
            formatter: (value: string, index: number) => `{title|${value}}\n{detail|（${labels[index].detail}）}`,
            rich: {
              title: { color: '#415d50', fontSize: 12, fontWeight: 600, lineHeight: 16, align: 'right' },
              detail: { color: '#62766c', fontSize: 10, lineHeight: 14, align: 'right' },
            },
          },
        },
        tooltip: { trigger: 'item', confine: true, valueFormatter: (value: unknown) => `${typeof value === 'number' ? value.toFixed(2) : value} tce` },
        series: [{
          type: 'bar', barMaxWidth: 26,
          data: values.map((value, index) => ({
            value,
            itemStyle: { color: index === 2 ? '#476f88' : value < 0 ? '#009b68' : '#c77727', borderRadius: 3 },
            label: { show: true, position: value < 0 ? 'left' : 'right', color: '#244465', formatter: `${value > 0 ? '+' : ''}${value.toFixed(2)}` },
          })),
        }],
      },
      media: [{ query: { maxWidth: 370 }, option: {
        grid: { left: 112, right: 14 },
        series: [{ label: { show: false } }],
      } }, { option: { grid: { left: 124, right: 50 }, series: [{ label: { show: true } }] } }],
    });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => chart.resize());
    observer?.observe(host.current);
    return () => { observer?.disconnect(); chart.dispose(); };
  }, [data, productBased]);

  return <div ref={host} className={styles.decompositionChart} aria-hidden="true" />;
}

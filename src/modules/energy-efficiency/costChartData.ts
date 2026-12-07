import type { CostDiagnosis } from './costAiContract.ts';

export function costBreakdown(diagnosis: CostDiagnosis, energy = '') {
  const row = diagnosis.rows.find((item) => item.name === energy);
  const { attribution } = diagnosis;
  const comparable = diagnosis.rows.filter((item) => item.change !== null);
  if (energy ? row?.change == null : !attribution.comparable) return [];
  const volume = row ? row.volumeEffect : diagnosis.rows.some((item) => item.volumeEffect !== null) ? attribution.volume : null;
  const average = row ? row.averageEffect : diagnosis.rows.some((item) => item.averageEffect !== null) ? attribution.average : null;
  const residual = row ? row.unexplained : attribution.residual;
  return [
    ...(volume !== null ? [{ name: '用量变化影响', value: volume }] : []),
    ...(average !== null ? [{ name: '平均综合成本影响', value: average }] : []),
    ...(residual !== null && Math.abs(residual) >= 1e-7 ? [{ name: '未解释金额', value: residual }] : []),
    { name: '费用净变化', value: row?.change ?? comparable.reduce((sum, item) => sum + item.change!, 0) },
  ];
}

const energyColors = new Map([['电力', '#0a9f6e'], ['原煤', '#e79a2b'], ['天然气', '#72b9d4'], ['RDF', '#8f9fda'], ['蒸汽', '#a493d6']]);
const colors = [...energyColors.values(), '#7eaa9b'];
const point = (radius: number, angle: number) => (100 + Math.cos(angle) * radius) + ',' + (100 + Math.sin(angle) * radius);

export function costDonutSegments(rows: Array<{ name: string; value: number }>) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  let start = -Math.PI / 2;
  const segments = rows.map((row, index) => {
    const share = row.value / total;
    const middle = start + share * Math.PI;
    const end = middle + share * Math.PI;
    // Two arcs cover a single energy source with a full circle.
    const path = 'M' + point(88, start) + ' A88,88 0 0 1 ' + point(88, middle) + ' A88,88 0 0 1 ' + point(88, end)
      + ' L' + point(58, end) + ' A58,58 0 0 0 ' + point(58, middle) + ' A58,58 0 0 0 ' + point(58, start) + ' Z';
    start = end;
    return { ...row, share, path, color: energyColors.get(row.name) ?? colors[index % colors.length] };
  });
  return { segments, total };
}

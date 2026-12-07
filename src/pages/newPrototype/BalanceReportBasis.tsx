import type { BalanceReportProps } from './BalanceDiagnosisReport';

type BasisProps = Pick<BalanceReportProps,'diagnosis'|'scope'|'period'|'cutoff'|'version'>;

// Frozen reports store these lines as prose. Only extract rows for the complete
// ledger format; keep other wording verbatim when its structure is unknown.
function readBoundary(line:string) {
  const split=line.indexOf('｜');
  const subject=split<0 ? '' : line.slice(0,split);
  const body=split<0 ? line : line.slice(split+1);
  const flow=/^能源数据中的企业层级消费台账 ([\d,.-]+) (.+?)，在能流中作为企业边界输入。扣除转换投入 ([\d,.-]+)，加上厂内转换产出 ([\d,.-]+)，再扣除直接外供 ([\d,.-]+)，得到厂内可分配 ([\d,.-]+) \2。$/.exec(body);
  if(flow) {
    const [,input,unit,converted,output,external,available]=flow;
    return {subject, rows:[['企业台账输入',input],['扣除转换投入',converted],['计入厂内转换产出',output],['扣除直接外供',external],['厂内可分配量',available]],unit};
  }
  const sentences=body.match(/[^。]+。?/g) ?? [body];
  const checks=sentences.filter(s=>s.startsWith('两条记录采用不同层级') || s.includes('计量点尚未建立对应关系'));
  return {subject,fact:sentences.filter(s=>!checks.includes(s)).join(''),check:checks.join('')};
}

export function BalanceReportBasis({diagnosis:d,scope,period,cutoff,version}:BasisProps) {
  const boundaries=(d.reportContext?.boundaries ?? []).map(readBoundary);
  const evidence=boundaries.filter(b=>!b.rows);
  const gaps=d.review?.gaps ?? [];
  return <div className="report-basis">
    <p className="basis-meta">{scope} · {period} · 数据截止 {cutoff || '待核实'} · 数据审核待核实 · 分析修订 {version?.revision ?? 0}</p>
    <div className="basis-columns">
      <section className="source-box"><h3>数据来源与覆盖</h3>
        <p>{d.reportContext?.source}</p><p>{d.reportContext?.coverage}</p>
        {d.review?.checks.map(check=><p key={check}>{check}</p>)}
        {d.annualComparison && <p>年度同期比较覆盖两年1—{d.annualComparison.throughMonth}月。</p>}
        <p>演示环境采用原型台账与样本目标。</p>
      </section>
      <section className="source-box"><h3>统计及分析口径</h3>
        <p>变化分解采用基期强度计算规模贡献，采用本期业务量计算强度贡献。分品种变化按相同边界折标。各项先按原始精度计算，再分别舍入展示。</p>
        {boundaries.map(b=>b.rows && <table key={b.subject} className="basis-flow"><caption>{b.subject} · 厂内可分配量</caption><thead><tr><th>台账口径</th><th>数量（{b.unit}）</th></tr></thead><tbody>
          {b.rows.map(([label,value])=><tr key={label}><td>{label}</td><td>{value}</td></tr>)}</tbody></table>)}
      </section>
    </div>
    <section className="source-box basis-limits"><h3>结论边界与后续验证</h3>
      {(evidence.length>0 || gaps.length>0) && <table><thead><tr><th>对象或事项</th><th>现有证据</th><th>还需核实</th></tr></thead><tbody>
        {evidence.map((b,i)=><tr key={i}><td>{b.subject || '统计边界'}</td><td>{b.fact}</td><td>{b.check || '—'}</td></tr>)}
        {gaps.map(g=><tr key={g.label}><td>数据覆盖</td><td>{g.label}</td><td>{g.action}</td></tr>)}
      </tbody></table>}
      <p>实际结算、现场原因及措施实施效果需另行核实。</p>
    </section>
  </div>;
}

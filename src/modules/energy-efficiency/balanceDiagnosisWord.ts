import JSZip from 'jszip';

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const documentRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const yahei = '<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:cs="Microsoft YaHei"/>';

function xmlText(text: string) {
  // XML 1.0 excludes these control characters even inside text nodes.
  return Array.from(text).filter((character) => {
    const code = character.codePointAt(0)!;
    return code === 9 || code === 10 || code === 13 || (code >= 32 && (code < 0xd800 || code > 0xdfff) && code !== 0xfffe && code !== 0xffff);
  }).join('').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function paragraph(text: string, style?: string, pageBreak = false) {
  return `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/>${pageBreak ? '<w:pageBreakBefore/>' : ''}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${xmlText(text)}</w:t></w:r></w:p>`;
}

function keepBudgetMeasuresTogether(document: string) {
  return document.replace(/<w:t(?: xml:space="preserve")?>([^<]*)<\/w:t>/g, (node, text: string) => {
    const protectedText = text.replace(/([+\-−]?\d[\d,]*(?:\.\d+)?)([ \t]*)(%|％|tCO[₂2]e\/(?:MWh|kWh|Nm³|GJ|t)|tCO[₂2]e|tce|kWh|MWh|Nm³|GJ|吨|t(?![A-Za-z]))/g,
      (_match, amount: string, space: string, unit: string) => {
        return amount + (space ? '\u00a0' : '\u2060') + unit;
      });
    return node.replace(text, () => protectedText);
  });
}

const chartColumns = 20;
const chartColumnWidth = 150;
const labelWidth = 1750;
const valueWidth = 1250;
const cell = (width: number, text: string, span = 1, shade?: string, axis?: boolean) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}
  ${axis ? '<w:tcBorders><w:left w:val="single" w:sz="6" w:color="61706A"/></w:tcBorders>' : ''}
  ${shade ? `<w:shd w:val="clear" w:fill="${shade}"/>` : ''}</w:tcPr>${paragraph(text, 'ChartCell')}</w:tc>`;

function chartPart(columns: number, shade?: string, axis?: boolean) {
  return columns > 0 ? cell(columns * chartColumnWidth, '', columns, shade, axis) : '';
}

function chart(figure: Element) {
  const caption = figure.querySelector('figcaption')?.textContent?.trim() ?? '';
  const unsigned = figure.hasAttribute('data-unsigned');
  const positiveColumns = unsigned ? chartColumns * 2 : chartColumns;
  const rows = Array.from(figure.querySelectorAll('li'), (row) => {
    const bar = row.querySelector<HTMLElement>('.balance-report-bar');
    const ratio = Math.min(1, Math.max(0, Number.parseFloat(bar?.style.width ?? '') / (unsigned ? 100 : 50) || 0));
    const filled = ratio > 0 ? Math.max(1, Math.round(positiveColumns * ratio)) : 0;
    const empty = positiveColumns - filled;
    const negative = bar?.classList.contains('is-negative');
    const color = bar?.classList.contains('report-bar-net') ? '44778D'
      : bar?.classList.contains('report-bar-neutral') ? 'A6CFC0'
        : bar?.classList.contains('report-bar-positive') ? 'C57B28'
          : negative || bar?.classList.contains('report-bar-negative') ? '087B58' : '196C9E';
    const left = unsigned ? '' : negative ? chartPart(empty) + chartPart(filled, color) : chartPart(chartColumns);
    const right = negative || !filled ? chartPart(positiveColumns, undefined, true)
      : chartPart(filled, color, true) + chartPart(empty);
    return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell(labelWidth, row.firstElementChild?.textContent ?? '')}${left}${right}${cell(valueWidth, row.querySelector('strong')?.textContent ?? '')}</w:tr>`;
  });
  // Keep each compact chart together; splitting its bars across pages hides comparisons.
  const chartRows = rows.map((row, index) => index < rows.length - 1 ? row.replaceAll('<w:pPr>', '<w:pPr><w:keepNext/>') : row);
  const widths = [labelWidth, ...Array<number>(chartColumns * 2).fill(chartColumnWidth), valueWidth];
  return paragraph(caption, 'Heading3') + `<w:tbl>
    <w:tblPr><w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/>
    <w:tblCellMar><w:top w:w="25" w:type="dxa"/><w:left w:w="65" w:type="dxa"/><w:bottom w:w="25" w:type="dxa"/><w:right w:w="65" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${chartRows.join('')}</w:tbl>`;
}

function dataTable(table: Element, cellWidths?: number[]) {
  const columns = Math.max(1, ...Array.from(table.querySelectorAll('tr'), (row) => row.children.length));
  const widths = cellWidths ?? (table.classList.contains('cost-other-table') ? [1500, 2050, 5450]
    : columns === 5 ? [1590, 1590, 1590, 2320, 1590] : Array<number>(columns).fill(Math.floor(9000 / columns)));
  const rows = Array.from(table.querySelectorAll('tr'), (row) => {
    const heading = row.parentElement?.tagName === 'THEAD';
    const xml = `<w:tr><w:trPr><w:cantSplit/>${heading ? '<w:tblHeader/>' : ''}</w:trPr>${Array.from(row.children, (entry, index) =>
      cell(widths[index], entry.textContent?.trim() ?? '', 1, heading || row.classList.contains('cost-total-row') ? 'E2ECE7' : undefined)).join('')}</w:tr>`;
    return heading && table.closest('.budget-diagnosis-report') ? xml.replaceAll('<w:pPr>', '<w:pPr><w:keepNext/>') : xml;
  });
  const caption = table.querySelector('caption')?.textContent;
  return (caption ? paragraph(caption, 'Heading3') : '') + `<w:tbl><w:tblPr>
    <w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:tblBorders>
    <w:bottom w:val="single" w:sz="5" w:color="CCD9D2"/><w:insideH w:val="single" w:sz="5" w:color="DCE7E1"/>
    </w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/></w:tblCellMar>
    </w:tblPr><w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`;
}

interface WordImage { id: number; bytes: ArrayBuffer }

async function trendImage(figure: Element): Promise<ArrayBuffer | undefined> {
  const graphic = figure.querySelector('svg.report-trend-svg, svg.cost-contribution-ring');
  if (!graphic || typeof CanvasRenderingContext2D === 'undefined' || !URL.createObjectURL) return;
  const ring = graphic.classList.contains('cost-contribution-ring');
  const width = ring ? 200 : Number(graphic.getAttribute('viewBox')?.split(' ')[2]) || 306;
  const height = ring ? 200 : 164;
  const svg = graphic.cloneNode(true) as SVGElement;
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('font-family', 'Microsoft YaHei');
  for (const label of svg.querySelectorAll('text')) {
    label.setAttribute('font-size', ring && label.classList.contains('ring-amount') ? '20' : '10');
    label.setAttribute('fill', '#365b4d');
    if (label.classList.contains('trend-value') || label.classList.contains('ring-amount')) label.setAttribute('font-weight', '700');
  }
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width * 4;
    canvas.height = height * 4;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return png?.arrayBuffer();
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function chartDrawing(image: WordImage, width: number, height: number) {
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">
    <wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${image.id}" name="Chart ${image.id}"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
      <pic:nvPicPr><pic:cNvPr id="0" name="Chart ${image.id}.png"/><pic:cNvPicPr/></pic:nvPicPr>
      <pic:blipFill><a:blip r:embed="chart${image.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
      <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function trendChart(figure: Element, image: WordImage) {
  const caption = figure.querySelector('figcaption')?.textContent?.trim() ?? '';
  const points = [...figure.querySelectorAll('li')].map((row) => `${row.firstElementChild?.textContent ?? ''} ${row.querySelector('strong')?.textContent ?? ''}`).join('，');
  const width = Number(figure.querySelector('svg')?.getAttribute('viewBox')?.split(' ')[2]) || 306;
  const legend = [...figure.querySelectorAll('.trend-legend, .trend-markers')].map(node => paragraph(node.textContent ?? '', 'ChartNote')).join('');
  return paragraph(caption, 'ChartCaption') + chartDrawing(image, 4100000, Math.round(4100000 * 164 / width)) + legend + paragraph(points, 'ChartNote');
}

function costMatrix(element: Element) {
  const cards = [...element.querySelectorAll('.kpi')];
  const budget = Boolean(element.closest('.budget-diagnosis-report'));
  const rows = [];
  for (let index = 0; index < cards.length; index += 2) {
    const cells = cards.slice(index, index + 2).map((card) => {
      const value = card.querySelector('.kvalue');
      const style = value?.classList.contains('cost-up') ? 'CostUp' : value?.classList.contains('cost-down') ? 'CostDown' : 'CostValue';
      const detail = card.querySelector('.cost-metric-detail')?.textContent;
      const notes = detail ? (budget ? detail.split(' · ') : [detail]).map(note => paragraph(note, 'ChartCell')).join('') : '';
      return `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/><w:shd w:val="clear" w:fill="EEF7F1"/></w:tcPr>${paragraph(card.querySelector('dt')?.textContent ?? '', 'ChartCell')}${paragraph(value?.textContent ?? '', style)}${notes}</w:tc>`;
    });
    rows.push('<w:tr><w:trPr><w:cantSplit/></w:trPr>' + cells.join('') + '</w:tr>');
  }
  return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="65" w:type="dxa"/><w:left w:w="115" w:type="dxa"/><w:bottom w:w="65" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${rows.join('')}</w:tbl>`;
}

function wordBlock(element: Element, formal: boolean, images: Map<Element, WordImage>): string {
  if (element.hasAttribute('data-cost-screen-only')) return '';
  const text = element.textContent?.trim() ?? '';
  if (element.classList.contains('cost-metric-matrix')) return costMatrix(element);
  if (element.classList.contains('cost-core-summary') || element.classList.contains('cost-strategy-card')) {
    const summary = element.classList.contains('cost-core-summary');
    const heading = paragraph(element.querySelector('h3')?.textContent?.trim() ?? '', 'CostBlockTitle');
    const paragraphs = [...element.querySelectorAll('p')].map((item) => paragraph(item.textContent?.trim() ?? '',
      item.classList.contains('cost-status') ? 'CostStatus'
        : summary ? 'CostSummary' : item.hasAttribute('data-report-prose') ? 'CostBody' : 'CostParagraph'));
    return [heading, ...paragraphs].map((block, index) => index === paragraphs.length ? block : block.replace('<w:pPr>', '<w:pPr><w:keepNext/>')).join('');
  }
  if (element.classList.contains('cost-contribution-figure')) {
    const image = images.get(element);
    const legend = element.querySelector('table');
    const title = paragraph(element.querySelector('figcaption')?.textContent ?? '', 'ChartCaption');
    if (!image || !legend) return title + (legend ? dataTable(legend) : '');
    if (legend.rows.length > 11) return title + chartDrawing(image, 1550000, 1550000) + dataTable(legend);
    return title + `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
      <w:tblGrid><w:gridCol w:w="3100"/><w:gridCol w:w="5900"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>
      <w:tc><w:tcPr><w:tcW w:w="3100" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${chartDrawing(image, 1550000, 1550000)}</w:tc>
      <w:tc><w:tcPr><w:tcW w:w="5900" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${dataTable(legend, [2300, 1800, 1800])}<w:p/></w:tc></w:tr></w:tbl>`;
  }
  if (element.classList.contains('impact-grid') && element.closest('.cost-implementation')) {
    const cells = [...element.children].map((item) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:shd w:val="clear" w:fill="EEF7F1"/></w:tcPr>
      ${paragraph(item.querySelector('h4')?.textContent ?? '', 'CostStepTitle')}${paragraph(item.querySelector('p')?.textContent ?? '', 'CostParagraph')}</w:tc>`);
    return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
      <w:tblGrid>${cells.map(() => '<w:gridCol w:w="3000"/>').join('')}</w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join('')}</w:tr></w:tbl>`;
  }
  if (element.tagName === 'P' && element.classList.contains('meta') && element.closest('.cost-strategy-report, .budget-diagnosis-report')) {
    return paragraph([...element.children].map((item) => item.textContent?.trim()).filter(Boolean).join('  ·  '), 'ChartNote');
  }
  switch (element.tagName) {
    case 'H1': return paragraph(text, 'Title');
    case 'H2': {
      const number = element.querySelector(':scope > .no')?.textContent;
      return paragraph(number ? `${number} ${text.slice(number.length).trim()}` : text, 'Heading1', element.hasAttribute('data-word-page-break'));
    }
    case 'H3': return paragraph(text, 'Heading2');
    case 'H4':
    case 'H5':
    case 'H6': return paragraph(text, 'Heading3');
    case 'P': return paragraph(text, formal && element.hasAttribute('data-report-prose')
      ? element.closest('.cost-strategy-report, .budget-diagnosis-report') ? 'CostBody' : 'ReportBody' : undefined);
    case 'FIGURE': {
      const image = images.get(element);
      return image ? trendChart(element, image) : chart(element);
    }
    case 'TABLE': return dataTable(element, element.classList.contains('budget-allocation-table') ? [2450, 1200, 1200, 4150]
      : element.classList.contains('budget-action-table') ? [1450, 1850, 2850, 2850] : undefined);
    case 'A': {
      const parts = ['.tag', 'strong', 'small'].map((selector) => element.querySelector(selector)?.textContent?.trim()).filter(Boolean);
      return paragraph(parts.length ? parts.join(' · ') : text);
    }
    case 'LI': {
      const role = element.querySelector(':scope > span');
      const line = role ? `${text.slice(0, -role.textContent!.length).trim()} · ${role.textContent}` : text;
      return paragraph(`• ${line}`);
    }
    case 'DL':
      return Array.from(element.children, (row) => {
        const label = row.querySelector('dt')?.textContent ?? '';
        const value = row.querySelector('dd')?.textContent ?? '';
        return paragraph(`${label}  ${value}`);
      }).join('');
    case 'SVG': return '';
    default: {
      const children = [...element.children];
      return children.length ? children.map((item) => wordBlock(item, formal, images)).join('') : text ? paragraph(text) : '';
    }
  }
}

const paragraphStyles = [
  { id: 'Title', name: 'Title', size: 40, color: '183E31' },
  { id: 'Heading1', name: 'heading 1', size: 29, color: '183E31', level: 0 },
  { id: 'Heading2', name: 'heading 2', size: 25, color: '263B31', level: 1 },
  { id: 'Heading3', name: 'heading 3', size: 21, color: '263B31', level: 2 },
];

export async function createBalanceDiagnosisDocx(report: Element) {
  const zip = new JSZip();
  const pageNumbers = report.hasAttribute('data-word-page-numbers');
  const compact = report.hasAttribute('data-word-compact');
  const formal = report.hasAttribute('data-word-formal');
  const cost = report.classList.contains('cost-strategy-report');
  const budget = report.classList.contains('budget-diagnosis-report');
  const jointBudget = budget && report.querySelectorAll(':scope > article.budget-diagnosis-report').length > 1;
  const hasHeader = cost || budget || report.classList.contains('energy-report');
  const images = new Map<Element, WordImage>();
  if (formal) {
    const figures = [...report.querySelectorAll('figure.report-trend-figure, figure.cost-contribution-figure')];
    const results = await Promise.all(figures.map(trendImage));
    results.forEach((bytes, index) => {
      if (!bytes) return;
      const id = index + 1;
      images.set(figures[index], { id, bytes });
      zip.file(`word/media/chart${id}.png`, bytes);
    });
  }
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    ${images.size ? '<Default Extension="png" ContentType="image/png"/>' : ''}
    <Override PartName="/word/document.xml" ContentType="${mimeType}.main+xml"/>
    <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
    ${pageNumbers ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}
    ${hasHeader ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}
  </Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="${packageRelationships}">
    <Relationship Id="rId1" Type="${documentRelationships}/officeDocument" Target="word/document.xml"/>
  </Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${packageRelationships}">
    <Relationship Id="rId1" Type="${documentRelationships}/styles" Target="styles.xml"/>
    ${pageNumbers ? `<Relationship Id="rId2" Type="${documentRelationships}/footer" Target="footer1.xml"/>` : ''}
    ${hasHeader ? `<Relationship Id="rId3" Type="${documentRelationships}/header" Target="header1.xml"/>` : ''}
    ${[...images.values()].map(({ id }) => `<Relationship Id="chart${id}" Type="${documentRelationships}/image" Target="media/chart${id}.png"/>`).join('')}
  </Relationships>`);
  if (pageNumbers) zip.file('word/footer1.xml', `<w:ftr xmlns:w="${wordNamespace}"><w:p><w:pPr><w:pStyle w:val="ReportFooter"/><w:jc w:val="right"/></w:pPr><w:fldSimple w:instr=" PAGE "><w:r><w:rPr>${yahei}<w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`);
  if (hasHeader) zip.file('word/header1.xml', `<w:hdr xmlns:w="${wordNamespace}">${paragraph(jointBudget ? '能碳预算完整分析报告' : report.querySelector('h1')?.textContent ?? '', 'ReportFooter')}</w:hdr>`);
  const body = wordBlock(report, formal, images);
  zip.file('word/document.xml', `<w:document xmlns:w="${wordNamespace}" xmlns:r="${documentRelationships}"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${budget ? keepBudgetMeasuresTogether(body) : body}
    ${budget ? '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>' : ''}
    <w:sectPr>${hasHeader ? '<w:headerReference w:type="default" r:id="rId3"/>' : ''}${pageNumbers ? '<w:footerReference w:type="default" r:id="rId2"/>' : ''}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1440" w:bottom="1134" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>
  </w:body></w:document>`);
  zip.file('word/styles.xml', `<w:styles xmlns:w="${wordNamespace}">
    <w:docDefaults>
      <w:rPrDefault><w:rPr>${yahei}<w:color w:val="25342D"/><w:sz w:val="${formal ? 22 : compact ? 21 : 22}"/><w:lang w:val="zh-CN" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>
      <w:pPrDefault><w:pPr><w:spacing w:after="${compact ? 75 : 110}" w:line="${compact ? 270 : 300}" w:lineRule="auto"/></w:pPr></w:pPrDefault>
    </w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr>${yahei}</w:rPr></w:style>
    ${paragraphStyles.map(({ id, name, size, color, level }) => `<w:style w:type="paragraph" w:styleId="${id}">
      <w:name w:val="${name}"/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${compact ? 150 : 210}" w:after="${compact ? 65 : 90}"/>${formal && id === 'Title' ? `<w:jc w:val="${cost ? 'left' : 'center'}"/>` : ''}${level === undefined ? '' : `<w:outlineLvl w:val="${level}"/>`}</w:pPr>
      <w:rPr>${yahei}<w:b/><w:color w:val="${color}"/><w:sz w:val="${formal ? level === undefined ? 40 : 32 - level * 4 : compact ? Math.min(size, id === 'Title' ? 34 : 27) : size}"/></w:rPr>
    </w:style>`).join('')}
    <w:style w:type="paragraph" w:styleId="ChartCell"><w:name w:val="Chart Cell"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr>${yahei}<w:sz w:val="20"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="ReportBody"><w:name w:val="Report Body"/><w:basedOn w:val="Normal"/><w:pPr><w:widowControl/><w:spacing w:before="0" w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLineChars="200"/><w:jc w:val="both"/></w:pPr><w:rPr>${yahei}<w:sz w:val="22"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="ChartCaption"><w:name w:val="Chart Caption"/><w:pPr><w:keepNext/><w:spacing w:after="60"/></w:pPr><w:rPr>${yahei}<w:sz w:val="18"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="ChartNote"><w:name w:val="Chart Note"/><w:rPr>${yahei}<w:sz w:val="18"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="ReportFooter"><w:name w:val="Report Footer"/><w:rPr>${yahei}${cost ? '<w:color w:val="60766B"/>' : ''}<w:sz w:val="18"/></w:rPr></w:style>
    ${hasHeader ? `<w:style w:type="paragraph" w:styleId="CostBody"><w:name w:val="Cost Body"/><w:basedOn w:val="ReportBody"/><w:pPr><w:spacing w:after="80" w:line="295" w:lineRule="auto"/></w:pPr><w:rPr>${yahei}<w:sz w:val="21"/></w:rPr></w:style>` : ''}
    ${hasHeader ? ([
      ['CostUp', 'A95412', 27, '', true], ['CostDown', '087B58', 27, '', true], ['CostValue', '183E31', 27, '', true],
      ['CostBlockTitle', '17634D', 24, 'E5F3EB', true], ['CostSummary', '25342D', 21, 'E5F3EB', false],
      ['CostStatus', '46675A', 20, 'F3F8F4', false], ['CostBenefit', '865310', 21, 'FBF4E8', true], ['CostParagraph', '25342D', 21, '', false],
      ['CostStepTitle', '17634D', 20, '', true],
    ] as const).map(([id, color, size, fill, bold]) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/><w:pPr><w:keepLines/><w:spacing w:after="75"/>${fill ? `<w:shd w:val="clear" w:fill="${fill}"/>` : ''}</w:pPr><w:rPr>${yahei}${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`).join('') : ''}
  </w:styles>`);
  return zip.generateAsync({ type: 'blob', mimeType, compression: 'DEFLATE' });
}

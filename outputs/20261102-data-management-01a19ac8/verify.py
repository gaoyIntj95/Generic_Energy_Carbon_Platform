from pathlib import Path
import zipfile, json, re, xml.etree.ElementTree as ET
from PIL import Image, ImageOps

p=Path(__file__).parent
ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(p/'数据管理_2021-2026_模拟填报报表.xlsx') as z:
    assert z.testzip() is None
    sheets=ET.fromstring(z.read('xl/workbook.xml')).findall('s:sheets/s:sheet',ns)
    assert len(sheets)==15
    formulas=0
    records=0
    for i,sheet in enumerate(sheets,1):
        tree=ET.fromstring(z.read(f'xl/worksheets/sheet{i}.xml'))
        cells={c.attrib['r']:c for c in tree.findall('.//s:sheetData/s:row/s:c',ns)}
        assert not [c for c in cells.values() if c.attrib.get('t')=='e'], sheet.attrib['name']
        rows=tree.findall('.//s:sheetData/s:row',ns)
        records+=len([r for r in rows if int(r.attrib['r'])>=6])
        for address,c in cells.items():
            f=c.find('s:f',ns)
            if f is None: continue
            formulas+=1
            m=re.fullmatch(r'SUM\(([A-Z]+)(\d+):([A-Z]+)\2\)',f.text)
            assert m,(address,f.text)
            def colnum(name):
                result=0
                for ch in name: result=result*26+ord(ch)-64
                return result
            left,row,right=m.groups()
            total=0
            for a,cell in cells.items():
                n=re.fullmatch(r'([A-Z]+)(\d+)',a)
                if n.group(2)==row and colnum(left)<=colnum(n.group(1))<=colnum(right):
                    v=cell.find('s:v',ns)
                    if v is not None: total+=float(v.text)
            cached=c.find('s:v',ns)
            assert cached is not None,(sheet.attrib['name'],address,'no cache')
            assert abs(total-float(cached.text))<0.00001,(sheet.attrib['name'],address,total,cached.text)
    print(json.dumps({'xlsx_sheets':len(sheets),'exported_data_rows':records,'cached_sum_formulas_checked':formulas,'zip_integrity':'passed','formula_errors':0}))
html=(p/'数据管理_2021-2026_模拟填报报表.html').read_text(encoding='utf8')
assert len(re.findall(r'<section id=',html))==15
assert len(re.findall(r'<button data-i=',html))==15
assert '运营量</td><td></td><td>项' in html
assert all(f'<option>{year}</option>' in html for year in range(2021,2027))
print('HTML: 15 sections, 6 year filters, current unit labels verified')
paths=list(p.glob('preview-*.png'))
thumbs=[ImageOps.pad(Image.open(f).convert('RGB'),(850,370),color='white') for f in paths]
canvas=Image.new('RGB',(1700,370*((len(thumbs)+1)//2)),'white')
for i,im in enumerate(thumbs): canvas.paste(im,((i%2)*850,(i//2)*370))
canvas.save(p/'qa-contact.png')

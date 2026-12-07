import { Lexer } from 'marked';
import { renderMarkdown } from './markdown';
import { imageExtensions, imageMaxBytes, imagesMaxBytes, type EditedImage } from './images';

const escapeText = (text: string) => text.replace(/\\/g, '\\\\').replace(/([*_`[\]<>~#!+.-])/g, '\\$1');
function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? '').replace(/\u00a0/g, ' ');
  if (!(node instanceof HTMLElement)) return '';
  const content = () => [...node.childNodes].map(inline).join('');
  switch (node.tagName) {
    case 'BR': return '<br>';
    case 'B': case 'STRONG': return '**' + content() + '**';
    case 'I': case 'EM': return '*' + content() + '*';
    case 'S': case 'DEL': return '~~' + content() + '~~';
    case 'CODE': {
      const text = node.textContent ?? '';
      const fence = '`'.repeat(Math.max(1, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
      return fence + ' ' + text + ' ' + fence;
    }
    case 'A': return '[' + content() + '](' + (node.dataset.markdownHref ?? node.getAttribute('href') ?? '') + ')';
    case 'IMG': return node.dataset.imageRemoved === 'true' ? '' : '![' + escapeText(node.getAttribute('alt') ?? '') + '](' + (node.dataset.markdownHref ?? node.getAttribute('src') ?? '') + ')';
    case 'DIV': case 'P': return content() + '<br>';
    case 'SPAN': return content();
    default: throw new Error('编辑内容含有不支持的格式，请撤销该次格式变动后重试。');
  }
}
const childrenInline = (node: HTMLElement) => [...node.childNodes].map(inline).join('').replace(/(?:<br>)+$/, '');
function block(node: HTMLElement): string {
  if (/^H[1-6]$/.test(node.tagName)) return '#'.repeat(Number(node.tagName[1])) + ' ' + childrenInline(node) + (node.dataset.requirement ? ' {#' + node.dataset.requirement + '}' : '') + '\n\n';
  if (node.tagName === 'TABLE' || node.classList.contains('table-wrap')) {
    const rows = [...node.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => childrenInline(cell as HTMLElement).replace(/\|/g, '\\|')));
    if (!rows.length) throw new Error('表格内容为空，请恢复表头后保存。');
    const header = '| ' + rows[0].join(' | ') + ' |\n';
    const alignment = [...node.querySelectorAll('tr:first-child th')].map((cell) => {
      const align = cell.getAttribute('align');
      return align === 'center' ? ':---:' : align === 'right' ? '---:' : '---';
    });
    return header + '| ' + rows[0].map((_, i) => alignment[i] ?? '---').join(' | ') + ' |\n' + rows.slice(1).map((row) => '| ' + row.join(' | ') + ' |\n').join('') + '\n';
  }
  if (node.tagName === 'UL' || node.tagName === 'OL') {
    const start = Number(node.getAttribute('start') ?? 1);
    return [...node.children].map((li, index) => {
      const marker = node.tagName === 'OL' ? `${start + index}. ` : '- ';
      const content = [...li.childNodes].map((child) => child instanceof HTMLElement && ['UL', 'OL', 'TABLE'].includes(child.tagName)
        ? '\n' + block(child).trimEnd().split('\n').map((line) => ' '.repeat(marker.length) + line).join('\n')
        : child instanceof HTMLElement && child.tagName === 'P' ? childrenInline(child) + '\n\n' + ' '.repeat(marker.length) : inline(child)).join('');
      return marker + content.trimEnd() + '\n';
    }).join('') + '\n';
  }
  if (node.tagName === 'P' || node.tagName === 'DIV') return childrenInline(node) + '\n\n';
  throw new Error('请保留原有段落、标题、列表和表格结构。');
}

/** Preserve every untouched Markdown block verbatim; only serialize edited blocks. */
export function createDocumentEditor(container: HTMLElement, text: string, source: string, changed: () => void) {
  container.replaceChildren();
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const normalized = text.replace(/\r\n/g, '\n');
  const originalOffsets = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\r' && text[index + 1] === '\n') index++;
    originalOffsets.push(index + 1);
  }
  let offset = 0;
  type ImageState = { edit?: EditedImage; removed: boolean };
  const imageStates = new Map<HTMLImageElement, ImageState>();
  let loading = 0;
  const replaceRawImages = (raw: string, images: HTMLImageElement[]) => {
    let imageIndex = 0;
    return raw.replace(/!\[([^\]]*)\]\(([^)\s]+)([^)]*)\)/g, (token, alt: string, href: string, suffix: string) => {
      const image = images[imageIndex++];
      const state = image ? imageStates.get(image) : undefined;
      if (!image || !state || (!state.edit && !state.removed)) return token;
      if (state.removed) return '';
      return '![' + alt + '](' + state.edit!.href + suffix + ')';
    });
  };
  const blocks = Lexer.lex(normalized).map((token, index) => {
    const start = offset;
    offset += token.raw.length;
    const raw = text.slice(originalOffsets[start], originalOffsets[offset]);
    const wrapper = document.createElement('div');
    wrapper.className = 'editable-block';
    wrapper.innerHTML = renderMarkdown(raw, source);
    // HTML/code and special blocks stay intact; text, headings, lists and tables are editable.
    const supported = ['heading', 'paragraph', 'list', 'table'].includes(token.type) && !/^\s*[-*+]\s+\[[ xX]\]/m.test(raw);
    const headingId = wrapper.querySelector<HTMLElement>('[data-requirement]')?.dataset.requirement;
    if (supported) {
      wrapper.setAttribute('contenteditable', 'true');
      wrapper.setAttribute('role', 'textbox');
      wrapper.setAttribute('aria-multiline', 'true');
      wrapper.setAttribute('aria-label', `编辑正文第 ${index + 1} 段`);
      wrapper.spellcheck = false;
      wrapper.querySelectorAll('[tabindex]').forEach((heading) => heading.removeAttribute('tabindex'));
      wrapper.querySelectorAll('img').forEach((image) => { image.setAttribute('contenteditable', 'false'); });
      wrapper.addEventListener('input', changed);
      wrapper.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); document.execCommand('insertLineBreak'); }
      });
      wrapper.addEventListener('paste', (event) => {
        event.preventDefault();
        document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') ?? '');
      });
      wrapper.addEventListener('drop', (event) => event.preventDefault());
    }
    wrapper.addEventListener('click', (event) => { if ((event.target as Element).closest('a')) event.preventDefault(); });
    container.append(wrapper);
    const images = [...wrapper.querySelectorAll<HTMLImageElement>('img')];
    images.forEach((image) => {
      imageStates.set(image, { removed: false });
      const controls = document.createElement('div');
      controls.className = 'image-editor-controls';
      const label = image.alt || '正文图片';
      const name = document.createElement('span');
      name.textContent = label;
      const replace = document.createElement('button');
      replace.type = 'button';
      replace.textContent = '替换图片';
      replace.setAttribute('aria-label', '替换图片：' + label);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '删除图片';
      remove.setAttribute('aria-label', '删除图片：' + label);
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = Object.keys(imageExtensions).join(',');
      input.hidden = true;
      const message = document.createElement('span');
      message.setAttribute('role', 'status');
      let removed = false;
      replace.onclick = () => input.click();
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        loading++;
        replace.disabled = remove.disabled = true;
        message.textContent = '正在读取图片…';
        changed();
        try {
          const extension = imageExtensions[file.type];
          if (!extension) throw new Error('请选择 PNG、JPG、WebP 或 GIF 图片。');
          if (file.size > imageMaxBytes) throw new Error('单张图片不能超过 5 MB。');
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('图片读取失败，请重新选择。'));
            reader.readAsDataURL(file);
          });
          const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
          const total = [...imageStates].filter(([other, state]) => other !== image && !state.removed && state.edit && container.contains(other)).reduce((sum, [, state]) => sum + state.edit!.data.length * 3 / 4, file.size);
          if (total > imagesMaxBytes) throw new Error('本次替换的图片合计不能超过 10 MB，请分次保存。');
          const href = './prd-assets/workbench/image-' + crypto.randomUUID() + '.' + extension;
          imageStates.get(image)!.edit = { href, data };
          imageStates.get(image)!.removed = false;
          image.src = dataUrl;
          image.dataset.markdownHref = href;
          image.dataset.imageRemoved = 'false';
          image.hidden = false;
          message.textContent = '图片已替换，保存正文后生效。';
        } catch (error) { message.textContent = error instanceof Error ? error.message : '图片读取失败，请重试。'; }
        finally { loading--; replace.disabled = remove.disabled = false; input.value = ''; changed(); }
      };
      remove.onclick = () => {
        removed = !removed;
        imageStates.get(image)!.removed = removed;
        if (removed) image.dataset.imageRemoved = 'true';
        else delete image.dataset.imageRemoved;
        image.hidden = removed;
        replace.disabled = removed;
        remove.textContent = removed ? '恢复图片' : '删除图片';
        remove.setAttribute('aria-label', (removed ? '恢复图片：' : '删除图片：') + label);
        message.textContent = removed ? '图片已移除，保存正文后生效。' : '';
        changed();
      };
      controls.append(name, replace, remove, input, message);
      container.append(controls);
    });
    return { wrapper, raw, html: wrapper.innerHTML, supported, type: token.type, depth: token.type === 'heading' ? token.depth : 0, headingId, images };
  });
  if (offset !== normalized.length) throw new Error('正文格式无法完整读取，已停止编辑。');
  return {
    loading: () => loading > 0,
    images: () => [...imageStates].filter(([image, state]) => container.contains(image) && state.edit && !state.removed).map(([, state]) => state.edit!),
    dirty: () => blocks.some(({ wrapper, html }) => wrapper.innerHTML !== html) || [...imageStates].some(([image, state]) => container.contains(image) && (state.removed || state.edit)),
    markdown: () => blocks.map(({ wrapper, raw, html, supported, type, depth, headingId }) => {
      const images = [...wrapper.querySelectorAll<HTMLImageElement>('img')];
      if (!supported || wrapper.innerHTML === html) return replaceRawImages(raw, images);
      const title = wrapper.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6');
      const next = type === 'paragraph' ? childrenInline(wrapper) + '\n\n' : type === 'heading'
        ? '#'.repeat(depth) + ' ' + childrenInline(title ?? wrapper) + (headingId ? ' {#' + headingId + '}' : '') + '\n\n'
        : [...wrapper.children].map((child) => block(child as HTMLElement)).join('');
      if (!next) throw new Error('段落已清空，请保留段落结构后保存。');
      // Preserve separating whitespace so editing a heading cannot absorb the following section.
      return next.trimEnd().replace(/\n/g, eol) + (raw.match(/(?:\r?\n)+$/)?.[0] ?? eol + eol);
    }).join(''),
  };
}

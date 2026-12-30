import { marked } from 'marked';

const ALLOWED_TAGS = new Set([
  'A',
  'B',
  'BLOCKQUOTE',
  'BR',
  'CODE',
  'DEL',
  'DETAILS',
  'DIV',
  'EM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'I',
  'IMG',
  'INPUT',
  'LI',
  'OL',
  'P',
  'PRE',
  'S',
  'SPAN',
  'STRONG',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TH',
  'THEAD',
  'TR',
  'U',
  'UL',
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  'EMBED',
  'IFRAME',
  'MATH',
  'NOSCRIPT',
  'OBJECT',
  'SCRIPT',
  'STYLE',
  'SVG',
  'TEMPLATE',
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  '*': new Set(['class', 'title']),
  A: new Set(['href', 'title', 'target', 'rel']),
  IMG: new Set(['src', 'alt', 'title', 'width', 'height']),
  INPUT: new Set(['type', 'checked', 'disabled']),
  TD: new Set(['align', 'colspan', 'rowspan']),
  TH: new Set(['align', 'colspan', 'rowspan']),
};

function isSafeUrl(raw: string, allowDataImage = false): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed, 'https://example.invalid');
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return true;
    }
    if (allowDataImage && parsed.protocol === 'data:') {
      return /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(trimmed);
    }
    return false;
  } catch {
    return false;
  }
}

function sanitizeNode(node: Node): void {
  const children = Array.from(node.childNodes);
  for (const child of children) {
    if (child.nodeType === Node.COMMENT_NODE) {
      child.parentNode?.removeChild(child);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const el = child as Element;
    const tag = el.tagName.toUpperCase();

    if (DROP_WITH_CONTENT_TAGS.has(tag)) {
      el.parentNode?.removeChild(el);
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // 保留安全文本与允许的子节点，剥离未知标签外壳
      sanitizeNode(el);
      while (el.firstChild) {
        el.parentNode?.insertBefore(el.firstChild, el);
      }
      el.parentNode?.removeChild(el);
      continue;
    }

    const tagAllowed = ALLOWED_ATTRS[tag];
    const globalAllowed = ALLOWED_ATTRS['*'];

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || (!globalAllowed.has(name) && !tagAllowed?.has(name))) {
        el.removeAttribute(attr.name);
        continue;
      }

      if (tag === 'A' && name === 'href') {
        if (!isSafeUrl(attr.value, false)) {
          el.removeAttribute(attr.name);
        } else {
          el.setAttribute('rel', 'noopener noreferrer');
          el.setAttribute('target', '_blank');
        }
      } else if (tag === 'IMG' && name === 'src') {
        if (!isSafeUrl(attr.value, true)) {
          el.removeAttribute(attr.name);
        }
      } else if (tag === 'INPUT') {
        if (name === 'type' && attr.value.toLowerCase() !== 'checkbox') {
          el.parentNode?.removeChild(el);
          break;
        }
        el.setAttribute('disabled', '');
      }
    }

    if (el.parentNode) {
      sanitizeNode(el);
    }
  }
}

export function sanitizeHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return '';
  if (typeof DOMParser === 'undefined') {
    return dirtyHtml.replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        default:
          return '&#39;';
      }
    });
  }
  const doc = new DOMParser().parseFromString(dirtyHtml, 'text/html');
  sanitizeNode(doc.body);
  return doc.body.innerHTML;
}

export function renderSafeMarkdown(text: string): string {
  const rawHtml = marked.parse(text || '', { async: false }) as string;
  return sanitizeHtml(rawHtml);
}

export type FrontmatterValue = string | number | boolean | string[];

export interface MarkdownDocument {
  data: Record<string, FrontmatterValue>;
  body: string;
}

export { readingTime } from './readingTime';

function metadataError(line: number, message: string): never {
  throw new Error(`Frontmatter 第 ${line} 行：${message}`);
}

function readQuoted(source: string, line: number) {
  const quote = source[0];
  let value = '';
  const escapes: Record<string, string> = {
    '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v',
    f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/',
    '\\': '\\', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029',
  };

  for (let index = 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === quote) {
      if (quote === "'" && source[index + 1] === "'") {
        value += "'";
        index += 1;
        continue;
      }
      return { value, end: index + 1 };
    }
    if (/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/.test(character)) {
      metadataError(line, '不支持引号内的原始控制字符或换行，请使用双引号转义');
    }
    if (quote === '"' && character === '\\') {
      index += 1;
      const escape = source[index];
      if (Object.hasOwn(escapes, escape)) {
        value += escapes[escape];
      } else if (escape === 'x' || escape === 'u' || escape === 'U') {
        const length = escape === 'x' ? 2 : escape === 'u' ? 4 : 8;
        const digits = source.slice(index + 1, index + length + 1);
        if (digits.length !== length || !/^[\da-f]+$/i.test(digits)) {
          metadataError(line, '无效的 Unicode 转义');
        }
        const codePoint = Number.parseInt(digits, 16);
        if (codePoint > 0x10ffff) metadataError(line, 'Unicode 转义超出范围');
        value += String.fromCodePoint(codePoint);
        index += length;
      } else {
        metadataError(line, `不支持的转义 \\${escape ?? ''}`);
      }
    } else {
      value += character;
    }
  }
  return metadataError(line, '引号未闭合');
}

function trimYaml(source: string) {
  return source.replace(/^[ \t]+|[ \t]+$/g, '');
}

function normalizedDecimal(source: string) {
  const sign = source.startsWith('-') ? '-' : '';
  const [mantissa, exponent = '0'] = source.replace(/^[+-]/, '').toLowerCase().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  const digits = `${integer}${fraction}`.replace(/^0+/, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/, '');
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
  return `${sign}${significant}e${scale}`;
}

function parseScalar(source: string, line: number): string | number | boolean {
  const text = trimYaml(source);
  if (text.startsWith('"') || text.startsWith("'")) {
    const quoted = readQuoted(text, line);
    if (!/^(?:[ \t]+#.*|[ \t]*)$/.test(text.slice(quoted.end))) {
      metadataError(line, '引号后只能跟空白或注释');
    }
    return quoted.value;
  }

  const plain = trimYaml(text.replace(/[ \t]+#.*$/, ''));
  if (!plain || /^(?:null|Null|NULL|~)$/.test(plain)) {
    metadataError(line, '不支持空值；空字符串请写成 ""');
  }
  if (
    /^[\[\]{},&*!|>'"%@`#]/.test(plain) ||
    /^[-?:](?:\s|$)/.test(plain) || /:(?:\s|$)/.test(plain) ||
    /[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/.test(plain)
  ) {
    metadataError(line, '不支持此 YAML 结构；普通文本请使用引号');
  }
  if (/^(?:true|True|TRUE|false|False|FALSE)$/.test(plain)) {
    return plain.toLowerCase() === 'true';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(plain)) return plain;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(plain)) {
    const value = Number(plain);
    if (!Number.isFinite(value) || normalizedDecimal(plain) !== normalizedDecimal(String(value))) {
      metadataError(line, '数字超出可无损表示的范围，请使用引号保存为字符串');
    }
    return value;
  }
  if (
    /^[+-]?(?:\.inf|\.nan|0[xob][\da-f_]+)$/i.test(plain) ||
    /^[+-]?\d[\d_]*_[\d_]*(?:\.\d+)?$/.test(plain) ||
    /^\d{4}-\d{2}-\d{2}[Tt \t]/.test(plain)
  ) {
    metadataError(line, '不支持此数字或时间格式，请使用引号');
  }
  return plain;
}

function stringItem(value: string | number | boolean, line: number) {
  if (typeof value !== 'string') {
    metadataError(line, '数组只支持字符串；数字和布尔文本请使用引号');
  }
  return value;
}

function parseFlowArray(source: string, firstLine: number) {
  const value: string[] = [];
  let index = 1;
  let line = firstLine;
  let expectItem = true;

  while (index < source.length) {
    const character = source[index];
    if (/[ \t\n]/.test(character)) {
      if (character === '\n') line += 1;
      index += 1;
      continue;
    }
    if (character === '#' && /[ \t\n]/.test(source[index - 1])) {
      const end = source.indexOf('\n', index);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (character === ']') {
      const end = source.indexOf('\n', index);
      const tail = source.slice(index + 1, end < 0 ? source.length : end);
      if (!/^(?:[ \t]+#.*|[ \t]*)$/.test(tail)) {
        metadataError(line, '数组结束后只能跟空白或注释');
      }
      return { value, lines: line - firstLine };
    }
    if (!expectItem) {
      if (character !== ',') metadataError(line, '数组元素之间缺少逗号');
      expectItem = true;
      index += 1;
      continue;
    }
    if (character === ',' || character === '[' || character === '{') {
      metadataError(line, '不支持空元素或嵌套数组、对象');
    }
    if (character === '"' || character === "'") {
      const quoted = readQuoted(source.slice(index), line);
      value.push(quoted.value);
      index += quoted.end;
    } else {
      const start = index;
      while (index < source.length && !/[,\]\n]/.test(source[index])) {
        if (source[index] === '#' && /[ \t]/.test(source[index - 1])) break;
        index += 1;
      }
      const text = source.slice(start, index);
      if (/[\[\]{}]/.test(text.replace(/[ \t]+#.*$/, ''))) {
        metadataError(line, '数组中的特殊字符请使用引号');
      }
      value.push(stringItem(parseScalar(text, line), line));
    }
    expectItem = false;
  }
  return metadataError(firstLine, '数组未闭合');
}

function parseBlockScalar(lines: string[], start: number, header: string, parentIndent: number) {
  const marker = /^([|>])([+-]?)(?:[ \t]+(?:#.*)?)?$/.exec(header);
  if (!marker) {
    metadataError(start + 2, '块标量只支持 |、|-、|+、>、>-、>+，不支持显式缩进指示符');
  }
  let indentation: number | undefined;
  let leadingIndent = 0;
  let emptyLines = 0;
  let hasContent = false;
  let previousMoreIndented = false;
  let value = '';
  let index = start + 1;

  for (; index < lines.length; index += 1) {
    const text = lines[index];
    const spaces = /^ */.exec(text)![0].length;
    if (indentation === undefined) {
      if (spaces === text.length) {
        leadingIndent = Math.max(leadingIndent, spaces);
        emptyLines += 1;
        continue;
      }
      if (spaces <= parentIndent) break;
      if (spaces < leadingIndent) {
        metadataError(index + 2, '块标量首个非空行的缩进不能少于前导空行');
      }
      indentation = spaces;
    }
    if (spaces < indentation && spaces !== text.length) break;
    const content = text.slice(indentation);
    if (!content) {
      emptyLines += 1;
      continue;
    }
    if (/[\x00-\x08\x0b-\x1f\x7f-\x84\x86-\x9f]/.test(content)) {
      metadataError(index + 2, '块标量中不支持原始控制字符，请使用双引号转义');
    }
    const moreIndented = /^[ \t]/.test(content);
    if (!hasContent) {
      value += '\n'.repeat(emptyLines);
    } else if (marker[1] === '|' || moreIndented || previousMoreIndented) {
      value += '\n'.repeat(emptyLines + 1);
    } else {
      value += emptyLines ? '\n'.repeat(emptyLines) : ' ';
    }
    value += content;
    emptyLines = 0;
    hasContent = true;
    previousMoreIndented = moreIndented;
  }
  if (marker[2] === '+') {
    value += '\n'.repeat(emptyLines + (hasContent ? 1 : 0));
  } else if (marker[2] !== '-' && hasContent) {
    value += '\n';
  }
  return { value, end: index - 1 };
}

export function parseMarkdown(source: string): MarkdownDocument {
  const data: Record<string, FrontmatterValue> = {};
  const opening = /^\uFEFF?---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!opening) return { data, body: source };
  const closingPattern = /^---[ \t]*(?:\r?\n|$)/gm;
  closingPattern.lastIndex = opening[0].length;
  const closing = closingPattern.exec(source);
  if (!closing) metadataError(1, '缺少结束分隔符 ---');

  const lines = source.slice(opening[0].length, closing.index).split(/\r?\n/).slice(0, -1);
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    const line = index + 2;
    if (/^[ \t]*(?:#.*)?$/.test(text)) continue;
    let key: string;
    let rest: string;
    if (text.startsWith('"') || text.startsWith("'")) {
      const quoted = readQuoted(text, line);
      key = quoted.value;
      rest = text.slice(quoted.end);
    } else {
      const match = /^([\p{L}_][\p{L}\p{N}_-]*)(.*)$/u.exec(text);
      if (!match) metadataError(line, '只支持顶层键值；特殊字段名请使用引号');
      key = match[1];
      rest = match[2];
    }
    if (!/^:(?:[ \t]|$)/.test(rest)) metadataError(line, '字段名后需要冒号和空格');
    if (Object.hasOwn(data, key)) metadataError(line, `字段 ${key} 重复`);
    const rawValue = trimYaml(rest.slice(1));
    let value: FrontmatterValue;
    if (!rawValue || rawValue.startsWith('#')) {
      const items: string[] = [];
      let indentation: number | undefined;
      while (index + 1 < lines.length) {
        const next = lines[index + 1];
        if (/^[ \t]*(?:#.*)?$/.test(next)) {
          index += 1;
          continue;
        }
        const item = /^( *)-[ \t]+(.*)$/.exec(next);
        if (!item) break;
        if (indentation !== undefined && item[1].length !== indentation) {
          metadataError(index + 3, '数组元素必须使用相同缩进，不支持嵌套');
        }
        indentation = item[1].length;
        if (/^[|>]/.test(item[2])) {
          const block = parseBlockScalar(lines, index + 1, trimYaml(item[2]), indentation);
          items.push(block.value);
          index = block.end;
        } else {
          items.push(stringItem(parseScalar(item[2], index + 3), index + 3));
          index += 1;
        }
      }
      if (!items.length) metadataError(line, '字段缺少值；空数组请写成 []');
      value = items;
    } else if (/^[|>]/.test(rawValue)) {
      const block = parseBlockScalar(lines, index, rawValue, 0);
      value = block.value;
      index = block.end;
    } else if (rawValue.startsWith('[')) {
      const array = parseFlowArray([rawValue, ...lines.slice(index + 1)].join('\n'), line);
      value = array.value;
      index += array.lines;
    } else {
      value = parseScalar(rawValue, line);
    }
    Object.defineProperty(data, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return { data, body: source.slice(closing.index + closing[0].length) };
}

function quoteString(value: string) {
  return JSON.stringify(value).replace(/[\x7f-\x9f\u2028\u2029]/g, (character) => {
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

export function serializeMarkdown(data: Record<string, FrontmatterValue>, body: string): string {
  const lines = Object.entries(data).map(([key, value]) => {
    let serialized: string;
    if (typeof value === 'string') {
      serialized = quoteString(value);
    } else if (typeof value === 'boolean') {
      serialized = String(value);
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error(`Frontmatter 字段 ${key} 的数字超出可无损表示的范围`);
      }
      serialized = Object.is(value, -0) ? '-0' : String(value);
    } else if (Array.isArray(value) && Array.from(value).every((item) => typeof item === 'string')) {
      serialized = `[${value.map(quoteString).join(', ')}]`;
    } else {
      throw new Error(`Frontmatter 字段 ${key} 只支持字符串、有限数字、布尔值或字符串数组`);
    }
    return `${quoteString(key)}: ${serialized}`;
  });
  return `---\n${lines.length ? `${lines.join('\n')}\n` : ''}---\n${body}`;
}

function escapeHtml(source: string) {
  return source.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function safeLink(href: string) {
  if (/[\s\x00-\x1f\x7f-\x9f\\<>"']/.test(href)) return false;
  if (/^\/(?!\/)/.test(href)) return true;
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    return Boolean(new URL(href).hostname);
  } catch {
    return false;
  }
}

function readInlineCode(source: string, start: number) {
  const marker = /^`+/.exec(source.slice(start))?.[0];
  if (!marker) return;
  let end = source.indexOf(marker, start + marker.length);
  while (end >= 0 && (source[end - 1] === '`' || source[end + marker.length] === '`')) {
    end = source.indexOf(marker, end + marker.length);
  }
  if (end >= 0) {
    return { content: source.slice(start + marker.length, end), end: end + marker.length };
  }
}

function readInlineLink(source: string, start: number) {
  if (source[start] !== '[') return;
  let labelEnd = start + 1;
  let depth = 1;
  while (labelEnd < source.length && source[labelEnd] !== '\n') {
    if (source[labelEnd] === '\\') {
      labelEnd += 2;
      continue;
    }
    const code = readInlineCode(source, labelEnd);
    if (code) {
      labelEnd = code.end;
      continue;
    }
    if (source[labelEnd] === '[') depth += 1;
    if (source[labelEnd] === ']') depth -= 1;
    if (depth === 0) break;
    labelEnd += 1;
  }
  if (depth !== 0 || source[labelEnd + 1] !== '(') return;
  let end = labelEnd + 2;
  depth = 1;
  while (end < source.length && depth > 0 && source[end] !== '\n') {
    if (source[end] === '(') depth += 1;
    if (source[end] === ')') depth -= 1;
    end += 1;
  }
  if (depth === 0) {
    return { label: source.slice(start + 1, labelEnd), href: source.slice(labelEnd + 2, end - 1), end };
  }
}

function renderInline(source: string, allowLinks = true): string {
  type InlineSection = { html: string; end: number; closed: boolean };
  const sections = new Map<string, InlineSection>();

  function renderSection(start: number, closing = ''): InlineSection {
    const key = `${start}:${closing}`;
    const cached = sections.get(key);
    if (cached) return cached;
    const parts: string[] = [];
    let index = start;
    while (index < source.length) {
      if (closing && index > start && source.startsWith(closing, index) && !/\s/.test(source[index - 1])) {
        const section = { html: parts.join(''), end: index + closing.length, closed: true };
        sections.set(key, section);
        return section;
      }
      const code = readInlineCode(source, index);
      if (code) {
        parts.push(`<code>${escapeHtml(code.content)}</code>`);
        index = code.end;
        continue;
      }
      if (source[index] === '`') {
        const marker = /^`+/.exec(source.slice(index))![0];
        parts.push(marker);
        index += marker.length;
        continue;
      }
      if (source[index] === '\\' && /^[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]$/.test(source[index + 1] ?? '')) {
        parts.push(escapeHtml(source[index + 1]));
        index += 2;
        continue;
      }
      const link = allowLinks ? readInlineLink(source, index) : undefined;
      if (link) {
        const label = renderInline(link.label, false);
        parts.push(safeLink(link.href) ? `<a href="${escapeHtml(link.href)}">${label}</a>` : label);
        index = link.end;
        continue;
      }
      let emphasized = false;
      for (const marker of ['***', '___', '**', '__', '*', '_']) {
        if (!source.startsWith(marker, index) || /\s/.test(source[index + marker.length] ?? ' ')) continue;
        if (marker.startsWith('_') && /[\p{L}\p{N}]/u.test(source[index - 1] ?? '')) continue;
        const section = renderSection(index + marker.length, marker);
        if (!section.closed) continue;
        if (marker.length === 3) {
          parts.push(`<strong><em>${section.html}</em></strong>`);
        } else {
          const tag = marker.length === 2 ? 'strong' : 'em';
          parts.push(`<${tag}>${section.html}</${tag}>`);
        }
        index = section.end;
        emphasized = true;
        break;
      }
      if (emphasized) continue;
      parts.push(escapeHtml(source[index]));
      index += 1;
    }
    const section = { html: closing ? '' : parts.join(''), end: index, closed: !closing };
    sections.set(key, section);
    return section;
  }
  return renderSection(0).html;
}

const headingPattern = /^ {0,3}(#{1,4})(?:[ \t]+|$)(.*)$/;
const fencePattern = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const quotePattern = /^ {0,3}>[ \t]?(.*)$/;
const listPattern = /^ {0,3}([-+*]|\d{1,9}[.)])[ \t]+(.*)$/;
const rulePattern = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const text = lines[index];
    if (!text.trim()) {
      index += 1;
      continue;
    }
    const fence = fencePattern.exec(text);
    if (fence) {
      const code: string[] = [];
      const closing = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`);
      index += 1;
      while (index < lines.length && !closing.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      if (index < lines.length) index += 1;
      continue;
    }
    const heading = headingPattern.exec(text);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2].replace(/[ \t]+#+[ \t]*$/, ''))}</h${level}>`);
      index += 1;
      continue;
    }
    if (rulePattern.test(text)) {
      html.push('<hr>');
      index += 1;
      continue;
    }
    if (quotePattern.test(text)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const quote = quotePattern.exec(lines[index]);
        if (!quote) break;
        quoted.push(quote[1]);
        index += 1;
      }
      html.push(`<blockquote>${renderMarkdown(quoted.join('\n'))}</blockquote>`);
      continue;
    }
    const list = listPattern.exec(text);
    if (list) {
      const ordered = /^\d/.test(list[1]);
      const tag = ordered ? 'ol' : 'ul';
      const start = ordered ? Number.parseInt(list[1], 10) : 1;
      const items: string[] = [];
      while (index < lines.length && !rulePattern.test(lines[index])) {
        const item = listPattern.exec(lines[index]);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        items.push(`<li>${renderInline(item[2])}</li>`);
        index += 1;
      }
      html.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</${tag}>`);
      continue;
    }
    const paragraph = [text];
    index += 1;
    while (
      index < lines.length && lines[index].trim() &&
      ![headingPattern, fencePattern, quotePattern, listPattern, rulePattern].some((pattern) => pattern.test(lines[index]))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    html.push(`<p>${renderInline(paragraph.join('\n'))}</p>`);
  }
  return html.join('\n');
}

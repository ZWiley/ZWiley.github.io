import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { CORE_SCHEMA, dump, load } from 'js-yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const bundled = await build({
  absWorkingDir: root,
  entryPoints: ['src/utils/adminMarkdown.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  metafile: true,
});
const moduleSource = `${bundled.outputFiles[0].text}\n//# sourceURL=adminMarkdown.test.bundle.mjs`;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`;
const { parseMarkdown, serializeMarkdown, renderMarkdown, readingTime } = await import(moduleUrl);
const documentWith = (metadata, body = '') => `---\n${metadata}\n---\n${body}`;

test('runtime bundle only contains the utility and existing readingTime', () => {
  assert.deepEqual(Object.keys(bundled.metafile.inputs).sort(), [
    'src/utils/adminMarkdown.ts',
    'src/utils/readingTime.ts',
  ]);
  assert.deepEqual(readingTime('你好 hello world'), { words: 4, minutes: 1 });
});

test('all existing Markdown files parse, render and round-trip unchanged', async (suite) => {
  const contentRoot = new URL('../src/content/', import.meta.url);
  const files = (await readdir(contentRoot, { recursive: true })).filter((file) => file.endsWith('.md'));
  for (const file of files) {
    await suite.test(file, async () => {
      const source = await readFile(new URL(file, contentRoot), 'utf8');
      const parsed = parseMarkdown(source);
      assert.equal(typeof parsed.data.title, 'string');
      if (Object.hasOwn(parsed.data, 'isSample')) assert.equal(typeof parsed.data.isSample, 'boolean');
      const closing = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
      assert.ok(closing);
      assert.equal(parsed.body, source.slice(closing.index + closing[0].length));
      if (file.startsWith('blog/')) {
        assert.match(parsed.data.pubDate, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(Array.isArray(parsed.data.tags));
        if (Object.hasOwn(parsed.data, 'draft')) assert.equal(typeof parsed.data.draft, 'boolean');
      } else {
        assert.equal(typeof parsed.data.year, 'string');
        assert.equal(typeof parsed.data.order, 'number');
        assert.ok(parsed.data.stack.every((item) => typeof item === 'string'));
      }
      assert.deepEqual(parseMarkdown(serializeMarkdown(parsed.data, parsed.body)), parsed);
      assertSafeHtml(renderMarkdown(parsed.body));
    });
  }
});

test('single quotes, double quotes, YAML escapes and Chinese punctuation', () => {
  const metadata = String.raw`title: 'It''s 中文：标题'
path: 'C:\notes\new'
double: "say \"hello\", \\ and \/"
escapes: "\0\a\b\t\n\v\f\r\e\ \N\_\L\P\x41\u4e2d\U0001f600"
description: 中文：这是正文 # 注释
fragment: https://example.com/path#section
quotedHash: "# 保留 # 文本"
empty: ''`;
  assert.deepEqual(parseMarkdown(documentWith(metadata)).data, {
    title: "It's 中文：标题",
    path: 'C:\\notes\\new',
    double: 'say "hello", \\ and /',
    escapes: '\0\x07\b\t\n\v\f\r\x1b \u0085\u00a0\u2028\u2029A中😀',
    description: '中文：这是正文',
    fragment: 'https://example.com/path#section',
    quotedHash: '# 保留 # 文本',
    empty: '',
  });
});

test('dates remain strings, numbers and booleans retain their types', () => {
  const metadata = `pubDate: 2026-12-13
updatedDate: 2026-12-14
count: +42
negative: -7
fraction: .125
exponent: 1.25e2
zero: -0
featured: true
draft: FALSE
upper: True
literal: "true"
year: '2026'
custom: unknown simple value`;
  const data = parseMarkdown(documentWith(metadata)).data;
  assert.deepEqual(data, {
    pubDate: '2026-12-13', updatedDate: '2026-12-14', count: 42, negative: -7,
    fraction: 0.125, exponent: 125, zero: -0, featured: true, draft: false,
    upper: true, literal: 'true', year: '2026', custom: 'unknown simple value',
  });
  assert.deepEqual(parseMarkdown(serializeMarkdown(data, '')).data, data);
});

test('finite numbers round-trip while precision-losing literals are rejected', () => {
  for (const value of [0, -0, 1e20, 1e-20, Number.MAX_VALUE, Number.MIN_VALUE, Math.PI]) {
    const parsed = parseMarkdown(serializeMarkdown({ value }, '')).data.value;
    assert.equal(parsed, value);
  }
  for (const number of ['9007199254740993', '9007199254740991.1', '0.10000000000000001', '1e-999']) {
    assert.throws(() => parseMarkdown(documentWith(`value: ${number}`)), /Frontmatter/);
  }
});

test('inline, multiline flow and block arrays retain strings and punctuation', () => {
  const metadata = `inline: ["a,b", 'It''s', 中文：冒号, https://example.com, "true", "2026", ""]
flow: [
  "first", # 注释里有 ] 和 ,
  'second',
  third,
]
block:
  - "a # b"
  # 注释
  - '中文：文本'
  - https://example.com
indentless:
- one
- two
empty: []
last: true`;
  const data = parseMarkdown(documentWith(metadata)).data;
  assert.deepEqual(data, {
    inline: ['a,b', "It's", '中文：冒号', 'https://example.com', 'true', '2026', ''],
    flow: ['first', 'second', 'third'],
    block: ['a # b', '中文：文本', 'https://example.com'],
    indentless: ['one', 'two'], empty: [], last: true,
  });
  assert.deepEqual(parseMarkdown(serializeMarkdown(data, '')).data, data);
});

test('plain array comments do not consume delimiters or later elements', () => {
  const data = parseMarkdown(documentWith('items: [one, two # ignored , ]\n, three]')).data;
  assert.deepEqual(data.items, ['one', 'two', 'three']);
});

test('literal and folded block scalars match js-yaml in fields and string arrays', async (suite) => {
  const contents = [
    [], [''], ['', ''], ['first'], ['first', 'second'], ['', 'first'],
    ['', '', 'first', '', 'second', '', ''], ['first', '', 'second'],
    ['first', '', '', 'second'], ['first', '  indented', 'last'],
    ['first', '', '  indented', '', 'last'],
    ['first', '  indented', '    deeper', '  another', 'last'],
    ['first', '\tindented', '\tnext', 'last'], ['first', '  ', '', 'last'],
    ['  first', '  second'], ['first', '  '], ['first', '', ''],
    ['# literal text', '---', 'key: value', '- not an item', 'true', '[a, b]'],
    ['quote: "a" \\ b', '中文：摘要', '<script>alert(1)</script>', '&anchor', '*alias'],
    ['\u00a0中文\u00a0', 'emoji 😀'],
  ];
  for (const marker of ['|', '|-', '|+', '>', '>-', '>+']) {
    await suite.test(marker, () => {
      for (const content of contents) {
        for (const placement of ['field', 'indented-array', 'indentless-array']) {
          const indentation = placement === 'indented-array' ? '    ' : '  ';
          const prefix = placement === 'field' ? [`description: ${marker}`]
            : ['highlights:', `${placement === 'indented-array' ? '  ' : ''}- ${marker}`];
          const sibling = placement === 'field' ? []
            : [`${placement === 'indented-array' ? '  ' : ''}- after`];
          for (const atEnd of [true, false]) {
            const lines = [
              ...prefix,
              ...content.map((line) => line ? indentation + line : ''),
              ...(atEnd ? [] : [...sibling, 'updatedDate: 2026-12-14']),
            ];
            const metadata = lines.join('\n');
            const expected = load(`${metadata}\n`, { schema: CORE_SCHEMA });
            const body = '\r\n# 正文  \r\n\r\n';
            for (const newline of ['\n', '\r\n']) {
              const source = `---${newline}${lines.join(newline)}${newline}---${newline}${body}`;
              const parsed = parseMarkdown(source);
              assert.deepEqual(parsed, { data: expected, body }, JSON.stringify(source));
              assert.deepEqual(parseMarkdown(serializeMarkdown(parsed.data, body)), parsed);
            }
          }
        }
      }
    });
  }
});

test('block scalar headers, whitespace and comment boundaries match js-yaml', () => {
  const examples = [
    'description: | # header\n  first\n  # content\n # outside\nnext: true',
    'description: >-\t# header\n\n  first\n    indented\n  last',
    'description: |+\n   \n    \nnext: true',
    'description: >+\n\n  first\n\n\n# outside\nnext: true',
    'description: >+\n  first\n    \n  # content\n\nnext: true',
    'description: |\n  first\n \t\nnext: true',
    'highlights:\n  - |+ # header\n\n    first\n    \n  # outside\n  - >-\n    second\n    line',
    'highlights:\n- |-\n # literal comment\n- >+\n first\n\n# outside\nnext: false',
    'description: |\nsummary: >-\nhighlights:\n  - |+\n  - >\nnext: true',
    'description: |-\n\n  \n  text\n  \n\n',
  ];
  for (const metadata of examples) {
    assert.deepEqual(parseMarkdown(documentWith(metadata)).data,
      load(`${metadata}\n`, { schema: CORE_SCHEMA }), JSON.stringify(metadata));
  }
});

test('CMS-style YAML dumps reopen without changing text or string-array values', () => {
  const data = {
    title: '真实文章',
    description: 'A long summary with enough words to wrap across several lines in the CMS YAML output.',
    summary: '第一段\n第二段\n',
    updatedDate: '2026-12-14',
    highlights: ['第一行\n第二行', '\n前导空行\n\n', '正文末尾保留空行\n\n\n'],
    draft: true,
    isSample: false,
  };
  for (const noArrayIndent of [false, true]) {
    const metadata = dump(data, { lineWidth: 32, noArrayIndent, noRefs: true });
    assert.match(metadata, /: >-/);
    assert.match(metadata, /: \|\n/);
    assert.match(metadata, /- \|[+-]/);
    const body = '\n正文没有二级标题。\r\n';
    const parsed = parseMarkdown(`---\n${metadata}---\n${body}`);
    assert.deepEqual(parsed, { data, body });
    assert.deepEqual(parseMarkdown(serializeMarkdown(parsed.data, body)), parsed);
  }
});

test('unsupported block headers and malformed indentation fail explicitly', async (suite) => {
  const examples = [
    'description: |2\n  text', 'description: |2-\n  text', 'description: |-2\n  text',
    'description: >+2\n  text', 'description: >2+\n  text', 'description: |0\n  text',
    'description: |--\n  text', 'description: >+-\n  text', 'description: | text\n  value',
    'description: |#comment\n  text', 'description: > -\n  text',
    'description: |\n   \n  text', 'description: >\n  first\n last',
    'description: |\n  first\n\tsecond', 'description: |\n  raw\0control',
    'highlights:\n  - |2\n    text', 'highlights:\n  - >-\n     \n    text',
    'highlights: [|, text]',
  ];
  for (const metadata of examples) {
    await suite.test(JSON.stringify(metadata), () => {
      assert.throws(() => parseMarkdown(documentWith(metadata)), /Frontmatter 第 \d+ 行/);
    });
  }
});

test('body is byte-for-byte unchanged, including CRLF, BOM and trailing whitespace', () => {
  for (const body of ['', '\n', '\n\n# 中文\n\n', 'no final newline', '\r\n# 标题  \r\n\r\n', '\uFEFF内容\0\r\n', '---\nbody\n---']) {
    for (const header of ['---\ntitle: x\n---\n', '\uFEFF---\r\ntitle: x\r\n---\r\n']) {
      const parsed = parseMarkdown(header + body);
      assert.equal(parsed.body, body);
      assert.deepEqual(parseMarkdown(serializeMarkdown(parsed.data, body)), parsed);
    }
    assert.equal(parseMarkdown(serializeMarkdown({}, body)).body, body);
  }
  for (const source of ['', '# Heading\r\n\r\n', '\n---\nnot frontmatter', '---not-a-delimiter']) {
    assert.deepEqual(parseMarkdown(source), { data: {}, body: source });
  }
  assert.deepEqual(parseMarkdown('---\n---'), { data: {}, body: '' });
});

test('YAML whitespace does not trim meaningful Unicode spaces', () => {
  const data = parseMarkdown(documentWith('title: \u00a0中文\u00a0\narray: [\u00a0item\u00a0]')).data;
  assert.deepEqual(data, { title: '\u00a0中文\u00a0', array: ['\u00a0item\u00a0'] });
});

test('serialization preserves unknown and unusual keys without prototype pollution', () => {
  const data = Object.fromEntries([
    ['__proto__', 'unchanged'], ['constructor', 'ordinary value'], ['updatedDate', '2026-12-13'],
    ['中文字段', '中文：内容'], ['a: b\n"', '\n\r\t\0\x7f\u0085\u2028\u2029\ud800'],
    ['', 'empty key'], ['arrays', ['[a]', '{x}', '&anchor', '#hash', 'null']],
  ]);
  const parsed = parseMarkdown(serializeMarkdown(data, '正文'));
  assert.deepEqual(parsed.data, data);
  assert.equal(Object.getPrototypeOf(parsed.data), Object.prototype);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(parseMarkdown(documentWith('__proto__: plain')).data.__proto__, 'plain');
});

test('unsupported and malformed metadata fail explicitly with a line number', async (suite) => {
  const examples = [
    'field:', 'field: null', 'field: ~', 'field: { child: value }', 'field:\n  child: value',
    'field: &anchor value', 'field: *anchor',
    'field: !!str value', '<<: *defaults', '? complex\n: value', 'field: a: b',
    'field: first\n  continuation', 'field: "unclosed', "field: 'unclosed",
    'field: "first\nsecond"', 'field: "a" trailing', 'field: "a"#not-separated',
    'field: "\\q"', 'field: "\\u123"', 'field: "\\U00110000"', 'field: "raw\0control"',
    'field: [a', 'field: [a,, b]', 'field: [,a]', 'field: ["a" "b"]',
    'field: [[a]]', 'field: [{x: y}]', 'field: [true]', 'field: [1]', 'field: [null]',
    'field: [] garbage', 'field:\n  - true', 'field:\n  - one\n    - two',
    'field: a\nfield: b', 'field: a\n"field": b', '\tfield: value',
    'field: 9007199254740993', 'field: 1e309', 'field: 1e-999', 'field: .inf',
    'field: .NaN', 'field: 0xff', 'field: 0o77', 'field: 1_000',
    'field: 2026-12-13T10:20:30Z',
  ];
  for (const metadata of examples) {
    await suite.test(JSON.stringify(metadata), () => {
      assert.throws(() => parseMarkdown(documentWith(metadata)), /Frontmatter 第 \d+ 行/);
    });
  }
  assert.throws(() => parseMarkdown('---\nfield: value'), /结束分隔符/);
});

test('serializer rejects unsupported runtime values instead of emitting corrupt YAML', () => {
  for (const value of [NaN, Infinity, -Infinity, null, undefined, {}, [1], [true], [null], new Array(2)]) {
    assert.throws(() => serializeMarkdown({ field: value }, ''), /Frontmatter 字段 field/);
  }
});

test('headings, emphasis, paragraphs, quotes, lists and rules render', () => {
  assert.equal(renderMarkdown('# one\n## two\n### three\n#### four'),
    '<h1>one</h1>\n<h2>two</h2>\n<h3>three</h3>\n<h4>four</h4>');
  assert.equal(renderMarkdown('**bold** *italic* __bold__ _italic_ ***both***'),
    '<p><strong>bold</strong> <em>italic</em> <strong>bold</strong> <em>italic</em> <strong><em>both</em></strong></p>');
  assert.equal(renderMarkdown('> quoted **text**\n>\n> - item'),
    '<blockquote><p>quoted <strong>text</strong></p>\n<ul><li>item</li></ul></blockquote>');
  assert.equal(renderMarkdown('- first\n- second\n\n3. third\n4. fourth'),
    '<ul><li>first</li><li>second</li></ul>\n<ol start="3"><li>third</li><li>fourth</li></ol>');
  assert.equal(renderMarkdown('paragraph\nnext line\n\n---\n***\n_ _ _'),
    '<p>paragraph\nnext line</p>\n<hr>\n<hr>\n<hr>');
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown('snake_case_text \\*literal\\*'), '<p>snake_case_text *literal*</p>');
});

test('inline and fenced code escape HTML and never parse their contents', () => {
  assert.equal(renderMarkdown('`<img src=x onerror=alert(1)> **x**`'),
    '<p><code>&lt;img src=x onerror=alert(1)&gt; **x**</code></p>');
  assert.equal(renderMarkdown('``a ` b``'), '<p><code>a ` b</code></p>');
  assert.equal(renderMarkdown('````html\n```\n<script>alert("x")</script>\n````'),
    '<pre><code>```\n&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</code></pre>');
  assert.equal(renderMarkdown('~~~"><img src=x onerror=alert(1)>\n**literal**\n~~~'),
    '<pre><code>**literal**</code></pre>');
  assert.equal(renderMarkdown('```\nunfinished <code>'), '<pre><code>unfinished &lt;code&gt;</code></pre>');
});

test('allowed links preserve labels, query strings and balanced parentheses', () => {
  const cases = [
    ['https://example.com/path?a=1&b=2', 'https://example.com/path?a=1&amp;b=2'],
    ['http://example.com', 'http://example.com'], ['HTTPS://example.com', 'HTTPS://example.com'],
    ['/中文/path#section', '/中文/path#section'], ['/', '/'],
    ['https://example.com/a_(b)', 'https://example.com/a_(b)'],
    ['/&quot;onclick=evil', '/&amp;quot;onclick=evil'],
  ];
  for (const [href, escaped] of cases) {
    assert.equal(renderMarkdown(`[**链接**](${href})`), `<p><a href="${escaped}"><strong>链接</strong></a></p>`);
  }
  assert.equal(renderMarkdown('[a](/a) [b](/b)'), '<p><a href="/a">a</a> <a href="/b">b</a></p>');
});

test('code, emphasis and links nest without reinterpreting code or href text', () => {
  const cases = [
    ['`[x](javascript:alert(1))`', '<p><code>[x](javascript:alert(1))</code></p>'],
    ['[`<img onerror="x">`](/safe)', '<p><a href="/safe"><code>&lt;img onerror=&quot;x&quot;&gt;</code></a></p>'],
    ['[`[inner](/not-a-link)` outer](/real)', '<p><a href="/real"><code>[inner](/not-a-link)</code> outer</a></p>'],
    ['**`a ** b`**', '<p><strong><code>a ** b</code></strong></p>'],
    ['*`a * b`*', '<p><em><code>a * b</code></em></p>'],
    ['**[link](/a**b)**', '<p><strong><a href="/a**b">link</a></strong></p>'],
    ['**bold *italic***', '<p><strong>bold <em>italic</em></strong></p>'],
    ['[**bold** and `code`](/path)', '<p><a href="/path"><strong>bold</strong> and <code>code</code></a></p>'],
    ['[nested [label]](/path)', '<p><a href="/path">nested [label]</a></p>'],
    ['[outer [inner](/inner)](/outer)', '<p><a href="/outer">outer [inner](/inner)</a></p>'],
  ];
  for (const [source, expected] of cases) assert.equal(renderMarkdown(source), expected, source);
});

test('repeated unclosed emphasis stays literal without exponential reparsing', () => {
  const source = '*unclosed '.repeat(128);
  assert.equal(renderMarkdown(source), `<p>${source}</p>`);
});

test('unsafe URLs never become clickable', async (suite) => {
  const urls = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://example.com', 'mailto:me@example.com',
    '//evil.example', '///evil.example', '/\\evil.example', '\\evil.example',
    'https:\\evil.example', 'https://good.example\\@evil.example',
    'https://', 'https://[invalid', '/safe"onclick="evil', '/safe\'onclick=evil',
    '/safe\tpath', '/safe\rpath', '/safe\npath', '/safe\0path', '/safe\u007fpath',
    ' javascript:alert(1)', 'https://good.example /bad', 'javascript&#58;alert(1)',
    'jav&#x61;script:alert(1)', '&#47;&#47;evil.example', 'relative/path', '#fragment',
  ];
  for (const href of urls) {
    await suite.test(JSON.stringify(href), () => {
      const html = renderMarkdown(`[link](${href})`);
      assert.doesNotMatch(html, /<a\b/i);
      assertSafeHtml(html);
    });
  }
});

test('raw HTML, broken markup and code-placeholder attacks remain inert', () => {
  const payloads = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>',
    '<svg/onload=alert(1)>', '</code><iframe srcdoc="<script>alert(1)</script>">',
    '<!--<script>-->', '&lt;script&gt;alert(1)&lt;/script&gt;',
    '[<img src=x onerror=alert(1)>](/safe)',
    '[x](https://example.com/`" onmouseover="alert(1)`)',
  ];
  const tokens = ['\0CODE0\0', '\0INLINE0\0', '\u00010\u0002', '@@CODE0@@', '%%CODE_0%%', '__CODE_0__', '{{0}}'];
  for (const payload of [...payloads, ...tokens]) {
    for (const markdown of [payload, `# ${payload}`, `> ${payload}`, `- ${payload}`, `**${payload}**`, `\`${payload}\``]) {
      assertSafeHtml(renderMarkdown(markdown));
    }
  }
  for (const token of tokens) {
    const html = renderMarkdown(`${token} \`<script>SECRET</script>\` ${token}`);
    assert.equal(html.split('SECRET').length - 1, 1);
    assert.equal(html.split('<code>').length - 1, 1);
    assertSafeHtml(html);
  }
});

test('deterministic generated strings round-trip without trimming or type changes', () => {
  const alphabet = ['中', '：', 'a', '0', ' ', '\n', '\r', '\t', '"', "'", '\\', '[', ']', ':', '#', '&', '<', '>', '\0', '\u0085', '\ud800', '😀'];
  let seed = 20261213;
  for (let iteration = 0; iteration < 200; iteration += 1) {
    let value = '';
    for (let character = 0; character < 60; character += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      value += alphabet[seed % alphabet.length];
    }
    const data = { value, array: ['', value, '2026-12-13'], count: iteration, enabled: iteration % 2 === 0 };
    const body = `\r\n${value}\n\n`;
    assert.deepEqual(parseMarkdown(serializeMarkdown(data, body)), { data, body });
    assertSafeHtml(renderMarkdown(value));
  }
});

function assertSafeHtml(html) {
  const withoutGeneratedTags = html.replace(
    /<\/?(?:p|h[1-4]|strong|em|code|pre|blockquote|ul|li)>|<ol(?: start="\d+")?>|<\/ol>|<hr>|<a href="[^"<>]*">|<\/a>/g,
    '',
  );
  assert.doesNotMatch(withoutGeneratedTags, /[<>]/);
  for (const match of html.matchAll(/<a href="([^"]*)">/g)) {
    assert.match(match[1], /^(?:https?:\/\/|\/(?!\/))/i);
    assert.doesNotMatch(match[1], /[\s\x00-\x1f\x7f-\x9f\\]/);
  }
}

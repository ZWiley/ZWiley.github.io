import { build } from 'esbuild';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2] ?? '/tmp/wileyz-admin-browser.html';
const content = { blog: [], projects: [], site: JSON.parse(await readFile(join(root, 'src/content/site.json'), 'utf8')) };
for (const collection of ['blog', 'projects']) {
  for (const name of await readdir(join(root, 'src/content', collection))) {
    if (!name.endsWith('.md')) continue;
    const path = `src/content/${collection}/${name}`;
    content[collection].push({ slug: name.slice(0, -3), path, content: await readFile(join(root, path), 'utf8') });
  }
}
const compiled = await build({ absWorkingDir: root, entryPoints: ['src/scripts/admin.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
const html = (await readFile(join(root, 'dist/admin/index.html'), 'utf8'))
  .replace(/<script\b[^>]*\bsrc="[^"]*"[^>]*>[\s\S]*?<\/script>/g, '')
  .replaceAll('/fonts/', `${pathToFileURL(join(root, 'public/fonts')).href}/`);

function mockBackend(initial, mode) {
  const saved = new Map();
  Object.defineProperty(window, 'localStorage', { value: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, String(value)),
    removeItem: (key) => saved.delete(key),
  } });
  const files = new Map([...initial.blog, ...initial.projects].map((file) => [file.path, { ...file, sha: 'initial' }]));
  files.set('src/content/site.json', { path: 'src/content/site.json', content: JSON.stringify(initial.site), sha: 'initial' });
  window.fixture = { files, mutations: 0, confirm: false, errors: [], saved };
  window.addEventListener('error', (event) => window.fixture.errors.push(event.message));
  window.addEventListener('unhandledrejection', (event) => window.fixture.errors.push(String(event.reason)));
  window.confirm = () => window.fixture.confirm;
  const json = (value, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status }));
  const base64 = (text) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(''));
  const from64 = (text) => new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
  window.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path === '/__local-admin/status') return mode === 'local' ? json({ ok: true, mode: 'local' }) : json({}, 404);
    if (path === '/__local-admin/content') return json({
      blog: [...files.values()].filter((file) => file.path.includes('/blog/')),
      projects: [...files.values()].filter((file) => file.path.includes('/projects/')),
      site: JSON.parse(files.get('src/content/site.json').content),
    });
    if (path === '/__local-admin/file') {
      const body = JSON.parse(options.body);
      if (options.method === 'DELETE') files.delete(body.path);
      else files.set(body.path, { path: body.path, content: body.content, slug: body.path.split('/').pop().slice(0, -3) });
      window.fixture.mutations++;
      return json({ ok: true });
    }
    if (!path.startsWith('https://api.github.com/repos/')) throw new Error(`Unexpected request: ${path}`);
    if (options.headers.Authorization === 'Bearer invalid-test-token') return json({ message: 'Bad credentials' }, 401);
    const parsed = new URL(path);
    if (!parsed.pathname.includes('/contents/')) return json({ permissions: { push: true }, archived: false });
    const filePath = decodeURIComponent(parsed.pathname.split('/contents/')[1]);
    const file = files.get(filePath);
    if (options.method === 'GET') {
      if (['src/content/blog', 'src/content/projects'].includes(filePath)) {
        return json([...files.keys()].filter((key) => key.startsWith(`${filePath}/`)).map((key) => ({ type: 'file', path: key })));
      }
      return file ? json({ ...file, type: 'file', encoding: 'base64', content: base64(file.content) }) : json({ message: 'Not found' }, 404);
    }
    const body = JSON.parse(options.body);
    if (body.sha !== file?.sha) return json({ message: 'sha does not match' }, 409);
    const sha = `saved-${++window.fixture.mutations}`;
    if (options.method === 'DELETE') files.delete(filePath);
    else files.set(filePath, { path: filePath, sha, content: from64(body.content) });
    return json({ content: { sha }, commit: { sha } });
  };
}

const sourceFor = (mode) => html.replace('<head>', `<head><script>(${mockBackend.toString()})(${JSON.stringify(content).replaceAll('<', '\\u003c')}, ${JSON.stringify(mode)});</script>`)
  .replace('</body>', `<script type="module">${compiled.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script></body>`);

async function runChecks() {
  const results = document.querySelector('#results');
  let count = 0;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
    count++;
  };
  const wait = async (predicate) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error('等待界面超时');
  };
  try {
    for (const mode of ['local', 'github']) {
      const frame = document.querySelector(`#${mode}`);
      await wait(() => frame.contentDocument?.querySelector('#workspace'));
      const view = frame.contentWindow;
      const page = frame.contentDocument;
      const query = (selector) => page.querySelector(selector);
      const change = (selector, value) => {
        const input = query(selector);
        input.value = value;
        input.dispatchEvent(new view.Event('input', { bubbles: true }));
      };
      if (mode === 'github') {
        await wait(() => !query('#login-panel').hidden);
        check(query('[name=owner]').value === 'ZWiley', '默认仓库');
        change('[name=token]', 'invalid-test-token');
        query('#connection-form').requestSubmit();
        await wait(() => query('#notice').textContent.includes('401'));
        check(!view.fixture.saved.has('wileyz-admin-gh'), '错误 Token 不保存');
        change('[name=token]', 'valid-test-token');
        query('#connection-form').requestSubmit();
      }
      await wait(() => !query('#workspace').hidden);
      check(view.fixture.mutations === 0, '连接不修改内容');
      query('[data-list=blog] button').click();
      const form = query('[data-editor=blog]');
      const selectedPath = query('[data-path=blog]').textContent;
      check(form.elements.slug.readOnly, '已有文章 slug 只读');
      change('[data-editor=blog] [name=title]', '界面测试：中文标题');
      change('[data-editor=blog] [name=body]', '## 小标题\n\n**重点** *斜体*\n\n<script>window.xss=true</script>\n\n[危险](javascript:alert(1))');
      query('[data-editor=blog] [data-view=split]').click();
      check(!query('[data-editor=blog] .markdown-preview').hidden, '双栏预览显示');
      check(query('[data-editor=blog] .markdown-preview strong')?.textContent === '重点', '粗体预览');
      check(!query('[data-editor=blog] .markdown-preview script'), '预览无脚本节点');
      check(!query('[data-editor=blog] .markdown-preview a'), '危险链接不可点击');
      check(!view.xss, '脚本未执行');
      query('[data-list=blog] li:nth-child(2) button').click();
      check(query('[data-path=blog]').textContent === selectedPath, '拒绝丢弃未保存内容');
      query('[data-tab=projects]').click();
      query('[data-tab=blog]').click();
      check(form.elements.title.value === '界面测试：中文标题', '切标签保留编辑');
      if (mode === 'github') {
        view.fixture.files.set(selectedPath, { ...view.fixture.files.get(selectedPath), sha: 'changed-remotely', content: view.fixture.files.get(selectedPath).content.replace('title:', 'extra: "远端新增"\ntitle:') });
        form.requestSubmit();
        await wait(() => !query('#conflict-panel').hidden);
        check(form.elements.title.value === '界面测试：中文标题', '冲突保留本地编辑');
        check(view.fixture.mutations === 0, '冲突不会自动覆盖');
        query('#keep-local').click();
      }
      let writes = view.fixture.mutations;
      form.requestSubmit();
      await wait(() => view.fixture.mutations > writes && !query('#workspace').inert);
      check(view.fixture.files.get(selectedPath).content.includes('界面测试：中文标题'), '文章保存');
      query('[data-new=blog]').click();
      change('[data-editor=blog] [name=slug]', 'browser-test');
      change('[data-editor=blog] [name=title]', '新文章');
      change('[data-editor=blog] [name=description]', '测试摘要');
      change('[data-editor=blog] [name=tags]', '工程, "含,逗号", 中文');
      writes = view.fixture.mutations;
      form.requestSubmit();
      await wait(() => view.fixture.mutations > writes && !query('#workspace').inert);
      check(view.fixture.files.has('src/content/blog/browser-test.md'), '新文章创建');
      check(form.elements.draft.checked, '新文章默认草稿');
      check(form.elements.tags.value.includes('"含,逗号"'), '逗号标签不丢失');
      query('[data-delete=blog]').click();
      check(view.fixture.files.has('src/content/blog/browser-test.md'), '删除须确认');
      view.fixture.confirm = true;
      writes = view.fixture.mutations;
      query('[data-delete=blog]').click();
      await wait(() => view.fixture.mutations > writes && !query('#workspace').inert);
      check(!view.fixture.files.has('src/content/blog/browser-test.md'), '确认后删除');
      query('[data-tab=projects]').click();
      query('[data-new=projects]').click();
      const project = query('[data-editor=projects]');
      for (const [name, value] of Object.entries({ slug: 'browser-project', title: '新作品', subtitle: '副标题', summary: '作品摘要', role: '作者', order: '-2.5', stack: 'Astro, TypeScript', highlights: '第一点\n第二点' })) change(`[data-editor=projects] [name=${name}]`, value);
      writes = view.fixture.mutations;
      project.requestSubmit();
      await wait(() => view.fixture.mutations > writes && !query('#workspace').inert);
      check(/"?order"?: -2\.5/.test(view.fixture.files.get('src/content/projects/browser-project.md').content), '作品保存数字排序');
      check(project.elements.highlights.value === '第一点\n第二点', '亮点往返');
      query('[data-tab=site]').click();
      const site = query('#site-form');
      change('#site-form [name=name]', '测试站名');
      change('#site-form [name="intro.paragraphs"]', '只有一段');
      writes = view.fixture.mutations;
      site.requestSubmit();
      await wait(() => query('#notice').textContent.includes('需要两段'));
      check(view.fixture.mutations === writes, '错误导语不会保存');
      change('#site-form [name="intro.paragraphs"]', '第一段\n第二段');
      query('[data-add=tools]').click();
      const row = query('[data-repeater=tools]').lastElementChild;
      row.querySelector('[data-key=category]').value = '新工具组';
      row.querySelector('[data-key=items]').value = '中文工具, "工具,二"';
      site.requestSubmit();
      await wait(() => view.fixture.mutations > writes && !query('#workspace').inert);
      const config = JSON.parse(view.fixture.files.get('src/content/site.json').content);
      check(config.name === '测试站名', '站点保存');
      check(config.about.tools.at(-1).items[1] === '工具,二', '工具分组保存');
      query('[data-tab=blog]').click();
      query('[data-list=blog] button').click();
      for (const width of [375, 768, 1440]) {
        frame.style.width = `${width}px`;
        await new Promise((resolve) => requestAnimationFrame(resolve));
        check(page.documentElement.scrollWidth <= page.documentElement.clientWidth, `${mode} ${width}px 无横向溢出`);
      }
      const before = page.documentElement.dataset.theme;
      query('#theme-toggle').click();
      check(page.documentElement.dataset.theme !== before, '主题切换');
      query('#theme-toggle').click();
      check(view.fixture.errors.length === 0, `无浏览器异常：${view.fixture.errors.join(', ')}`);
      if (mode === 'github') {
        check(view.fixture.saved.has('wileyz-admin-gh'), '有效连接保存在浏览器');
        query('#disconnect').click();
        check(!view.fixture.saved.has('wileyz-admin-gh'), '断开清除 Token');
        check(!query('#login-panel').hidden, '断开回到登录页');
      }
    }
    document.querySelector('#local').style.width = '375px';
    document.querySelector('#github').style.width = '1440px';
    results.textContent = `PASS · ${count} browser assertions · local + mocked GitHub · 375 / 768 / 1440px`;
    document.title = `PASS ${count} · Admin browser checks`;
  } catch (error) {
    results.textContent = `FAIL after ${count} checks: ${error.stack}`;
    document.title = 'FAIL · Admin browser checks';
  }
}

const browserScript = `
document.querySelector('#local').srcdoc=${JSON.stringify(sourceFor('local')).replaceAll('<', '\\u003c')};
document.querySelector('#github').srcdoc=${JSON.stringify(sourceFor('github')).replaceAll('<', '\\u003c')};
(${runChecks.toString().replaceAll('</script', '<\\/script')})();
`;
new Script(browserScript);
const fixture = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Admin browser checks</title></head>
  <body>
    <h1 id="results">Running isolated browser checks…</h1>
    <p>All network requests are mocked. No tokens, commits or real file writes.</p>
    <h2>Local mobile preview</h2>
    <iframe id="local" style="width:375px;height:1000px;border:0"></iframe>
    <h2>GitHub desktop preview</h2>
    <iframe id="github" style="width:1440px;height:1000px;border:0"></iframe>
    <script>${browserScript}</script>
  </body>
</html>`;
await writeFile(output, fixture);
console.log(output);

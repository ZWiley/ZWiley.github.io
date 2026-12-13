import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = await build({
  absWorkingDir: root,
  entryPoints: ['src/utils/adminStorage.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
});
const { AdminStorage, ContentConflict, encodeContent, decodeContent } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);
const siteSource = await readFile(join(root, 'src/content/site.json'), 'utf8');
const expectedCounts = {};
for (const collection of ['blog', 'projects']) {
  expectedCounts[collection] = (await readdir(join(root, 'src/content', collection)))
    .filter((name) => /^[a-z0-9][a-z0-9-]*\.md$/.test(name)).length;
}

test('UTF-8 Base64 preserves Chinese, emoji, combining marks and long text', () => {
  for (const content of ['', '标题：你好 🌱 café\n"special"', '中文😀'.repeat(50000)]) {
    assert.equal(decodeContent(encodeContent(content)), content);
  }
});

test('GitHub verification, branch reads, create/update/delete and safe SHA conflict handling', async () => {
  const originalFetch = globalThis.fetch;
  const config = { owner: 'test-owner', repo: 'test-repo', branch: 'draft/work', token: 'test-only-token' };
  const files = new Map([
    ['src/content/site.json', { content: siteSource, sha: 'site-first' }],
    ['src/content/blog/old.md', { content: '---\ntitle: "旧文"\n---\n正文', sha: 'blog-first' }],
    ['src/content/projects/demo.md', { content: '---\ntitle: "作品"\n---\n正文', sha: 'project-first' }],
  ]);
  let revision = 0;
  let readOnly = false;
  let push = true;
  let mutationCount = 0;
  const calls = [];
  const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer test-only-token');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    calls.push({ url, options });
    if (parsed.pathname === '/repos/test-owner/test-repo') return response({ permissions: { push }, archived: false });
    const path = decodeURIComponent(parsed.pathname.split('/contents/')[1]);
    if (options.method === 'GET') {
      assert.equal(parsed.searchParams.get('ref'), config.branch);
      if (['src/content/blog', 'src/content/projects'].includes(path)) {
        const entries = [...files.keys()].filter((key) => key.startsWith(`${path}/`)).map((key) => ({ type: 'file', path: key }));
        return entries.length ? response(entries) : response({ message: 'Not found' }, 404);
      }
      const file = files.get(path);
      return file ? response({ type: 'file', path, ...file, content: encodeContent(file.content), encoding: 'base64' }) : response({ message: 'Not Found' }, 404);
    }
    const body = JSON.parse(options.body);
    assert.equal(body.branch, config.branch);
    if (readOnly) return response({ message: 'Resource not accessible by personal access token' }, 403);
    const previous = files.get(path);
    if (body.sha !== previous?.sha) return response({ message: 'sha does not match' }, 409);
    if (previous && !body.sha) return response({ message: 'sha is required' }, 422);
    mutationCount++;
    const sha = `revision-${++revision}`;
    if (options.method === 'DELETE') files.delete(path);
    else files.set(path, { content: decodeContent(body.content), sha });
    return response({ content: options.method === 'DELETE' ? null : { sha }, commit: { sha: `commit-${revision}` } });
  };
  try {
    const storage = new AdminStorage(config);
    await storage.verify();
    assert.equal(mutationCount, 0, 'the wrong-SHA permission probe must never create a commit');
    push = false;
    await assert.rejects(storage.verify(), /不能写入/);
    push = true;
    readOnly = true;
    await assert.rejects(storage.verify(), /403/);
    readOnly = false;
    const content = await storage.load();
    assert.equal(content.blog.length, 1);
    assert.equal(content.projects.length, 1);
    assert.deepEqual(content.site, JSON.parse(siteSource));
    const path = 'src/content/blog/new.md';
    assert.match(await storage.save(path, '新文章 🌱'), /\/commit\/commit-1$/);
    assert.equal(files.get(path).content, '新文章 🌱');
    await storage.save(path, '第二版');
    assert.equal(files.get(path).sha, 'revision-2');
    files.set(path, { content: '别人写的新版本', sha: 'remote-new' });
    let conflict;
    try { await storage.save(path, '我未保存的编辑'); }
    catch (error) { conflict = error; }
    assert.ok(conflict instanceof ContentConflict);
    assert.equal(conflict.latest.content, '别人写的新版本');
    assert.equal(mutationCount, 2, 'conflicts never retry/overwrite automatically');
    storage.acceptRevision(path, conflict.latest);
    await storage.save(path, '人工合并后的版本');
    assert.equal(files.get(path).content, '人工合并后的版本');
    files.delete(path);
    await assert.rejects(storage.save(path, '本地仍存在'), (error) => error instanceof ContentConflict && error.latest === null);
    storage.acceptRevision(path, null);
    await storage.save(path, '明确恢复文件');
    files.set('src/content/blog/collision.md', { content: '远端已有同名', sha: 'remote-collision' });
    await assert.rejects(storage.save('src/content/blog/collision.md', '新建内容'), ContentConflict);
    await storage.remove(path);
    assert.equal(files.has(path), false);
    const beforeInvalid = calls.length;
    await assert.rejects(storage.remove('src/content/site.json'), /只能编辑/);
    await assert.rejects(storage.save('../escape.md', ''), /只能编辑/);
    await assert.rejects(storage.save('src/content/blog/end.md\n', ''), /只能编辑/);
    assert.equal(calls.length, beforeInvalid);
    readOnly = true;
    await assert.rejects(storage.save('src/content/blog/old.md', 'not allowed'), /403/);
    assert.equal(files.get('src/content/blog/old.md').sha, 'blog-first');
    readOnly = false;
    for (const key of files.keys()) if (key !== 'src/content/site.json') files.delete(key);
    const empty = await storage.load();
    assert.deepEqual(empty.blog, []);
    assert.deepEqual(empty.projects, []);
    await storage.save('src/content/blog/restart.md', '第一篇新文章');
    assert.equal(files.get('src/content/blog/restart.md').content, '第一篇新文章');
  } finally { globalThis.fetch = originalFetch; }
});

test('real configureServer middleware reads, writes and confines content in an isolated copy', async () => {
  const pluginBundle = await build({
    absWorkingDir: root,
    entryPoints: ['src/utils/localAdminPlugin.ts'],
    bundle: true, write: false, format: 'esm', platform: 'node', target: 'es2022',
  });
  const { default: localAdminPlugin } = await import(`data:text/javascript;base64,${Buffer.from(pluginBundle.outputFiles[0].text).toString('base64')}`);
  const temporary = await mkdtemp(join(tmpdir(), 'wileyz-admin-api-'));
  await cp(join(root, 'src/content'), join(temporary, 'src/content'), { recursive: true });
  let middleware;
  await localAdminPlugin().configureServer({
    config: { root: temporary, server: {}, logger: { error: (message) => { throw new Error(message); } } },
    middlewares: { use: (prefix, handler) => { assert.equal(prefix, '/__local-admin'); middleware = handler; } },
  });
  const request = async (route, method = 'GET', body, extraHeaders = {}, remoteAddress = '127.0.0.1') => {
    const input = Readable.from(body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]);
    Object.assign(input, { url: route, method, headers: { host: 'localhost:4321', 'content-type': 'application/json', ...extraHeaders }, socket: { remoteAddress } });
    let status;
    let headers;
    let result;
    const response = {
      setHeader() {},
      writeHead(code, responseHeaders) { status = code; headers = responseHeaders; },
      end(content) { result = JSON.parse(content); },
    };
    await middleware(input, response);
    assert.equal(headers['Cache-Control'], 'no-store');
    return { status, result };
  };
  try {
    assert.deepEqual((await request('/status')).result, { ok: true, mode: 'local' });
    const content = (await request('/content')).result;
    assert.equal(content.blog.length, expectedCounts.blog);
    assert.equal(content.projects.length, expectedCounts.projects);
    assert.deepEqual(content.site, JSON.parse(siteSource));
    const path = 'src/content/blog/temporary.md';
    assert.equal((await request('/file', 'PUT', { path, content: '中文 🌱' })).status, 200);
    assert.equal(await readFile(join(temporary, path), 'utf8'), '中文 🌱');
    assert.equal((await request('/file', 'PUT', { path, content: '第二版' }, { origin: 'http://localhost:4321' })).status, 200);
    assert.equal(await readFile(join(temporary, path), 'utf8'), '第二版');
    assert.ok((await request('/content')).result.blog.some((entry) => entry.slug === 'temporary' && entry.content === '第二版'));
    const editedSite = JSON.parse(siteSource);
    editedSite.about.heading = '新的介绍\n中文标题';
    assert.equal((await request('/file', 'PUT', { path: 'src/content/site.json', content: JSON.stringify(editedSite) })).status, 200);
    assert.deepEqual((await request('/content')).result.site, editedSite);
    for (const invalid of ['../escape.md', 'src/content/blog/../../config/site.ts', 'src/content/blog/-bad.md', 'src/content/blog/Bad.md', 'src/content/blog/a.md\n', 'src/content/blog/a/b.md', 'src/content/blog/a.mdx', 'src/content/site.json\n']) {
      assert.equal((await request('/file', 'PUT', { path: invalid, content: '' })).status, 400, invalid);
    }
    assert.equal((await request('/file', 'PUT', '{bad json')).status, 400);
    assert.equal((await request('/file', 'PUT', { path, content: false })).status, 400);
    assert.equal((await request('/file', 'DELETE', { path: 'src/content/site.json' })).status, 400);
    assert.equal((await request('/file', 'PUT', { path: 'src/content/site.json', content: '{}' })).status, 400);
    assert.equal((await request('/file', 'PUT', { path, content: '' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await request('/file', 'PUT', { path, content: '' }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await request('/status', 'GET', undefined, { host: 'evil.example' })).status, 403);
    assert.equal((await request('/status', 'GET', undefined, {}, '192.168.0.3')).status, 403);
    assert.equal((await request('/status', 'POST')).status, 405);
    assert.equal((await request('/unknown')).status, 404);
    const linkedPath = 'src/content/blog/external.md';
    await symlink('/etc/hosts', join(temporary, linkedPath));
    assert.equal((await request('/file', 'PUT', { path: linkedPath, content: '' })).status, 403);
    assert.equal((await request('/file', 'DELETE', { path: linkedPath })).status, 403);
    await rm(join(temporary, linkedPath));
    assert.equal((await request('/file', 'DELETE', { path })).status, 200);
    assert.equal((await request('/file', 'DELETE', { path })).status, 404);
    await rm(join(temporary, 'src/content/blog'), { recursive: true });
    assert.deepEqual((await request('/content')).result.blog, []);
    assert.equal((await request('/file', 'PUT', { path, content: '重新开始' })).status, 200);
    assert.equal(await readFile(join(temporary, path), 'utf8'), '重新开始');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('real Astro dev HTTP API (ADMIN_LIVE_TEST=1)', { timeout: 30000, skip: !process.env.ADMIN_LIVE_TEST && 'requires permission to listen on loopback; set ADMIN_LIVE_TEST=1 outside the restricted sandbox' }, async () => {
  const allocator = createServer();
  allocator.listen(0, '127.0.0.1');
  await once(allocator, 'listening');
  const port = allocator.address().port;
  await new Promise((resolve) => allocator.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['node_modules/astro/astro.js', 'dev', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: root,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  server.stdout.on('data', (chunk) => { logs += chunk; });
  server.stderr.on('data', (chunk) => { logs += chunk; });
  const slug = `admin-validation-${process.pid}`;
  const path = `src/content/blog/${slug}.md`;
  const symlinkPath = `src/content/blog/${slug}-link.md`;
  const request = (endpoint, method = 'GET', body, headers = {}) => fetch(`${origin}/__local-admin/${endpoint}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) throw new Error(logs);
      try {
        const status = await request('status');
        if (status.ok) {
          assert.deepEqual(await status.json(), { ok: true, mode: 'local' });
          ready = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, logs);
    const initial = await (await request('content')).json();
    assert.equal(initial.blog.length, expectedCounts.blog);
    assert.equal(initial.projects.length, expectedCounts.projects);
    assert.deepEqual(initial.site, JSON.parse(siteSource));
    for (const file of [...initial.blog, ...initial.projects]) {
      assert.equal(file.content, await readFile(join(root, file.path), 'utf8'));
    }
    const fixture = '---\ntitle: "临时验证"\ndescription: "测试"\npubDate: 2026-12-13\ntags: []\ndraft: true\n---\n\n中文 🌱';
    assert.equal((await request('file', 'PUT', { path, content: fixture }, { Origin: origin })).status, 200);
    assert.equal(await readFile(join(root, path), 'utf8'), fixture);
    const updated = fixture.replace('中文 🌱', '修改成功');
    assert.equal((await request('file', 'PUT', { path, content: updated })).status, 200);
    assert.equal(await readFile(join(root, path), 'utf8'), updated);
    assert.ok((await (await request('content')).json()).blog.some((file) => file.slug === slug));
    for (const invalid of ['../escape.md', 'src/content/blog/../../config/site.ts', 'src/content/blog/-bad.md', 'src/content/blog/Bad.md', 'src/content/blog/a.md\n', 'src/content/blog/a/b.md', 'src/content/blog/a.mdx', 'src/content/site.json\n']) {
      assert.equal((await request('file', 'PUT', { path: invalid, content: fixture })).status, 400, invalid);
    }
    assert.equal((await request('file', 'DELETE', { path: 'src/content/site.json' })).status, 400);
    assert.equal((await request('file', 'PUT', { path: 'src/content/site.json', content: '{broken' })).status, 400);
    assert.equal((await request('file', 'PUT', { path: 'src/content/site.json', content: '{}' })).status, 400);
    assert.equal(await readFile(join(root, 'src/content/site.json'), 'utf8'), siteSource);
    assert.equal((await request('file', 'PUT', { path, content: fixture }, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await request('file', 'PUT', { path, content: fixture }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await request('status', 'GET', undefined, { Host: 'evil.example' })).status, 403);
    assert.equal((await request('status', 'POST')).status, 405);
    await symlink('/etc/hosts', join(root, symlinkPath));
    assert.equal((await request('file', 'PUT', { path: symlinkPath, content: fixture })).status, 403);
    assert.equal((await request('file', 'DELETE', { path: symlinkPath })).status, 403);
    await rm(join(root, symlinkPath));
    assert.equal((await request('file', 'DELETE', { path })).status, 200);
    assert.equal((await request('file', 'DELETE', { path })).status, 404);
    const adminPage = await (await fetch(`${origin}/admin/`)).text();
    assert.match(adminPage, /name="robots" content="noindex, nofollow"/);
    assert.match(adminPage, /内容工作台/);
  } finally {
    await Promise.all([rm(join(root, path), { force: true }), rm(join(root, symlinkPath), { force: true })]);
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
  }
});

test('static output isolates admin assets, robots and sitemap', async () => {
  const dist = join(root, 'dist');
  const files = await readdir(dist, { recursive: true });
  const adminHtml = await readFile(join(dist, 'admin/index.html'), 'utf8');
  assert.match(adminHtml, /name="robots" content="noindex, nofollow"/);
  assert.doesNotMatch(await readFile(join(dist, 'sitemap-0.xml'), 'utf8'), /\/admin\//);
  for (const file of files.filter((path) => path.endsWith('.html') && !path.startsWith('admin/'))) {
    const html = await readFile(join(dist, file), 'utf8');
    assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/);
    assert.doesNotMatch(html, /(?:href|src)="[^"]*\/admin\//);
    assert.doesNotMatch(html, /wileyz-admin-gh|__local-admin|内容工作台/);
    assert.doesNotMatch(html, /rel="stylesheet"/);
    assert.match(html, /<style>/);
    if (process.env.WILEYZ_BASELINE_DIR) {
      assert.equal(html, await readFile(join(process.env.WILEYZ_BASELINE_DIR, file), 'utf8'), file);
    }
  }
  assert.deepEqual(files.filter((path) => path.includes('__local-admin')), []);
  const css = await readFile(join(root, 'src/styles/admin.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|(?:rgb|oklch|hsl)a?\(|transition\s*:\s*all|backdrop-filter/i);
});

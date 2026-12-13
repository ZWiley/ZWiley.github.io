import { parseMarkdown, serializeMarkdown, renderMarkdown, readingTime } from '../utils/adminMarkdown';
import type { MarkdownDocument, FrontmatterValue } from '../utils/adminMarkdown';
import {
  AdminStorage, ContentConflict, configKey, sitePath,
  type Collection, type ContentFile, type ContentSnapshot, type GitHubConfig, type SiteData,
} from '../utils/adminStorage';

const element = <ElementType extends HTMLElement>(selector: string) => document.querySelector<ElementType>(selector)!;
const notice = element<HTMLDivElement>('#notice');
const workspace = element<HTMLElement>('#workspace');
const login = element<HTMLElement>('#login-panel');
const loading = element<HTMLElement>('#loading');
const connectionForm = element<HTMLFormElement>('#connection-form');
const siteForm = element<HTMLFormElement>('#site-form');
const dirtyForms = new Set<HTMLFormElement>();
const editors: Record<Collection, { file: ContentFile | null; document: MarkdownDocument }> = {
  blog: { file: null, document: { data: {}, body: '' } },
  projects: { file: null, document: { data: {}, body: '' } },
};
let storage: AdminStorage;
let snapshot: ContentSnapshot;
let localAvailable = false;
let busy = false;
let conflict: { path: string; latest: ContentFile | null; form: HTMLFormElement } | null = null;

function showNotice(message: string, error = false, commit?: string): void {
  notice.replaceChildren(document.createTextNode(message));
  notice.dataset.tone = error ? 'error' : 'success';
  notice.setAttribute('role', error ? 'alert' : 'status');
  notice.hidden = false;
  if (commit) {
    for (const [label, href] of [['查看提交 ↗', commit], ['部署进度 ↗', storage.actionsUrl]]) {
      const link = document.createElement('a');
      link.textContent = label;
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      notice.append(' ', link);
    }
  }
}

function showError(error: unknown): void {
  showNotice(error instanceof Error ? error.message : '操作失败，请重试。', true);
}

function setBusy(value: boolean): void {
  busy = value;
  workspace.inert = value;
  workspace.setAttribute('aria-busy', String(value));
  connectionForm.inert = value;
  element<HTMLButtonElement>('#disconnect').disabled = value;
}

function updateSaveState(): void {
  element('#save-state').textContent = dirtyForms.size ? '有未保存的改动' : '所有改动已保存';
}

function markDirty(form: HTMLFormElement): void {
  dirtyForms.add(form);
  updateSaveState();
}

function confirmDiscard(form?: HTMLFormElement): boolean {
  if (form ? !dirtyForms.has(form) : dirtyForms.size === 0) return true;
  return confirm('还有未保存的内容。确定放弃这些改动吗？');
}

function field(form: HTMLFormElement, name: string): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  return form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}

function formFor(collection: Collection): HTMLFormElement {
  return element<HTMLFormElement>(`[data-editor="${collection}"]`);
}

function formatList(values: string[]): string {
  return values.map((value) => {
    const needsQuotes = !value || value.trim() !== value || /[,，"\n]/.test(value);
    return needsQuotes ? JSON.stringify(value) : value;
  }).join(', ');
}

function parseList(source: string): string[] {
  const values: string[] = [];
  let start = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index <= source.length; index++) {
    const character = source[index];
    if (!quoted && (index === source.length || character === ',' || character === '，')) {
      const item = source.slice(start, index).trim();
      if (item) values.push(item.startsWith('"') ? JSON.parse(item) : item);
      start = index + 1;
    }
    if (character === '"' && !escaped) quoted = !quoted;
    escaped = character === '\\' && !escaped;
  }
  if (quoted) throw new Error('逗号分隔列表中的双引号没有闭合。');
  return values;
}

function lines(value: string): string[] {
  return value.split('\n').map((line) => line.trim()).filter(Boolean);
}

function renderList(collection: Collection): void {
  const query = element<HTMLInputElement>(`[data-search="${collection}"]`).value.trim().toLowerCase();
  const list = element<HTMLUListElement>(`[data-list="${collection}"]`);
  list.replaceChildren();
  const entries = snapshot[collection].map((file) => {
    try { return { file, data: parseMarkdown(file.content).data, error: '' }; }
    catch (error) { return { file, data: {} as Record<string, FrontmatterValue>, error: String(error) }; }
  });
  entries.sort((left, right) => collection === 'blog'
    ? String(right.data.pubDate ?? '').localeCompare(String(left.data.pubDate ?? ''))
    : Number(left.data.order ?? 0) - Number(right.data.order ?? 0));
  const filtered = entries.filter(({ file, data }) => `${data.title ?? ''} ${file.slug}`.toLowerCase().includes(query));
  element(`[data-count="${collection}"]`).textContent = `${filtered.length} / ${entries.length} ${collection === 'blog' ? '篇文章' : '件作品'}`;
  for (const { file, data, error } of filtered) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'entry-button';
    button.setAttribute('aria-pressed', String(editors[collection].file?.path === file.path));
    const title = document.createElement('strong');
    title.textContent = String(data.title ?? file.slug);
    const meta = document.createElement('span');
    meta.className = 'entry-meta';
    meta.textContent = collection === 'blog' ? String(data.pubDate ?? '') : `${data.year ?? ''} · ${data.status ?? ''}`;
    button.append(title, meta);
    const labels = [data.draft ? '草稿' : '', data.isSample ? '示例' : '', error ? '格式需检查' : ''].filter(Boolean);
    if (labels.length) {
      const badges = document.createElement('span');
      badges.className = 'entry-badges';
      badges.textContent = labels.join(' · ');
      button.append(badges);
    }
    button.addEventListener('click', () => {
      if (busy || !confirmDiscard(formFor(collection))) return;
      try { openEditor(collection, file); } catch (error) { showError(error); }
    });
    item.append(button);
    list.append(item);
  }
  if (!filtered.length) {
    const empty = document.createElement('li');
    empty.className = 'list-empty';
    empty.textContent = query ? '没有匹配的内容。' : '还没有内容，从新建开始。';
    list.append(empty);
  }
}

function refreshPreview(collection: Collection): void {
  const form = formFor(collection);
  const body = field(form, 'body').value;
  form.querySelector('.markdown-preview')!.innerHTML = renderMarkdown(body);
  const stats = readingTime(body);
  element(`[data-stats="${collection}"]`).textContent = `${stats.words} 字 / 词 · 约 ${stats.minutes} 分钟`;
}

function selectFirstEntry(collection: Collection): void {
  if (matchMedia('(min-width: 681px)').matches && formFor(collection).hidden) {
    document.querySelector<HTMLButtonElement>(`[data-list="${collection}"] .entry-button`)?.click();
  }
}

function openEditor(collection: Collection, file: ContentFile | null): void {
  const date = new Date();
  const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const document = file ? parseMarkdown(file.content) : {
    data: collection === 'blog'
      ? { title: '', description: '', pubDate: today, tags: [], featured: false, draft: true, isSample: false }
      : { title: '', subtitle: '', summary: '', year: String(date.getFullYear()), status: '进行中', role: '', order: snapshot.projects.length + 1, coverPattern: 'grid', stack: [], highlights: [], featured: false, isSample: false },
    body: '',
  };
  const form = formFor(collection);
  form.reset();
  for (const [name, value] of Object.entries(document.data)) {
    const control = field(form, name);
    if (!control) continue;
    if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = value === true;
    else control.value = Array.isArray(value)
      ? name === 'highlights' ? value.join('\n') : formatList(value)
      : String(value);
  }
  const slug = field(form, 'slug') as HTMLInputElement;
  slug.value = file?.slug ?? '';
  slug.readOnly = file !== null;
  field(form, 'body').value = document.body;
  element(`[data-path="${collection}"]`).textContent = file?.path ?? `新文件将写入 src/content/${collection}/<slug>.md`;
  form.querySelector<HTMLButtonElement>('[data-delete]')!.hidden = !file;
  editors[collection] = { file, document };
  dirtyForms.delete(form);
  updateSaveState();
  element(`[data-empty="${collection}"]`).hidden = true;
  form.hidden = false;
  clearConflict(form);
  refreshPreview(collection);
  renderList(collection);
}

function readDocument(collection: Collection): { path: string; content: string } {
  const form = formFor(collection);
  const data = { ...editors[collection].document.data };
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[name]')) {
    const name = control.name;
    if (name === 'slug' || name === 'body') continue;
    if (control instanceof HTMLInputElement && control.type === 'checkbox') data[name] = control.checked;
    else if (name === 'order') data[name] = Number(control.value);
    else if (name === 'tags' || name === 'stack') data[name] = parseList(control.value);
    else if (name === 'highlights') {
      const previous = editors[collection].document.data.highlights;
      data[name] = Array.isArray(previous) && previous.join('\n') === control.value
        ? previous : lines(control.value);
    }
    else data[name] = control.value;
  }
  const slug = field(form, 'slug').value.trim();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('文件名只能使用小写英文、数字和短横线，并以字母或数字开头。');
  const path = `src/content/${collection}/${slug}.md`;
  if (!editors[collection].file && snapshot[collection].some((file) => file.path === path)) {
    throw new Error('这个文件名已经存在。请换一个，或从左侧选择已有内容。');
  }
  return { path, content: serializeMarkdown(data, field(form, 'body').value) };
}

function saved(form: HTMLFormElement, commit?: string): void {
  dirtyForms.delete(form);
  updateSaveState();
  clearConflict(form);
  showNotice(commit
    ? '已提交到 GitHub，约 45 秒后线上自动生效。实际进度请查看 Actions；失败时按日志修正。'
    : '已写入本地文件。主站开发预览已更新；尚未提交或推送到 GitHub。', false, commit);
}

function clearConflict(form?: HTMLFormElement): void {
  if (!form || conflict?.form === form) {
    conflict = null;
    element('#conflict-panel').hidden = true;
  }
}

function handleSaveError(error: unknown, path: string, form: HTMLFormElement): void {
  if (error instanceof ContentConflict) {
    conflict = { path, latest: error.latest, form };
    element<HTMLTextAreaElement>('#remote-content').value = error.latest?.content ?? '文件已在远端删除。';
    element<HTMLButtonElement>('#load-remote').disabled = !error.latest;
    element('#conflict-panel').hidden = false;
    element('#conflict-panel').scrollIntoView({ block: 'start' });
  }
  showError(error);
}

async function saveDocument(collection: Collection): Promise<void> {
  if (busy) return;
  const form = formFor(collection);
  let path = '';
  try {
    const document = readDocument(collection);
    path = document.path;
    setBusy(true);
    showNotice(storage.github ? '正在提交到 GitHub…' : '正在写入本地…');
    const commit = await storage.save(path, document.content);
    const file = { ...document, slug: field(form, 'slug').value };
    const index = snapshot[collection].findIndex((entry) => entry.path === path);
    if (index < 0) snapshot[collection].push(file);
    else snapshot[collection][index] = file;
    openEditor(collection, file);
    saved(form, commit);
  } catch (error) { handleSaveError(error, path, form); }
  finally { setBusy(false); }
}

async function deleteDocument(collection: Collection): Promise<void> {
  const file = editors[collection].file;
  if (busy || !file || !confirm(`确定删除「${file.slug}」吗？${storage.github ? '这会创建删除提交并更新线上站点。' : '本地文件会被删除。'}${dirtyForms.has(formFor(collection)) ? '未保存的编辑也会丢弃。' : ''}`)) return;
  const form = formFor(collection);
  try {
    setBusy(true);
    const commit = await storage.remove(file.path);
    snapshot[collection] = snapshot[collection].filter((entry) => entry.path !== file.path);
    editors[collection].file = null;
    form.hidden = true;
    element(`[data-empty="${collection}"]`).hidden = false;
    renderList(collection);
    saved(form, commit);
  } catch (error) { handleSaveError(error, file.path, form); }
  finally { setBusy(false); }
}

type Repeater = 'interests' | 'timeline' | 'tools';
const repeatFields: Record<Repeater, { name: string; label: string }[]> = {
  interests: [{ name: 'title', label: '领域名称' }, { name: 'description', label: '说明' }],
  timeline: [{ name: 'year', label: '时间' }, { name: 'title', label: '经历标题' }, { name: 'description', label: '说明' }],
  tools: [{ name: 'category', label: '分组名称' }, { name: 'items', label: '工具（逗号分隔）' }],
};

function addRepeatRow(key: Repeater, values: Record<string, string | string[]> = {}): void {
  const row = document.createElement('div');
  row.className = 'repeat-row';
  for (const descriptor of repeatFields[key]) {
    const label = document.createElement('label');
    label.textContent = descriptor.label;
    const input = document.createElement('input');
    input.dataset.key = descriptor.name;
    const value = values[descriptor.name] ?? '';
    input.value = Array.isArray(value) ? formatList(value) : value;
    input.required = true;
    label.append(input);
    row.append(label);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button danger';
  remove.textContent = '移除';
  remove.setAttribute('aria-label', `移除此${key === 'tools' ? '分组' : key === 'timeline' ? '经历' : '领域'}`);
  remove.addEventListener('click', () => { row.remove(); markDirty(siteForm); });
  row.append(remove);
  element(`[data-repeater="${key}"]`).append(row);
}

function fillSite(): void {
  for (const control of siteForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[name]')) {
    const keys = control.name.split('.');
    let value: unknown = snapshot.site;
    for (const key of keys) value = (value as Record<string, unknown>)[key];
    if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = value === true;
    else control.value = Array.isArray(value) ? value.join('\n') : String(value ?? '');
  }
  for (const key of ['interests', 'timeline', 'tools'] as const) {
    element(`[data-repeater="${key}"]`).replaceChildren();
    for (const value of snapshot.site.about[key]) addRepeatRow(key, value);
  }
  dirtyForms.delete(siteForm);
  updateSaveState();
}

function readSite(): SiteData {
  const result = structuredClone(snapshot.site);
  for (const control of siteForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[name]')) {
    const keys = control.name.split('.');
    let target = result as unknown as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
    const name = keys.at(-1)!;
    target[name] = control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked
      : name === 'paragraphs' ? lines(control.value) : control.value;
  }
  if (result.intro.paragraphs.length !== 2) throw new Error('首页导语需要两段，请每行写一段。');
  for (const key of ['interests', 'timeline', 'tools'] as const) {
    const rows = element(`[data-repeater="${key}"]`).querySelectorAll('.repeat-row');
    const values = Array.from(rows, (row) => Object.fromEntries(
      Array.from(row.querySelectorAll<HTMLInputElement>('input'), (input) => [
        input.dataset.key!, input.dataset.key === 'items' ? parseList(input.value) : input.value,
      ]),
    ));
    (result.about as unknown as Record<string, unknown>)[key] = values;
  }
  return result;
}

async function connect(candidate: AdminStorage): Promise<void> {
  setBusy(true);
  try {
    if (candidate.github) await candidate.verify();
    const content = await candidate.load();
    storage = candidate;
    snapshot = content;
    dirtyForms.clear();
    clearConflict();
    fillSite();
    for (const collection of ['blog', 'projects'] as const) {
      editors[collection].file = null;
      formFor(collection).hidden = true;
      element(`[data-empty="${collection}"]`).hidden = false;
      renderList(collection);
    }
    if (candidate.github) {
      localStorage.setItem(configKey, JSON.stringify(candidate.github));
      field(connectionForm, 'token').value = '';
    }
    loading.hidden = true;
    login.hidden = true;
    workspace.hidden = false;
    element('#connection-status').textContent = candidate.github
      ? `GitHub 线上模式 · ${candidate.github.owner}/${candidate.github.repo}` : '本地直写模式';
    element('#connection-status').title = candidate.github ? `发布分支：${candidate.github.branch}` : '仅写入当前开发仓库';
    element<HTMLAnchorElement>('#actions-link').href = candidate.actionsUrl;
    element<HTMLButtonElement>('#disconnect').hidden = false;
    element('#disconnect').textContent = candidate.github ? '断开连接' : '切换连接';
    notice.hidden = true;
  } finally { setBusy(false); }
  selectFirstEntry('blog');
}

function showLogin(): void {
  loading.hidden = true;
  workspace.hidden = true;
  login.hidden = false;
  element('#disconnect').hidden = true;
  element('#connection-status').textContent = '尚未连接';
  element('#use-local').hidden = !localAvailable;
}

async function start(): Promise<void> {
  setBusy(true);
  try {
    let status: { ok?: boolean; mode?: string } = {};
    try {
      const response = await fetch('/__local-admin/status', { cache: 'no-store' });
      if (response.ok) status = await response.json();
    } catch {}
    localAvailable = status.ok === true && status.mode === 'local';
    if (localAvailable) await connect(new AdminStorage(null));
    else {
      const savedConfig = localStorage.getItem(configKey);
      if (savedConfig) {
        const config: GitHubConfig = JSON.parse(savedConfig);
        if (!['owner', 'repo', 'branch', 'token'].every((key) => typeof config[key as keyof GitHubConfig] === 'string' && config[key as keyof GitHubConfig].trim())) {
          throw new Error('保存的 GitHub 配置不完整，请重新连接。');
        }
        for (const key of ['owner', 'repo', 'branch'] as const) field(connectionForm, key).value = config[key];
        await connect(new AdminStorage(config));
      } else showLogin();
    }
  } catch (error) {
    if (localAvailable) element('#retry').hidden = false;
    else showLogin();
    showError(error);
  } finally { setBusy(false); }
}

for (const collection of ['blog', 'projects'] as const) {
  const form = formFor(collection);
  form.addEventListener('submit', (event) => { event.preventDefault(); void saveDocument(collection); });
  form.addEventListener('input', () => { markDirty(form); refreshPreview(collection); });
  form.addEventListener('change', () => markDirty(form));
  element(`[data-search="${collection}"]`).addEventListener('input', () => renderList(collection));
  element(`[data-new="${collection}"]`).addEventListener('click', () => {
    if (!busy && confirmDiscard(form)) { openEditor(collection, null); field(form, 'slug').focus(); }
  });
  element(`[data-delete="${collection}"]`).addEventListener('click', () => void deleteDocument(collection));
  form.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => button.addEventListener('click', () => {
    const mode = button.dataset.view!;
    form.querySelector<HTMLElement>('.writing-area')!.dataset.mode = mode;
    form.querySelector<HTMLElement>('.body-field')!.hidden = mode === 'preview';
    form.querySelector<HTMLElement>('.markdown-preview')!.hidden = mode === 'write';
    form.querySelectorAll('[data-view]').forEach((view) => view.setAttribute('aria-pressed', String(view === button)));
  }));
  form.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((button) => button.addEventListener('click', () => {
    const textarea = field(form, 'body') as HTMLTextAreaElement;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selection = textarea.value.slice(start, end);
    const wrappers: Record<string, [string, string, string]> = {
      H2: ['## ', '', '小标题'], H3: ['### ', '', '小标题'],
      粗体: ['**', '**', '重点文字'], 代码: ['`', '`', 'code'],
      代码块: ['```\n', '\n```', '代码'], 引用: ['> ', '', '引用内容'], 列表: ['- ', '', '列表项'],
    };
    const [prefix, suffix, placeholder] = wrappers[button.dataset.format!];
    const block = ['H2', 'H3', '代码块', '引用', '列表'].includes(button.dataset.format!);
    const lead = block && start > 0 && textarea.value[start - 1] !== '\n' ? '\n' : '';
    const tail = block && end < textarea.value.length && textarea.value[end] !== '\n' ? '\n' : '';
    const text = selection || placeholder;
    textarea.setRangeText(`${lead}${prefix}${text}${suffix}${tail}`, start, end, 'end');
    textarea.focus();
    textarea.setSelectionRange(start + lead.length + prefix.length, start + lead.length + prefix.length + text.length);
    markDirty(form);
    refreshPreview(collection);
  }));
}

const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tab]'));
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => {
    tabs.forEach((candidate) => {
      const active = candidate === tab;
      candidate.setAttribute('aria-selected', String(active));
      candidate.tabIndex = active ? 0 : -1;
      element(`#panel-${candidate.dataset.tab}`).hidden = !active;
    });
    if (tab.dataset.tab === 'blog' || tab.dataset.tab === 'projects') {
      selectFirstEntry(tab.dataset.tab);
    }
  });
  tab.addEventListener('keydown', (event) => {
    const destination = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (destination < 0) return;
    event.preventDefault();
    tabs[destination].click();
    tabs[destination].focus();
  });
});

siteForm.addEventListener('input', () => markDirty(siteForm));
siteForm.addEventListener('change', () => markDirty(siteForm));
siteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  try {
    const data = readSite();
    setBusy(true);
    const commit = await storage.save(sitePath, `${JSON.stringify(data, null, 2)}\n`);
    snapshot.site = data;
    saved(siteForm, commit);
  } catch (error) { handleSaveError(error, sitePath, siteForm); }
  finally { setBusy(false); }
});
document.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((button) => button.addEventListener('click', () => {
  addRepeatRow(button.dataset.add as Repeater);
  markDirty(siteForm);
}));

connectionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const config: GitHubConfig = {
    owner: field(connectionForm, 'owner').value.trim(),
    repo: field(connectionForm, 'repo').value.trim(),
    branch: field(connectionForm, 'branch').value.trim(),
    token: field(connectionForm, 'token').value.trim(),
  };
  try {
    showNotice('正在验证仓库权限并读取内容…');
    await connect(new AdminStorage(config));
  } catch (error) { showError(error); }
});
element('#disconnect').addEventListener('click', () => {
  if (busy || !confirmDiscard()) return;
  try {
    localStorage.removeItem(configKey);
    dirtyForms.clear();
    clearConflict();
    field(connectionForm, 'token').value = '';
    storage = new AdminStorage(null);
    showLogin();
    notice.hidden = true;
  } catch (error) { showError(error); }
});
element('#use-local').addEventListener('click', async () => {
  try { await connect(new AdminStorage(null)); } catch (error) { showError(error); }
});
element('#retry').addEventListener('click', () => void start());

element('#keep-local').addEventListener('click', () => {
  if (!conflict) return;
  storage.acceptRevision(conflict.path, conflict.latest);
  clearConflict();
  showNotice('已更新远端版本标识。你的编辑仍在，请点击保存；这次保存将以编辑区内容替换远端文件。');
});
element('#load-remote').addEventListener('click', () => {
  if (!conflict?.latest || !confirm('确定放弃这份文件的当前编辑，载入最新远端内容吗？')) return;
  try {
    const { path, latest } = conflict;
    if (path === sitePath) {
      snapshot.site = JSON.parse(latest.content);
      fillSite();
    } else {
      const collection = path.includes('/blog/') ? 'blog' : 'projects';
      const index = snapshot[collection].findIndex((file) => file.path === path);
      if (index < 0) snapshot[collection].push(latest);
      else snapshot[collection][index] = latest;
      openEditor(collection, latest);
    }
    storage.acceptRevision(path, latest);
    clearConflict();
    showNotice('已载入最新远端内容。');
  } catch (error) { showError(error); }
});

const themeToggle = element<HTMLButtonElement>('#theme-toggle');
function updateThemeButton(): void {
  const dark = document.documentElement.dataset.theme === 'dark';
  themeToggle.textContent = dark ? '亮色模式' : '暗色模式';
  themeToggle.setAttribute('aria-pressed', String(dark));
  themeToggle.setAttribute('aria-label', dark ? '切换到亮色模式' : '切换到暗色模式');
}
themeToggle.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  updateThemeButton();
  try { localStorage.setItem('wileyz-theme', theme); }
  catch { showNotice('主题已切换，但浏览器不允许保存偏好。'); }
});
updateThemeButton();
window.addEventListener('beforeunload', (event) => {
  if (!dirtyForms.size && !busy) return;
  event.preventDefault();
  event.returnValue = '';
});
void start();

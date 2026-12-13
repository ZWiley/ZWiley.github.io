import type siteData from '../content/site.json';

export type SiteData = typeof siteData;
export type Collection = 'blog' | 'projects';
export interface ContentFile {
  slug: string;
  path: string;
  content: string;
  sha?: string;
}
export interface ContentSnapshot {
  blog: ContentFile[];
  projects: ContentFile[];
  site: SiteData;
}
export interface GitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}
interface GitHubFile {
  type: string;
  path: string;
  sha: string;
  content: string;
  encoding: string;
}
interface CommitResult {
  content: GitHubFile | null;
  commit: { sha: string };
}

export const configKey = 'wileyz-admin-gh';
export const sitePath = 'src/content/site.json';
const markdownPath = /^src\/content\/(blog|projects)\/[a-z0-9][a-z0-9-]*\.md$/;

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export class ContentConflict extends Error {
  constructor(public latest: ContentFile | null) {
    super('远端文件已变化。你的编辑仍在，请先比较最新版本，再决定如何保存。');
  }
}

export function encodeContent(content: string): string {
  const bytes = new TextEncoder().encode(content);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeContent(content: string): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(atob(content.replace(/\s/g, '')), (character) => character.charCodeAt(0)),
  );
}

export class AdminStorage {
  private revisions = new Map<string, ContentFile>();

  constructor(public readonly github: GitHubConfig | null) {}

  get actionsUrl(): string {
    return `${this.repoUrl}/actions`;
  }

  get repoUrl(): string {
    const { owner, repo } = this.github ?? { owner: 'ZWiley', repo: 'ZWiley.github.io' };
    return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  private async request<Result>(endpoint: string, method = 'GET', body?: unknown): Promise<Result> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.github) {
      headers.Accept = 'application/vnd.github+json';
      headers.Authorization = `Bearer ${this.github.token}`;
      headers['X-GitHub-Api-Version'] = '2022-11-28';
    }
    const response = await fetch(endpoint, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });
    const result = await response.json();
    if (!response.ok) {
      const hint = response.status === 401 ? 'Token 无效或已过期。'
        : response.status === 403 ? '没有写入权限或请求受限，请检查 Token 权限及 GitHub 提示。'
        : response.status === 404 ? '找不到仓库、分支或文件，请检查配置和 Token 的仓库授权。' : '';
      throw new ApiError(`${hint}${result.error ?? result.message ?? '请求失败'} (${response.status})`, response.status);
    }
    return result as Result;
  }

  private endpoint(path = ''): string {
    const config = this.github!;
    const repository = `${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
    return `https://api.github.com/repos/${repository}${path}`;
  }

  private contentsEndpoint(path: string, read = true): string {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const query = read ? `?ref=${encodeURIComponent(this.github!.branch)}` : '';
    return this.endpoint(`/contents/${encoded}${query}`);
  }

  async readFile(path: string): Promise<ContentFile> {
    const file = await this.request<GitHubFile>(this.contentsEndpoint(path));
    if (file.type !== 'file' || file.encoding !== 'base64') {
      throw new Error(`${path} 不是可编辑的文本文件，或超过 GitHub Contents API 的内联读取大小。`);
    }
    return {
      path,
      slug: path.split('/').pop()!.replace(/\.md$/, ''),
      content: decodeContent(file.content),
      sha: file.sha,
    };
  }

  async verify(): Promise<void> {
    if (!this.github) return;
    const repository = await this.request<{ permissions?: { push?: boolean }; archived: boolean }>(this.endpoint());
    if (repository.archived || !repository.permissions?.push) {
      throw new Error('当前账号不能写入该仓库，或仓库已归档。请使用有写入权限的账号。');
    }
    const file = await this.readFile(sitePath);
    try {
      await this.request(this.contentsEndpoint(sitePath, false), 'PUT', {
        message: 'Verify admin access without changing content',
        content: encodeContent(file.content),
        sha: '0000000000000000000000000000000000000000',
        branch: this.github.branch,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return;
      throw error;
    }
    throw new Error('GitHub 未按预期拒绝权限探测，请检查仓库提交记录后再连接。');
  }

  async load(): Promise<ContentSnapshot> {
    if (!this.github) return this.request('/__local-admin/content');
    const siteFile = await this.readFile(sitePath);
    const snapshot: ContentSnapshot = { blog: [], projects: [], site: JSON.parse(siteFile.content) };
    const revisions = new Map<string, ContentFile>();
    for (const collection of ['blog', 'projects'] as const) {
      let entries: GitHubFile[];
      try {
        entries = await this.request<GitHubFile[]>(this.contentsEndpoint(`src/content/${collection}`));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) continue;
        throw error;
      }
      for (const entry of entries) {
        if (entry.type !== 'file' || markdownPath.exec(entry.path)?.[0] !== entry.path) continue;
        const file = await this.readFile(entry.path);
        revisions.set(file.path, file);
        snapshot[collection].push(file);
      }
    }
    revisions.set(sitePath, siteFile);
    this.revisions = revisions;
    return snapshot;
  }

  acceptRevision(path: string, latest: ContentFile | null): void {
    if (latest) this.revisions.set(path, latest);
    else this.revisions.delete(path);
  }

  async save(path: string, content: string): Promise<string | undefined> {
    return this.mutate(path, content);
  }

  async remove(path: string): Promise<string | undefined> {
    return this.mutate(path);
  }

  private async mutate(path: string, content?: string): Promise<string | undefined> {
    const deleting = content === undefined;
    if (markdownPath.exec(path)?.[0] !== path && (deleting || path !== sitePath)) {
      throw new Error('只能编辑站点配置、博客和作品 Markdown 文件。');
    }
    const method = deleting ? 'DELETE' : 'PUT';
    if (!this.github) {
      await this.request('/__local-admin/file', method, { path, content });
      return;
    }
    const previous = this.revisions.get(path);
    try {
      const result = await this.request<CommitResult>(this.contentsEndpoint(path, false), method, {
        message: `${deleting ? 'Delete' : 'Update'} ${path} via admin`,
        branch: this.github.branch,
        sha: previous?.sha,
        ...(deleting ? {} : { content: encodeContent(content) }),
      });
      if (deleting) this.revisions.delete(path);
      else this.revisions.set(path, {
        path,
        slug: path.split('/').pop()!.replace(/\.md$/, ''),
        content,
        sha: result.content!.sha,
      });
      return `${this.repoUrl}/commit/${encodeURIComponent(result.commit.sha)}`;
    } catch (error) {
      if (!(error instanceof ApiError) || ![404, 409, 422].includes(error.status)) throw error;
      let latest: ContentFile | null;
      try {
        latest = await this.readFile(path);
      } catch (readError) {
        if (!(readError instanceof ApiError) || readError.status !== 404) throw readError;
        latest = null;
      }
      if (latest?.sha !== previous?.sha) throw new ContentConflict(latest);
      throw error;
    }
  }
}

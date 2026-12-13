import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

const markdownPath = /^src\/content\/(blog|projects)\/[a-z0-9][a-z0-9-]*\.md$/;
const sitePath = 'src/content/site.json';

class AdminError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function isLoopback(address: string | undefined) {
  const normalized = address?.replace(/^::ffff:/, '');
  return normalized === '::1'
    || (normalized !== undefined && isIP(normalized) === 4 && normalized.startsWith('127.'));
}

function hasStringFields(value: unknown, fields: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && fields.every((field) => typeof (value as Record<string, unknown>)[field] === 'string');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseSite(content: string) {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new AdminError(400, '站点配置必须是合法 JSON。');
  }

  const valid = hasStringFields(value, ['name', 'subtitle', 'description', 'author', 'email', 'github', 'x'])
    && hasStringFields(value.knowledgeBase, ['label', 'title', 'href', 'description'])
    && hasStringFields(value.intro, ['title'])
    && isStringArray(value.intro.paragraphs)
    && hasStringFields(value.about, ['heading', 'short'])
    && typeof value.about.isSample === 'boolean'
    && isStringArray(value.about.paragraphs)
    && Array.isArray(value.about.interests)
    && value.about.interests.every((item) => hasStringFields(item, ['title', 'description']))
    && Array.isArray(value.about.timeline)
    && value.about.timeline.every((item) => hasStringFields(item, ['year', 'title', 'description']))
    && Array.isArray(value.about.tools)
    && value.about.tools.every((item) => hasStringFields(item, ['category']) && isStringArray(item.items));

  if (!valid) {
    throw new AdminError(400, '站点配置字段缺失或类型错误，请保留现有配置结构。');
  }
  return value;
}

export default function localAdminPlugin(): Plugin {
  return {
    name: 'local-admin',
    async configureServer(server) {
      const root = await realpath(server.config.root);

      function checkInsideRoot(path: string) {
        if (path !== root && !path.startsWith(`${root}${sep}`)) {
          throw new AdminError(403, '不允许通过符号链接访问仓库外的文件。');
        }
      }

      async function resolveFile(path: string, allowNew = false) {
        const requested = resolve(root, path);
        let parent: string;
        try {
          parent = await realpath(dirname(requested));
        } catch (error) {
          if (!allowNew || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          const contentRoot = await realpath(resolve(root, 'src/content'));
          checkInsideRoot(contentRoot);
          try {
            await mkdir(join(contentRoot, basename(dirname(requested))));
          } catch (mkdirError) {
            if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
          }
          parent = await realpath(dirname(requested));
        }
        checkInsideRoot(parent);
        const target = join(parent, basename(requested));
        let exists = true;
        try {
          await lstat(target);
        } catch (error) {
          if (!allowNew || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          exists = false;
        }
        if (exists) checkInsideRoot(await realpath(target));
        return target;
      }

      async function readCollection(collection: 'blog' | 'projects') {
        let directory: string;
        try {
          directory = await realpath(resolve(root, 'src/content', collection));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw error;
        }
        checkInsideRoot(directory);
        const files = (await readdir(directory)).sort();
        const entries = [];
        for (const filename of files) {
          const path = `src/content/${collection}/${filename}`;
          if (markdownPath.exec(path)?.[0] !== path) continue;
          const content = await readFile(await resolveFile(path), 'utf8');
          entries.push({ slug: filename.slice(0, -3), path, content });
        }
        return entries;
      }

      server.middlewares.use('/__local-admin', async (request, response) => {
        try {
          const host = request.headers.host ?? '';
          const hostMatch = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/i.exec(host);
          const hostname = hostMatch?.[1].toLowerCase();
          if (!hostMatch || hostMatch[0] !== host || !isLoopback(request.socket.remoteAddress)
            || (hostname !== 'localhost' && !isLoopback(hostname?.replace(/^\[|\]$/g, '')))) {
            throw new AdminError(403, '本地管理接口只允许本机回环地址访问。');
          }

          const protocol = server.config.server.https ? 'https' : 'http';
          let origin: string;
          try {
            origin = new URL(`${protocol}://${host}`).origin;
          } catch {
            throw new AdminError(403, '请求 Host 无效。');
          }
          if (request.headers.origin !== undefined && request.headers.origin !== origin) {
            throw new AdminError(403, '不允许跨源访问本地管理接口。');
          }

          const route = request.url?.split('?')[0];
          if (route !== '/status' && route !== '/content' && route !== '/file') {
            throw new AdminError(404, '本地管理接口不存在。');
          }
          const allowedMethods = route === '/file' ? ['PUT', 'DELETE'] : ['GET'];
          if (!allowedMethods.includes(request.method ?? '')) {
            response.setHeader('Allow', allowedMethods.join(', '));
            throw new AdminError(405, '该接口不支持此请求方法。');
          }
          if (route === '/status') {
            sendJson(response, 200, { ok: true, mode: 'local' });
            return;
          }
          if (route === '/content') {
            const blog = await readCollection('blog');
            const projects = await readCollection('projects');
            const site = parseSite(await readFile(await resolveFile(sitePath), 'utf8'));
            sendJson(response, 200, { blog, projects, site });
            return;
          }

          const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
          if (contentType !== 'application/json') {
            throw new AdminError(415, '写入和删除请求必须使用 application/json。');
          }
          request.setEncoding('utf8');
          let body = '';
          for await (const chunk of request) body += chunk;
          let input: unknown;
          try {
            input = JSON.parse(body);
          } catch {
            throw new AdminError(400, '请求体必须是合法 JSON。');
          }
          if (!hasStringFields(input, ['path'])) {
            throw new AdminError(400, '请求体必须包含字符串 path。');
          }
          const path = input.path as string;
          const isMarkdown = markdownPath.exec(path)?.[0] === path;
          if (!isMarkdown && (request.method === 'DELETE' || path !== sitePath)) {
            throw new AdminError(400, '路径不允许：仅可编辑指定的 Markdown 或站点配置，删除仅限 Markdown。');
          }
          if (request.method === 'PUT' && typeof input.content !== 'string') {
            throw new AdminError(400, '写入请求必须包含字符串 content。');
          }
          if (request.method === 'PUT' && path === sitePath) parseSite(input.content as string);

          const target = await resolveFile(path, request.method === 'PUT');
          if (request.method === 'DELETE') {
            await unlink(target);
          } else {
            const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
            try {
              await writeFile(temporary, input.content as string, { encoding: 'utf8', flag: 'wx' });
              await rename(temporary, target);
            } finally {
              await rm(temporary, { force: true });
            }
          }
          sendJson(response, 200, { ok: true });
        } catch (error) {
          if (error instanceof AdminError) {
            sendJson(response, error.status, { error: error.message });
          } else if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            sendJson(response, 404, { error: '目标文件或目录不存在。' });
          } else {
            server.config.logger.error(String(error));
            sendJson(response, 500, { error: '本地文件读写失败，请查看开发服务器日志。' });
          }
        }
      });
    },
  };
}

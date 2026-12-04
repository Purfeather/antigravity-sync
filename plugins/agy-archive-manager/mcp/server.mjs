import { createInterface } from 'node:readline';
import { ArchiveManagerCore } from '../sidecars/archive_manager/core.mjs';
import { buildSharedHtml } from '../sidecars/archive_manager/ui_shared.mjs';

const core = new ArchiveManagerCore();
const UI_RESOURCE_URI = 'ui://archive-manager/app.html';
const APP_HTML = buildSharedHtml({ isMcp: true });

export const TOOLS = [
  {
    name: 'open_archive_manager',
    description: '在对话内打开归档对话管理交互式控制面板。',
    inputSchema: { type: 'object', properties: {} },
    _meta: {
      ui: { resourceUri: UI_RESOURCE_URI },
    },
  },
  {
    name: 'list_archived_conversations',
    description: '列出所有已归档的对话列表，包含已归档天数、磁盘占用字节数和摘要。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'unarchive_conversations',
    description: '批量取消归档对话（回档），使其重新回到活跃对话列表中。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要回档的对话 ID 列表',
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'delete_archived_conversations',
    description: '批量彻底删除已归档对话，永久物理清除本地 brain 目录、日志和元数据。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要删除的对话 ID 列表',
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'get_auto_cleanup_settings',
    description: '获取过期归档对话定期自动清理的配置规则与上次执行时间。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'update_auto_cleanup_settings',
    description: '更新过期归档定期自动清理的配置（保留天数、检查周期、星标/置顶保护等）。',
    inputSchema: {
      type: 'object',
      properties: {
        autoCleanupEnabled: { type: 'boolean', description: '是否启用自动清理' },
        retentionDays: { type: 'number', description: '保留天数（默认30天）' },
        checkIntervalHours: { type: 'number', description: '检查间隔小时（默认24小时）' },
        skipStarred: { type: 'boolean', description: '是否跳过已星标对话' },
        skipPinned: { type: 'boolean', description: '是否跳过已置顶对话' },
      },
    },
  },
  {
    name: 'preview_auto_cleanup',
    description: '预览当前自动清理规则下将会被清理的过期归档对话列表与预计释放空间。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'run_auto_cleanup',
    description: '手动立即触发一次过期归档对话自动清理。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_cleanup_logs',
    description: '查看最近的手动与定期归档清理历史记录。',
    inputSchema: { type: 'object', properties: {} },
  },
];

function sendJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const rl = createInterface({
  input: process.stdin,
  terminal: false,
});

rl.on('line', async (line) => {
  if (!line || !line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params } = msg;

  if (method === 'initialize') {
    return sendJson({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'agy-archive-manager', version: '1.0.1' },
      },
    });
  }

  if (method === 'notifications/initialized') return;

  if (method === 'tools/list') {
    return sendJson({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }

  if (method === 'resources/list') {
    return sendJson({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: UI_RESOURCE_URI,
            name: '归档对话管理面板',
            mimeType: 'text/html;profile=mcp-app',
            description: '归档对话管理图形界面',
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    });
  }

  if (method === 'resources/read') {
    const uri = params?.uri;
    if (uri === UI_RESOURCE_URI) {
      return sendJson({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: UI_RESOURCE_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: APP_HTML,
            },
          ],
        },
      });
    }
    return sendJson({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Resource not found: ' + uri } });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};

    try {
      if (toolName === 'open_archive_manager') {
        const list = await core.listArchivedConversations();
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `已打开归档对话管理面板。当前已归档会话数量：${list.length} 个。` }],
            structuredContent: { conversations: list, settings: core.getSettings() },
          },
        });
      }

      if (toolName === 'list_archived_conversations') {
        const list = await core.listArchivedConversations();
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(list, null, 2) }],
            structuredContent: list,
          },
        });
      }

      if (toolName === 'unarchive_conversations') {
        const res = await core.unarchiveConversations(args.ids || []);
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `已成功回档 ${res.unarchivedCount} 个对话。` }],
            structuredContent: res,
          },
        });
      }

      if (toolName === 'delete_archived_conversations') {
        const res = await core.deleteConversations(args.ids || []);
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `已成功删除 ${res.deletedCount} 个对话，释放空间 ${res.freedBytes} 字节。` }],
            structuredContent: res,
          },
        });
      }

      if (toolName === 'get_auto_cleanup_settings') {
        const settings = core.getSettings();
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(settings, null, 2) }],
            structuredContent: settings,
          },
        });
      }

      if (toolName === 'update_auto_cleanup_settings') {
        const updated = core.updateSettings(args);
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }],
            structuredContent: updated,
          },
        });
      }

      if (toolName === 'preview_auto_cleanup') {
        const preview = await core.getAutoCleanupPreview();
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(preview, null, 2) }],
            structuredContent: preview,
          },
        });
      }

      if (toolName === 'run_auto_cleanup') {
        const res = await core.runAutoCleanup(true);
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `自动清理完成：清理了 ${res.cleanedCount} 个对话，释放空间 ${res.freedBytes} 字节。` }],
            structuredContent: res,
          },
        });
      }

      if (toolName === 'get_cleanup_logs') {
        const logs = core.getCleanupLogs();
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(logs, null, 2) }],
            structuredContent: logs,
          },
        });
      }

      return sendJson({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Tool not found: ' + toolName } });
    } catch (err) {
      return sendJson({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
    }
  }

  if (id !== undefined) {
    return sendJson({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
  }
});

import { createInterface } from 'node:readline';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ArchiveManagerCore, PARENT_FILTERS } from '../sidecars/archive_manager/core.mjs';
import { buildSharedHtml } from '../sidecars/archive_manager/ui_shared.mjs';

const UI_RESOURCE_URI = 'ui://archive-manager/app.html';
const APP_HTML = buildSharedHtml({ isMcp: true });
const SUBAGENT_OPTIONS = {
  minAgeHours: { type: 'number', minimum: 0, default: 6, description: '保护最近有修改的小时数' },
  includeSdk: { type: 'boolean', default: true, description: '包含 SDK / Swarm 子代理' },
};
const SUBAGENT_FILTERS = {
  ...SUBAGENT_OPTIONS,
  parentStatus: { type: 'string', enum: PARENT_FILTERS, description: '主对话状态，priority 表示已归档或已删除' },
  skipActiveParents: { type: 'boolean', description: '跳过进行中主对话的子代理。列表默认展示全部，预览默认遵守定期清理设置。' },
};
const SUBAGENT_IDS = { type: 'array', items: { type: 'string' }, description: '已明确选择的完整 UUID 列表' };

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
    name: 'list_subagent_sessions',
    description: '列出普通子代理、SDK 子代理和孤儿目录，含根主会话 ID、标题与状态、直接上级 ID、嵌套层数、分类统计、占用、最后活跃时间及保护原因。',
    inputSchema: { type: 'object', properties: SUBAGENT_FILTERS },
  },
  {
    name: 'preview_subagent_cleanup',
    description: '只读预览将移入系统回收站的子代理及文件大小。孤儿目录仅在明确指定 ids 时参与预览。',
    inputSchema: { type: 'object', properties: { ...SUBAGENT_FILTERS, ids: SUBAGENT_IDS } },
  },
  {
    name: 'delete_subagent_sessions',
    description: '将指定子代理文件移入系统回收站，可从回收站还原。失败时不会改为永久删除。请先调用 preview_subagent_cleanup 核对清单并取得用户确认。孤儿目录仅限手动选择。',
    inputSchema: {
      type: 'object',
      properties: {
        ...SUBAGENT_OPTIONS,
        ids: SUBAGENT_IDS,
        expectedParentIds: {
          type: 'object', description: '按子代理 UUID 核对预览时的根主对话 ID，归属变化时拒绝移入回收站',
          additionalProperties: { type: 'string' },
        },
        expectedParentStatuses: {
          type: 'object', description: '按子代理 UUID 核对预览时的主对话状态，状态变化时拒绝移入回收站',
          additionalProperties: { type: 'string', enum: ['active', 'archived', 'missing', 'unknown'] },
        },
        expectedKinds: {
          type: 'object',
          description: '可选，按 UUID 核对预览时的分类，发生变化时拒绝移入回收站',
          additionalProperties: { type: 'string', enum: ['system', 'system_sdk', 'orphan_brain'] },
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'get_auto_cleanup_settings',
    description: '获取归档和子代理定期清理的配置规则与上次执行时间。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'update_auto_cleanup_settings',
    description: '更新归档和子代理定期清理的独立开关、保留时间及共用检查周期。',
    inputSchema: {
      type: 'object',
      properties: {
        autoCleanupEnabled: { type: 'boolean', description: '是否启用自动清理' },
        retentionDays: { type: 'number', description: '保留天数（默认30天）' },
        checkIntervalHours: { type: 'number', description: '检查间隔小时（默认24小时）' },
        skipStarred: { type: 'boolean', description: '是否跳过已星标对话' },
        skipPinned: { type: 'boolean', description: '是否跳过已置顶对话' },
        subagentAutoCleanupEnabled: { type: 'boolean', description: '是否定期将过期子代理移入系统回收站（默认关闭，可还原）' },
        subagentRetentionHours: { type: 'integer', minimum: 1, maximum: 8760, description: '子代理保留小时数（默认 24，至少保护 6 小时）' },
        subagentIncludeSdk: { type: 'boolean', description: '定期清理包含 SDK 子代理（默认开启）' },
        subagentSkipActiveParents: { type: 'boolean', description: '跳过进行中主对话的子代理（默认开启）' },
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
    description: '查看最近的手动和定期清理记录，含归档与子代理。',
    inputSchema: { type: 'object', properties: {} },
  },
];

function sendJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

export function startMcpServer(core = new ArchiveManagerCore()) {
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => handleLine(core, line));
}

async function handleLine(core, line) {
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
        serverInfo: { name: 'agy-archive-manager', version: '1.1.0' },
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

      if (['list_subagent_sessions', 'preview_subagent_cleanup', 'delete_subagent_sessions'].includes(toolName)) {
        const options = { minAgeHours: args.minAgeHours, includeSdk: args.includeSdk };
        const filters = { ...options, parentStatus: args.parentStatus, skipActiveParents: args.skipActiveParents };
        let res;
        if (toolName === 'list_subagent_sessions') {
          res = await core.listSubagentSessions(filters);
        } else if (toolName === 'preview_subagent_cleanup') {
          res = await core.previewSubagentCleanup({ ...filters, ids: args.ids });
        } else {
          if (!Array.isArray(args.ids)) throw new Error('Expected ids array');
          res = await core.deleteSubagentSessions(args.ids, {
            ...options, expectedKinds: args.expectedKinds, expectedParentStatuses: args.expectedParentStatuses,
            expectedParentIds: args.expectedParentIds,
          });
        }
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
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
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  startMcpServer();
}

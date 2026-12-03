# libtv CLI / MCP 对接细节

> 写入坐标整百、任一轴非零；当前任务有限回读，绑定必查、引用必查、不查顺序。整理可改名移动，内容参数边另须明确授权；已生成绝不删，覆盖只新建。

---

## 一、CLI 事实

### 1.1 命令形态

```bash
libtv node --x <X> --y <Y> create "<显示名>" -t <type> [选项]
```

- `--x/--y` 挂在**父级 `node`** 命令上，不在 `create` 子命令上。写到 `create` 上会重复声明，坐标落为 0。
- `--x/--y` **只对新建节点生效**。更新已有节点位置请走 REST `nodes/batch`（见 5.5「移动已有节点」），**不要删建重建**。
- `-t/--type` 必填：`text` / `image` / `video` / `audio` / `group` / `script` / `video-clip`。

### 1.2 参数写入位置

| 参数 | 写到哪 | 用途 |
|---|---|---|
| `--prompt <text>` | `data.params.prompt` | **提示词写进节点自身** |
| `-s key=value` | `data.params.*` | 生成器参数（`model` / `ratio` / `count` / `settings.*` / `modeType`） |
| `-u key=value` | `data` 顶层（不含 params） | 节点本体属性（文本 `content`、脚本 `rows`、`contentWidth`） |
| `--name <text>` | 展示名 | |
| `--left <名>` | 入边 | 上游节点 ID 或名称 |
| `--right <名>` | 出边 | 下游节点 ID 或名称 |

`--set` / `--update` 都只拆分**首个**等号；值支持 true/false/数字/JSON。

`--prompt` 与 `--set` 同用时，后写的覆盖同名键。

### 1.3 已知陷阱

| 陷阱 | 说明 |
|---|---|
| `libtv node list` 不返回坐标 | 只返回 `id` / `type` / `name` |
| `libtv node <名>` 不返回坐标 | 只返回 `nodeKey` / `data` / `nodeType` / `name` |
| `libtv group -p <uuid> create` 报错 | `too many arguments for '__groupDefault'` —— `-p` 不能放在 group 层 |
| `libtv node delete <group>` 不支持 | 报「不支持删除分组节点；请使用画布网页」 |
| 批量创建时 stdin 非 TTY | 按 NDJSON 解析管道输入 → **每条命令必须加 `</dev/null`** |
| `libtv group use` 已绑定时 | CLI 自动把绝对坐标换算为组内相对坐标（`实际 = 传入 - 组原点`），传入的仍是画布绝对坐标 |

---

## 二、平台硬约束（建边时校验）

这三条是**平台拒绝创建时的报错原文**，实测于真实项目重建过程：

### 2.1 modeType 必须匹配上游

```
校验失败:
  - 目标节点 <uuid> 入边组合校验失败：图片生成节点须为图生图模式
    （params.modeType=image2image）才允许图片参考入边；当前为 text2image
```

模式映射（实测项目二：image2image 38 / mixed2video 70 / text2audio 13）：

| 节点 | 无上游 | 有 image 上游 | 有 audio 上游 |
|---|---|---|---|
| image | `text2image` | `image2image` | `image2image` |
| video | `text2video` | `mixed2video` | `mixed2video` |
| audio | `text2audio` | — | `audio2audio` |

CLI 用 `-s modeType=<值>` 写入。引擎自动推断，见 `layout.py` 的 `infer_mode()`。

### 2.2 图片入边上限 9

```
校验失败:
  - 目标节点 <uuid> 入边组合校验失败：图片最多 9 个，当前 10 个
```

**只统计 image 类入边。** 项目二实测单个 video 最大入边 **13** 条（视频/音频入边不占图片配额）。

### 2.3 成片的连线策略

不要把一个镜头的所有分镜图连到每个成片——既触发上面的上限，也不符合真实工作流。默认每个成片只连自己序号对应的那张分镜图。

---

## 三、实测渲染尺寸

来自平台 API 的 `measured` 字段与 `data.contentWidth`：

| 类型 | 渲染宽 | 渲染高 | 备注 |
|---|---|---|---|
| image | **622** | 350 | 另有 350 / 467 / 525 / 627 等变体（不同生成设置） |
| video | **622** | 350 | 恒定 |
| audio | 320 | — | |
| text | 350 | 350 | |
| group | 按包围盒 | 按包围盒 | 脚手架，须排除在碰撞审计外 |

**`measured` 只对已被前端渲染过的节点存在。缺失 ≠ 350，而是尚未测量。**

> 622 这个值很关键：若链步长用 600，相邻 image 必然**重叠 22 px**，画布上表现为卡片黏成一片、边界消失。

---

## 四、坐标读取：唯一可编程的接口

`GET https://api.liblib.tv/api/canvas/project/detail?uuid=<画布UUID>`

必需请求头：

```
token: <credentials.json 的 usertoken>
webid: <credentials.json 的 webid>
x-language: zh
X-from-client: cli
```

响应要点：

- `data.nodeList[]` 是节点数组
- `data.nodeList[].position.positionX / positionY` 是**字符串**，需 `int(float(...))`
- `data.nodeList[].data` 可能是**JSON 字符串**（也可能是对象），需先判断再 `json.loads`
- `data.nodeList[].parentKey` 指向父分组
- `data.connectionList[]` 是连线数组（`source` / `target` / `connectionId`）
- `data.projectMeta.name` 是项目名

### 4.1 分组坐标语义

**组框存绝对坐标，子节点存相对坐标。** `绝对 = 相对 + 组框原点`（递归）。

```python
def absolute_origin(key, depth=0):
    node = by_key.get(key)
    if node is None or depth > 8:
        return 0, 0
    pos = node.get("position") or {}
    x = to_int(pos.get("positionX"))
    y = to_int(pos.get("positionY"))
    parent = node.get("parentKey") or ""
    if parent:
        px, py = absolute_origin(parent, depth + 1)
        x += px
        y += py
    return x, y
```

**注意**：查的是 key **自身**的父级。传入父节点 key 时会多跳一层，导致绝对坐标还原错误。

> 本技能的新模型**不建分组框**，但读别人的项目时仍需正确还原。

### 4.2 沙箱代理

WorkBuddy 沙箱会注入 `HTTP_PROXY` / `HTTPS_PROXY` 指向 `127.0.0.1:2473`，挡掉 api.liblib.tv。Python 调用前必须清空：

```python
for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
    os.environ.pop(key, None)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
```

Node 原生 `fetch` 不受影响。

---

## 五、批量创建与删除

### 5.1 批量创建

用生成的 shell 脚本逐条执行。**每条命令加 `</dev/null`**，否则 stdin 会被当作 NDJSON 管道解析：

```bash
libtv node --x 100 --y 100 create "示例段 · 镜头1 · 示例场景 · 分镜1" -t image \
  --prompt "..." -s modeType="image2image" --left "示例角色 · 形象 v1" \
  </dev/null
```

**上游必须先创建** —— `--left` 按显示名解析。

### 5.2 节点保护与组外壳解散

不提供“清空画布”常规流程。已生成媒体节点绝不删；未触发生成且无产物才适用空节点删除边界，运行中与失败/取消等已触发状态不能自行归为空。

指定组整理包含解组与移动，必须保留全部子节点。CLI不能删除组框时，底层batch只提交组外壳：

```json
{"projectUuid":"<画布UUID>","nodes":{"delete":[{"nodeKey":"<实际组ID>"}]}}
```

先保存并核对childNodeIds；解组后回读确认子节点全部存活且已脱离父组，再写全局坐标。不得把子媒体节点加入删除项；异常停下报告。

### 5.3 坐标归位

仅在整理授权内按5.5最小payload修改坐标。目标须整百且任一轴非零。组内为相对坐标，先解组、回读后再写全局目标，不能简单把相对坐标加组原点后仍写进组内。

fix_positions默认报告；--apply不等于自动获得授权。只对计划范围复核，不通过全量同步扩大任务。

### 5.5 移动已有节点（权威结论，勿再误判为"做不到"）

> **⚠️ 常见误判：不少 Agent 会报告"平台无法移动已存在的节点"。这个结论是错的。**
> 错因是只看了 MCP/CLI 工具层。**工具层确实不支持移动，但平台 API 支持。**
> 详见下方三层事实。

#### 三层事实

| 层 | 能否移动 | 说明 |
|---|---|---|
| MCP `mcp__libtv__update_node` | ❌ **不能** | schema 里**根本没有坐标参数**（只有 model/params/data/名称/边选择器） |
| MCP `mcp__libtv__create_node` | ⚠️ 仅新建 | 有 `x`/`y`，但只能用于创建 |
| CLI `libtv node --x/--y` | ⚠️ 仅新建 | help 明确写"与 `node create` 联用" |
| **REST `POST /api/canvas/nodes/batch`** | ✅ **能** | `nodes.update` 可写 `position` |

**所以：移动必须走 REST，不要用删建重建。** 删建会丢失节点内容、重新生成连线、
改变 `nodeKey`，代价远大于一次坐标写入。

#### 最小 payload（推荐）

**不需要**发完整节点对象。只发 `nodeKey` + `position` 即可，已实测 `code: 0`：

```json
{
  "projectUuid": "<画布UUID>",
  "nodes": {
    "update": [
      {
        "nodeKey": "928e6c2c-9585-4764-8721-99310985c3d7",
        "position": { "positionX": "-1700", "positionY": "100" }
      }
    ]
  }
}
```

发完整节点对象也能成功，但**风险更高**：会把服务端自有的字段一起回写，
陈旧副本可能覆盖并发编辑。**优先用最小 payload。**

#### 两个必踩的坑

1. `positionX` / `positionY` 必须是**字符串**。传数字直接失败：
   `Mismatch type string with value number "at index 305"`
   → 永远用 `str(int(x))`
2. 顶层必须有 `projectUuid`，否则报 `缺少必要参数 / ProjectUuid required`

#### 现成脚本

```bash
# 移动单个节点（写入 + 回读复验）
python scripts/move_node.py --uuid <画布UUID> --node "<精确显示名>" --x 1200 --y 5700

# 只看要写什么，不落盘
python scripts/move_node.py --uuid <画布UUID> --node "<精确显示名>" --x 1200 --y 5700 --dry-run
```

脚本会自动：定位节点（名称精确匹配，重名/近似名会报错并列出候选）→
用最小 payload 写入 → 重新 `GET project/detail` 复验坐标。

#### 实测结论（2026-11-01，某个生产画布；画布UUID不入本参考）

- **移动非零坐标有效**，浏览器硬刷新后节点精确落在写入位置。
- **单节点更新不会牵连其它节点**：对全部 65 个节点做写入前后全量 diff，
  只有目标节点坐标变化，其余 64 个字节级不变 → **服务端无级联效应**。
- 节点在分组内时position为相对坐标；历史测试时groups为0不代表当前也为0，执行前须局部核实。
- 坐标读回是十进制字符串，比较时用 `int(float(v))`（可能返回 `"0"` 或 `"0.0"`）。

### 5.4 写入溯源：`data._meta`

每个节点的 `data` 里带一个平台自带的溯源字段：

```json
"_meta": {
  "rev": 1793528379000,
  "schemaVersion": 1,
  "lastWriter": "893ab4517dbb4f678c76f78af425a2f3",
  "lastWriteTs": 1793533401559
}
```

| 字段 | 含义 |
|---|---|
| `lastWriter` | **UUID = web 端（浏览器）写的**；`-` = 只有 CLI/API 写过 |
| `lastWriteTs` | 最后一次写入时刻（毫秒时间戳） |
| `rev` | 节点数据版本号 |

**这是判断「谁动了这个节点」的第一手证据**，比 `createdAtMs`/`updatedAtMs` 更精确——
后者只能说明「变了」，`_meta` 能说明「谁变的、什么时候变的」。

**⚠ 重要：浏览器持有旧坐标时会覆盖你的修正。**

前端（React Flow）在内存里保留节点坐标。只要那个标签页还开着，任何写操作
（拖动、切换参数、甚至打开面板）都会把**内存里的旧坐标提交回去**，
覆盖你刚通过 API 写回的正确值。

所以坐标归位的正确顺序是：

1. 让用户**关闭**画布标签页（不是刷新，刷新后前端可能仍保留旧 state）
2. 执行 `fix_positions.py --apply`
3. 用户重新打开画布

`fix_positions.py` 会检查 `lastWriter`，有 web 端写入者时给出警告。

---

## 六、MCP 工具对照

| 工具 | 能力 | 不能做 |
|---|---|---|
| `mcp__libtv__create_node` | 新建节点，支持 `x` / `y` / `group` | 不能移动已有节点 |
| `mcp__libtv__update_node` | 改参数、内容、名称、连线 | **不支持改坐标**（schema 无坐标字段） |
| `mcp__libtv__manage_group` | 分组创建与绑定 | — |
| `mcp__libtv__get_project_snapshot` | 读画布现状 | — |
| `mcp__libtv__upload_media` / `apply_asset_to_canvas` | 素材上传与入画布 | — |

**移动已有节点位置**：用 `scripts/move_node.py`（REST `nodes.update` 最小 payload），
或 `scripts/fix_positions.py`（批量归位）。**不要删建**——删建会丢失节点内容、
重新生成连线，并改变 `nodeKey`。

> 记住这个分层：**MCP/CLI 不能移动 ≠ 平台不能移动。**
> 移动走 REST `POST /api/canvas/nodes/batch`。详见 5.5。

---

## 七、readback.py 工作流

```bash
python "$S/scripts/readback.py" --plan plan.json --out actual_list.json \
  --uuid <画布UUID>
```

流程：拉 `project/detail` → 还原分组绝对坐标 → 按 label→key 映射 → 逐节点偏差比对 → **按类型渲染宽度**的碰撞审计 → **提示词落地校验**。

退出码：

| 码 | 含义 |
|---|---|
| 0 | `deviating=0`、`render_collisions=0`、`prompt_missing=0` |
| 1 | 有偏差、缺失、多余节点、碰撞或提示词未落地 |
| 2 | 传输 / 凭证错误 |

`--detail <file>` 可以用已保存的 detail json 代替实时调用。

### 7.1 碰撞审计必须按类型宽度

用统一宽度 350 会把 image（622）和它的邻居误判为重叠。`readback.py` 用 `TYPE_WIDTH` 表按节点实际类型取宽度。

### 7.2 提示词落地校验

节点提示词与计划不符须报告，可能是创建漏写或浏览器覆盖，不只凭空值断言原因。核验限任务节点，异常有限只读复核；恢复只新建，不回灌旧节点。登记册可选，不每次必读、不自动全量sync。

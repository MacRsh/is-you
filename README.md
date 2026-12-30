# is-you

> 你说你是那个模型。来，随手写几个数。

**is-you** 是一个使用 [Dubias](https://github.com/Ikaleio/dubias) 的本地 stdio MCP 服务。让当前聊天模型直接回答三道数字题，在本机给出行为指纹最接近的候选。无需额外模型密钥。

**排名只在参考库内有效。** 未收录的模型也可能得到高分。系统提示、推理设置、会话历史和工具格式都会影响回答。MCP 看不到服务商内部路由，无法确认型号、偷换模型或能力降级。

## 安装

### Windows x64 免安装包

从 [GitHub Releases](https://github.com/MacRsh/is-you/releases/latest) 下载 `is-you-windows-x64.zip`，完整解压。内含 Node.js、编译好的程序和运行依赖。双击 `setup.cmd` 可预下载指纹库，并显示本机配置路径。首次获取指纹库需要联网。

例如解压到 `D:\Tools\is-you` 后，在 MCP 客户端选择 STDIO，命令填 `D:\Tools\is-you\node.exe`，参数填 `D:\Tools\is-you\dist\index.js`。路径按实际位置修改。无需安装 Node.js、编译或手动保持终端打开。

```json
{
  "mcpServers": {
    "is-you": {
      "command": "D:/Tools/is-you/node.exe",
      "args": ["D:/Tools/is-you/dist/index.js"]
    }
  }
}
```

### 从源码安装

使用 Node.js 22.15+（推荐 24 LTS）和 npm。

```sh
git clone https://github.com/MacRsh/is-you.git
cd is-you
npm ci --ignore-scripts
npm run build
node dist/index.js --update
```

最后一步预下载数据，可省略。MCP 客户端会自行启动服务，保留标准输出供协议使用。

### ChatGPT 桌面端（本地 Codex 环境）

若客户端提供 **Settings → MCP servers → Add server**，选择 **STDIO**，名称填 `is-you`，命令填 `node`，参数填构建后的 `dist/index.js` 绝对路径。也可以在 `~/.codex/config.toml` 添加以下配置，替换示例路径：

```toml
[mcp_servers.is-you]
command = "node"
args = ["D:/tools/is-you/dist/index.js"]
```

在支持本地工具的会话中输入 `/mcp` 查看连接，然后说「用 is-you 的 probe 出题，自己直接作答，再调用 analyze」。检测针对实际作答的会话。普通网页聊天和仅支持远程插件的客户端无法直接启动这个本地程序。本项目目前仅提供 stdio。

[OpenAI 桌面端 MCP 配置](https://developers.openai.com/codex/mcp) · [远程插件接入要求](https://help.openai.com/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)

### 其他本地 MCP 客户端

将下面的绝对路径改为本机路径。Windows 可写 `D:/tools/is-you/dist/index.js`。

```json
{
  "mcpServers": {
    "is-you": {
      "command": "node",
      "args": ["/absolute/path/is-you/dist/index.js"]
    }
  }
}
```

OpenCode V2 的 `opencode.json` 配置：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "is-you": {
        "type": "local",
        "command": ["node", "/absolute/path/is-you/dist/index.js"],
        "protocol": "legacy",
        "codemode": false
      }
    }
  }
}
```

## 使用

在 OpenCode 输入 `/is-you:check`，或在支持 MCP 工具的客户端说：

> 用 is-you 检测当前模型。调用 probe，自己直接答三题，不用代码或随机数工具。将原始回答一起交给 analyze，告诉我证据是否充分以及前三名。

OpenCode 用 `/服务名:提示词名` 展示用户命令，用 `服务名_工具名` 标记模型调用的工具。其他客户端的显示方式可能不同。

| 用户命令 | OpenCode 工具 | 用途 |
|---|---|---|
| `/is-you:check` | `is-you_probe` → `is-you_analyze` | 当前模型依次出题、作答、提交评分。 |
| `/is-you:probe` | `is-you_probe` | 只展示三道题，等待手动作答。 |
| `/is-you:analyze` | `is-you_analyze` | 分析本次对话中已提交的原始回答。 |
| `/is-you:status` | `is-you_status` | 查看库版本、检查时间和错误；工具传 `list_models: true` 可列出型号。 |
| `/is-you:update` | `is-you_update` | 立即检查上游，返回 `installed` 或 `unchanged`。 |

直接调用 `analyze` 时一次传入 `answers` 数组，每项是 `{ "expected_count": 300, "text": "原始回答" }`。`top` 默认 5。

手动复测：请客户端只展示 `probe` 的题目，用同一型号和设置分别开三个新对话。按原顺序提交回答，保留题目指定的数量，无需补数。`analyze` 不跨调用累计回答。`partial` 仅有部分有效样本，`unscorable` 有效数字不足，`not_model` 表示序列形态异常。`scored` 提供完整排名，概率是库内相对值。

## 数据与隐私

- 默认保存到 `~/.is-you`，可用 `IS_YOU_DATA_DIR` 指定独立目录。首次启动会从 `https://lm.ikale.io/data/` 下载参考库。之后启动或出题时检查上次成功时间，超过 24 小时再后台检查；常驻进程也每天检查一次。
- 先获取清单，版本不变时跳过分块下载。更新时验证解压数据的 SHA-256、SDK 兼容性与基本评分，全部成功后切换。保留上一个可用版本，启动时当前版本损坏会尝试恢复。哈希来自同一 HTTPS 上游，依赖对上游的信任。算法随代码和锁文件升级。
- 首次初始化后设置环境变量 `IS_YOU_OFFLINE=1` 可禁用所有更新。服务不存储答题历史，不向 Dubias 提交答案。客户端和模型提供商仍会看到对话，生成答案消耗模型额度。
- 数据和算法来源：[Dubias / lmfpd-sdk](https://lm.ikale.io/docs/en/sdk)，部分算法思路与参考数据来自 [ModelTrace](https://github.com/xqy2006/ModelTrace)。

## 验证

`npm test` 编译 TypeScript 并执行离线测试。设置环境变量 `IS_YOU_LIVE=1` 后执行同一命令，额外从上游下载参考库，在临时目录验证更新、失败恢复和离线评分。合成样本仅用于测试程序行为。

## 许可证

本仓库代码采用 [MIT](LICENSE) 许可证。第三方依赖和独立下载的指纹数据遵循各自的许可条款。

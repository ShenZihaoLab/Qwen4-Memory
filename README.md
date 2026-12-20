# Qwen4 Memory · 千问 4 本地长期记忆

Local long-term memory for Qwen4. Run a standalone chat against a loopback model server. No DSH installation or npm dependencies required.

在本机和千问 4 聊天，让它在下一次对话中找回你的偏好和项目约定。程序在回复后提取长期事实，按六类保存，下次聊天时用中英文关键词检索，向模型提供最多两条摘要。模型还可以调用保存、搜索、最近记录和删除工具。记忆保存在外部文件，模型权重不变。只有通过本程序或接入它的客户端聊天才会使用记忆。

## 选择一个下载包

| 下载 | 本地聊天 | 可选 DSH 接入 |
| --- | --- | --- |
| [01 基础版](https://github.com/1423141313-netizen/Qwen4-Memory/raw/refs/heads/main/downloads/Qwen4-Basic.zip) | 明文 JSONL | 无密码，不限制切换 |
| [02 密码版](https://github.com/1423141313-netizen/Qwen4-Memory/raw/refs/heads/main/downloads/Qwen4-Password.zip) | 加密存储，启动时解锁 | 每个本地会话单独解锁，允许切换 |
| [03 密码与会话锁版](https://github.com/1423141313-netizen/Qwen4-Memory/raw/refs/heads/main/downloads/Qwen4-Locked.zip) | 与 02 相同 | 增加 DSH 会话模型锁 |

仓库根目录默认为 01。各包的 edition.js 指定版本。下载校验值见 [SHA256SUMS](https://github.com/1423141313-netizen/Qwen4-Memory/blob/main/downloads/SHA256SUMS.txt)。三个版本分别使用用户主目录下的 `.qwen4-memory-kit/edition-1`、`edition-2`、`edition-3`。同一版本的终端和 DSH 共用一个库。程序不会扫描或导入旧库。

## 快速开始

1. 准备 Node.js 22 或更新版本，以及已经加载 Qwen4 的本地 OpenAI 兼容服务。服务需要支持工具调用，响应中的 model 须和请求一致。下载包不含模型和推理服务。
2. 解压一个版本，在 package.json 所在目录打开终端。运行 `node --test test.js` 可以先做离线自检。
3. 默认请求 `http://127.0.0.1:8080/v1/chat/completions`，默认模型 ID 为 `qwen4-35b-a3b-ud-q4_k_xl`。如需调整，在当前 PowerShell 窗口设置 `$env:Q4_MODEL = '服务实际返回的模型ID'` 和 `$env:Q4_PORT = '8080'`。
4. 运行 `node local-chat.js`。02 和 03 初次使用时设置并确认至少 12 个字符的密码。输入时不回显。以后每次启动需要解锁。只想查看记忆可以运行 `node local-chat.js --list`。

试一试，在聊天中依次输入以下内容。用 /memory 检查实际保存结果。

```text
请记住，我的测试飞船代号是蓝松鼠。
/memory
/new
我的测试飞船代号是什么？
请忘掉测试飞船代号。
/memory
/exit
```

/new 清空本轮历史，保留解锁状态。/exit 结束进程。可用 /memory 偏好与习惯 按分类查看。每个库最多 2000 条，模型提取可能遗漏或误记。密码版使用 scrypt 派生密钥和 AES-256-GCM 加密整个文件。请离线备份 .q4m 文件并单独保管密码，遗忘密码无法恢复。

## 可选接入 DSH

先在独立终端初始化所选版本。使用单独的 DSH 测试 Profile，避免同时加载其他记忆插件。通过宿主的本地 bundle 安装功能（install_bundle）选择解压目录，入口为 dsh.js，注册文件为 cordis.patch.yml。确保宿主使用相同的 Q4_MODEL、Q4_PORT 和本机回环地址，提供商 ID 默认 local-qwen4，可用 Q4_PROVIDER 调整。选择本地模型并新建根会话。设置 bundle 配置 autoRetain 为 false 可关闭 DSH 自动整理。

02 和 03 的桌面解锁依赖 Windows PowerShell 和 WPF。仅在独立密码框输入密码，取消或超时将中断访问。解锁按宿主会话对象缓存，退出宿主后重新验证。03 在本地模型进入执行步骤时锁定会话，拦截 model.select，并在 pre-step 和提示词阶段再次检查。重开会话时根据保留的本地请求头或记忆标记恢复锁定。要用其他模型请新建会话。

**隐私边界**　01 和 02 切换到在线模型时，宿主可能重放之前的聊天内容。03 依赖宿主事件和已保留的会话历史，不能保护手动复制、导出、宿主日志、其他联网工具或绕过适配器的调用。加密仅覆盖记忆文件。请使用可信的本机服务，避免输入凭据。需要减少宿主暴露面时使用独立终端。

## 开发与验证

- memory.js 提供存储、检索和工具，local-chat.js 提供 localTurn 和 retainTurn，vault.js 提供密码解锁。其他本地客户端可自行在可信界面收集密码，调用 unlock(storeFile(), password) 后将返回值以 { config: { codec } } 传给两个聊天函数。首次创建时给 unlock 传第三个参数 true。
- test.js 使用临时目录、合成事实、本机模拟 HTTP 服务和模拟 DSH 事件。测试不需要模型权重。真实模型的召回质量和具体 DSH 桌面版本的兼容性需在目标环境验证。
- 项目独立开发，与模型厂商无隶属关系。

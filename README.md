# Qwen4-35B-A3B Memory · 本地长期记忆

![Qwen4-Memory 概览：给本地 Qwen4-35B-A3B 的长期记忆](assets/screenshots/01-overview.png)

[简体中文](#zh) · [English](#en) · [日本語](#ja) · [Español](#es) · [Русский](#ru)

<a id="zh"></a>

## 简体中文

**通用版 1.3.1 · 仅面向 Qwen4-35B-A3B**　三个版本均按本地服务提供的模型 ID 连接，不限定量化后缀。量化文件由推理服务加载。[量化与自定义名称](#quant) · [实测数据](#实测数据)

Qwen4 Memory 在本机保存偏好和项目约定，供 Qwen4-35B-A3B 跨会话检索。三个版本均支持自动提取、分类、检索和删除，可独立运行，也可接入 DeepSeek Harness。

### 一眼看懂

| 你可能关心的问题 | 结果 |
| --- | --- |
| 跨会话记得住吗？ | 基础版保存 **12/12** 条合成事实；每题新开会话仍可找回目标记忆，首条命中 **10/10**，同步截图见下方[实测数据](#实测数据)。 |
| 会不会更费上下文？ | 同一问题的输入从 12 轮历史 **1823** Token 降到两条摘要 **1163** Token，减少 **36.2%**（KV 缓存节省仅按 Token 比例估算）。 |
| 会乱注入无关记忆吗？ | 离线重放 20 个问题，v1.2 无关问题误注入 **0/10**（v1.1 曾为 10/10）。 |
| 记忆存在哪里？ | 只存本机 `~/.qwen4-memory-kit`；中文或英文关键词检索，最多向模型注入两条摘要。 |
| 会和别的记忆插件冲突吗？ | 存储独立，可与 `dsh-mnemon` 等记忆插件同时安装，不共用也不互相覆盖记忆。 |
| 要额外服务吗？ | Node.js 22+，零运行时依赖；不需要向量数据库或云端 API，模型权重不变。 |

数据来自单机单次 Q4 实测，完整条件、失败记录与复现脚本见[实测数据](#实测数据)。

| 版本与下载 | 存储与访问控制 |
| --- | --- |
| [01 基础版][basic] | 以明文 JSONL 存储，支持直接查看，无需密码。 |
| [02 密码版][password] | 加密存储，启动时输入密码解锁。DeepSeek Harness 中每个会话单独解锁，仍可切换模型。 |
| [03 密码与会话锁版][locked] | 加密存储。在 DeepSeek Harness 中使用本地模型后锁定当前会话，切换模型需新建会话。 |

独立聊天模式下，02 与 03 的加密保护相同。密码仅保护记忆文件，不覆盖聊天日志。

[快速开始 ↓](#start) · Node.js 22+ · `node start.js`

<a id="en"></a>

## English

**1.3.1 · Qwen4-35B-A3B only**. All three editions use the local server’s model ID. Quantization suffixes are unrestricted. The server must load the weights and support tool calling. [Model IDs and aliases](#model-ids) · [Benchmarks](#benchmarks--original-q4-run)

Qwen4-35B-A3B Memory helps your local Qwen4-35B-A3B remember preferences and project decisions across chats. All three editions extract, organize, retrieve and delete memories on your computer. They run without DeepSeek Harness and leave model weights unchanged.

| Edition & download | When to choose it |
| --- | --- |
| [01 Basic][basic] | Stores records in a human-readable JSONL file without a password. |
| [02 Password][password] | Encrypt the memory file on disk. Unlock it at startup and separately for each DeepSeek Harness session. You can still switch models. |
| [03 Password + Session Lock][locked] | Get the same encryption and prevent model changes in a DeepSeek Harness conversation once you use local Qwen4-35B-A3B. Start a new conversation to change models. |

For standalone chat, 02 and 03 offer the same protection. Encryption covers the memory file only. Chat logs may still contain sensitive information.

[Quick start ↓](#start) · Node.js 22+ · `node start.js`

<a id="model-ids"></a>

### Quantization and model IDs

Q2–Q8 are broad labels. For example, `UD-Q4_K_XL` and `UD-IQ4_XS` are distinct names. Presets such as Compact, Balanced and Ultra do not identify exact weights. Check the inference server’s model details.

1. Load a Qwen4-35B-A3B chat model locally. Run `node start.js --models` to list service IDs without opening the memory store. The list may include other models.
2. Use `node start.js --check` to show the selected ID. Automatic selection requires an unambiguous Qwen4-35B-A3B candidate. For custom aliases, verify the underlying model and set `Q4_MODEL` to the exact server ID. DeepSeek Harness requires the same explicit configuration.
3. Run `node start.js`. The server must support OpenAI-compatible chat completions, tool calling and the same response model ID. New suffixes need no code changes. Mock ID tests do not validate weights. The only real run used `qwen4-35b-a3b-custom-modelscope-q4-xl-t2`.

### DeepSeek Harness integration · 1.2.1

Memory summaries are attached only to the current outbound request after input admission. They are excluded from persistent prompt sections. Earlier chat history remains unchanged. Each edition was tested with 28 requests in the desktop host using a synthetic response service. Password tests used a temporary credential instead of the graphical dialog. Real model answer quality and complex multi-step tool use remain untested in this integration.

### Retrieval check · 1.2

Search and prompt summaries now use the same ranked matches. Empty queries and misses inject no records. A single hit adds one note. A lone two-character overlap in a long Chinese question generally no longer qualifies. Short topic lookups still work.

Offline replay of the 12 synthetic records from the earlier Q4 run, with 10 related and 10 unrelated questions. The fixture retains text and categories only. Each of the three editions passed the same replay.

| Metric | 1.1 | 1.2 |
| --- | --- | --- |
| Correct top result / target in summary | 10/10 · 10/10 | 10/10 · 10/10 |
| Unrelated questions with search hits | 1/10 | 0/10 |
| Unrelated questions with injected records | 10/10 | 0/10 |

Run `node --test retrieval.test.js`. These are retrieval checks on a small known set. New paraphrases can still miss. No new model inference was measured.

### Benchmarks · original Q4 run

One completed Q4 run on one machine. Results vary by hardware and quantization. Each edition received 12 synthetic facts across six categories. Later interrupted trials are excluded.

Windows 11 Pro · Ryzen 9 5900HX · 31.86 GiB RAM · RTX 3080 Laptop 16 GiB · Node.js 24.22.3 · `127.0.0.1:8080` · `qwen4-35b-a3b-custom-modelscope-q4-xl-t2`

![Qwen4-Memory 单机 Q4 实测数据：事实保存、检索命中、Token 节省与延迟](assets/screenshots/03-benchmarks.png)

```mermaid
flowchart LR
  A[User input] --> B[Keyword lookup and up to two notes] --> C[Local Qwen4]
  C --> D[Reply] --> E[Extract and classify if no inline change] --> F[Local file]
  F --> B
```

| Measurement | Result |
| --- | --- |
| Facts saved, Basic / Password | 12/12 · 11/12 |
| Successful post-reply extraction + write, mean / max | Basic 5757.346 / 5887.314 ms · Password 4784.793 / 5077.876 ms |
| Basic, fresh chats | Top-1 retrieval 10/10 · answer keyword 10/10 |
| Basic, unrelated questions | 1/10 false search hits · 9/10 received notes despite no hit · 0/10 replies mentioned synthetic facts |
| Same query, 12 prior exchanges vs 2 notes | 1823 → 1163 prompt tokens (−36.2%). KV savings estimated by token ratio only. Actual bytes unmeasured. |
| Mean local I/O, Basic / Password | Write 5.982 / 6.003 ms (30 each) · read 0.250 / 0.304 ms (100 each) |
| Password unlock | 122.540 ms mean (12 trials) |

Basic saved 9 facts inline and Password saved 8. Each had only 3 successful post-reply writes. Timing excludes reply generation and one Password attempt without a write. Different inputs prevent attributing extraction speed to encryption.

Reproduce from the full repository with the model loaded. Substitute the exact served ID. [Measured summary](https://github.com/ShenZihaoLab/Qwen4-Memory/blob/main/benchmarks/summary.json)

```sh
node benchmarks/run-benchmark.mjs --port 8080 --model qwen4-35b-a3b-custom-modelscope-q4-xl-t2 --output benchmarks/results/run.json
node benchmarks/summarize.mjs benchmarks/results/run.json
```

<a id="ja"></a>

## 日本語

**1.3.1 · Qwen4-35B-A3B 専用**　量子化名の制限はありません。ツール呼び出し対応のローカルサービスでモデルを読み込み、`node start.js --models` で ID を確認してください。別名や DeepSeek Harness では `Q4_MODEL` に正確な ID を設定します。実測は Q4 の一構成のみです。

ローカルの Qwen4-35B-A3B が、別の会話でも好みやプロジェクトの決定事項を思い出せるようにします。全版で記憶の自動抽出、分類、検索、削除が可能です。記憶は端末内に保存され、モデルの重みは変わりません。DeepSeek Harness なしでも使えます。

| ダウンロード | 選び方 |
| --- | --- |
| [01 基本版][basic] | まず試したい方に。パスワードは不要で、記憶を平文の JSONL ファイルで確認できます。 |
| [02 パスワード版][password] | 記憶ファイルを暗号化したい方に。起動時と DeepSeek Harness の各セッションでパスワードを入力します。モデルの切り替えは可能です。 |
| [03 パスワード＋セッションロック版][locked] | 暗号化に加え、DeepSeek Harness でローカルの Qwen4-35B-A3B を使った後は、その会話内でモデルの切り替えを禁止します。別のモデルを使うには新しい会話を始めてください。 |

単独で使う場合、02 と 03 の保護機能は同じです。暗号化の対象は記憶ファイルのみで、会話ログは対象外です。

[使い始める ↓](#start) · Node.js 22+ · `node start.js`

<a id="es"></a>

## Español

**1.3.1 · Solo Qwen4-35B-A3B**. Las tres ediciones admiten sufijos de cuantización nuevos si el servidor local carga el modelo y permite llamadas a herramientas. Usa `node start.js --models` para ver los IDs. Para alias o DeepSeek Harness, configura `Q4_MODEL` con el ID exacto. Solo se midió una variante Q4 con pesos reales.

Qwen4-35B-A3B Memory puede recordar tus preferencias y las decisiones de tus proyectos entre conversaciones. Las tres ediciones extraen, clasifican, recuperan y eliminan recuerdos en tu equipo. Funcionan sin DeepSeek Harness y mantienen intactos los pesos del modelo.

| Edición y descarga | Cuándo elegirla |
| --- | --- |
| [01 Básica][basic] | Para probar la memoria entre conversaciones. Guarda los datos en un archivo JSONL de texto plano sin contraseña. |
| [02 Con contraseña][password] | Para cifrar el archivo de memoria. Introduce la contraseña al iniciar el programa y en cada sesión de DeepSeek Harness. Puedes cambiar de modelo. |
| [03 Contraseña y bloqueo de sesión][locked] | Añade al cifrado un bloqueo en DeepSeek Harness. Tras usar Qwen4-35B-A3B local, tendrás que abrir otra conversación para cambiar de modelo. |

En el chat independiente, 02 y 03 ofrecen la misma protección. El cifrado solo cubre el archivo de memoria y deja fuera los registros del chat.

[Inicio rápido ↓](#start) · Node.js 22+ · `node start.js`

<a id="ru"></a>

## Русский

**1.3.1 · Только Qwen4-35B-A3B**. Суффикс квантования не ограничен. Локальный сервер должен загрузить модель и поддерживать вызовы инструментов. Команда `node start.js --models` выводит ID. Для псевдонима или DeepSeek Harness укажите точный ID в `Q4_MODEL`. С реальными весами проверена одна сборка Q4.

Локальная модель Qwen4-35B-A3B может использовать ваши предпочтения и решения по проектам в новых диалогах. Все три версии извлекают сведения из беседы, распределяют их по категориям и позволяют искать и удалять записи. Данные хранятся на компьютере. Веса модели не меняются. DeepSeek Harness не требуется.

| Версия и загрузка | Как выбрать |
| --- | --- |
| [01 Базовая][basic] | Чтобы попробовать память между диалогами. Записи хранятся в открытом виде в файле JSONL. Пароль не нужен. |
| [02 С паролем][password] | Чтобы зашифровать файл памяти. Введите пароль при запуске и отдельно в каждом сеансе DeepSeek Harness. Модель можно менять. |
| [03 С паролем и блокировкой модели][locked] | Помимо шифрования, в DeepSeek Harness действует блокировка. После использования локальной Qwen4-35B-A3B сменить модель можно только в новом диалоге. |

В отдельном чате версии 02 и 03 обеспечивают одинаковую защиту. Шифрование распространяется только на файл памяти. Журналы чата могут содержать личные данные.

[Быстрый старт ↓](#start) · Node.js 22+ · `node start.js`

[basic]: https://github.com/ShenZihaoLab/Qwen4-Memory/raw/refs/heads/main/downloads/universal/Qwen4-Basic.zip
[password]: https://github.com/ShenZihaoLab/Qwen4-Memory/raw/refs/heads/main/downloads/universal/Qwen4-Password.zip
[locked]: https://github.com/ShenZihaoLab/Qwen4-Memory/raw/refs/heads/main/downloads/universal/Qwen4-Locked.zip

<a id="start"></a>

## 快速开始 · Quick start

- **EN** Start an OpenAI-compatible local Qwen4-35B-A3B server with tool calling. Extract one ZIP and run `node start.js` in its folder.
- **JA** ツール呼び出しに対応した OpenAI 互換の Qwen4-35B-A3B サーバーをローカルで起動し、ZIP を展開したフォルダーで `node start.js` を実行します。
- **ES** Inicia un servidor local de Qwen4-35B-A3B compatible con la API de OpenAI y las llamadas a herramientas. Descomprime el ZIP y ejecuta `node start.js` en esa carpeta.
- **RU** Запустите локальный сервер Qwen4-35B-A3B с поддержкой API OpenAI и вызова инструментов. Распакуйте архив и выполните `node start.js` в папке с файлами.

`http://127.0.0.1:8080/v1` · `Q4_MODEL` · `Q4_PORT` · `/memory` · `/new` · `/exit`

### 中文使用指南


在本机和 Qwen4-35B-A3B 聊天，让它在下一次对话中找回你的偏好和项目约定。程序在回复后提取长期事实，按六类保存，下次聊天时用中英文关键词检索，向模型提供最多两条摘要。模型还可以调用保存、搜索、最近记录和删除工具。记忆保存在外部文件，模型权重不变。只有通过本程序或接入它的客户端聊天才会使用记忆。本项目为 Qwen4-35B-A3B 提供本地长期记忆；接入 DeepSeek Harness 时需使用相同的模型配置。

[旧版 1.0 与更新后的校验值](https://github.com/ShenZihaoLab/Qwen4-Memory/tree/main/downloads)保留用于复现实测。旧版仅更新包内说明链接，程序文件保持不变。旧版仅更新包内说明链接，程序文件保持不变。旧版仅更新包内说明链接，程序文件保持不变。通用版沿用同版次的存储目录，更换量化不会清空记忆。

仓库根目录默认为 01。各包的 edition.js 指定版本。下载校验值见 [SHA256SUMS](https://github.com/ShenZihaoLab/Qwen4-Memory/blob/main/downloads/universal/SHA256SUMS.txt)。三个版本分别使用用户主目录下的 `.qwen4-memory-kit/edition-1`、`edition-2`、`edition-3`。同一版本的终端和 DeepSeek Harness 共用一个库。程序不会扫描或导入旧库。

<a id="quant"></a>

### 量化版本与自定义名称

01 基础版、02 密码版、03 密码与会话锁版使用相同的模型选择逻辑。**自动发现只匹配 Qwen4-35B-A3B，不按量化后缀筛选。** 已有或未来的量化版本只要能由本地服务加载，并满足下方接口要求，就能沿用同一个记忆库客户端。更换量化不改变同一版次的记忆目录。

| 界面或文件中的名称示例 | 如何理解与接入 |
| --- | --- |
| Q2、Q3、Q4、Q5、Q6、Q8 | 量化档位的简写，不能唯一确定文件、算法或体积。例如 Q4 不能直接等同于 UD-Q4_K_XL。 |
| UD-Q4_K_XL、UD-IQ4_XS、UD-IQ3_XXS、UD-Q5_K_XL、UD-Q6_K_XL、UD-Q8_K_XL | 不同的量化名称。只要服务 ID 包含完整型号，启动器就按型号发现，无需登记每种后缀。 |
| GSQ-RCO-IQ2_S、GSQ-RCO-IQ3_XXS、GSQ-RCO-IQ3_S | 同样按完整型号识别。开发者可以使用不同前缀或后缀。 |
| Compact、Balanced、Ultra | 推理应用的预设名。请在模型详情中核对实际权重，不能仅凭名称或下载大小断定具体量化。 |
| ModelScope-Q4-XL-T1-test、ModelScope-Q4-XL-T2、UD-Q4_K_XL T1 / T2 | 可能是自定义显示名称。若服务 ID 也省略了完整型号，确认底层模型后手动指定 ID。 |
| 名称包含 projection 或 mmproj | 启动器不自动选取此类候选。请确认哪个 ID 提供完整对话服务，避免将单独的投影组件用作对话模型。 |

**查看实际 ID**　加载本地模型后，在解压目录运行以下命令。第一条仅查询本地 `/v1/models`，不读取记忆或发起推理。列表可能包含其他型号。

```powershell
node start.js --models
node start.js --check
```

启动器优先使用服务明确标记为已加载的唯一匹配项。未提供加载状态时，要求候选唯一。多个候选、显示别名或服务不提供模型列表时，可手动指定。以下示例仅适用于服务确实返回该 ID 的情况。

```powershell
$env:Q4_MODEL = 'qwen4-35b-a3b-custom-modelscope-q4-xl-t2'
node start.js
```

手动设置会跳过名称自动识别，使用前请核对底层型号。`--check` 只显示选择结果，无法鉴定权重。恢复自动选择可在当前 PowerShell 窗口运行 `Remove-Item Env:Q4_MODEL -ErrorAction SilentlyContinue`。DeepSeek Harness 需在宿主环境中显式配置相同的模型 ID 和端口。独立启动器不会修改宿主配置。

**兼容条件与实测范围**　本地服务须支持 OpenAI 兼容的聊天接口、工具调用，并在响应中返回与请求一致的模型 ID。自动整理依赖模型按要求返回 JSON。仅有一次完整真实权重基准，服务 ID 为 `qwen4-35b-a3b-custom-modelscope-q4-xl-t2`。其他名称用于说明和模拟接口测试，不能据此认定每个权重文件均已实测。

### DeepSeek Harness 宿主验证 · 1.2.1

宿主先组装系统提示词，再进入本轮输入的执行前检查。新版在输入获准后检索记忆，仅向当次模型请求附加摘要，避免后续轮次重放。该修复不会删除已有会话历史。

三个版本各验证了 28 个请求，覆盖连续 20 轮相关与无关问题交替、两会话并发 4 组。02、03 使用临时测试口令完成加密库解锁，未操作图形密码框。03 另验证了模型选择与执行前检查。

真实 DeepSeek Harness 宿主测试的推理端使用合成响应服务，尚未覆盖真实模型回答质量与复杂多步工具调用。

### 检索回放 · 1.2

检索和摘要共用同一份排序结果。无查询或没有命中时不注入记忆，只有一条命中时只注入一条。一般长问句仅重合一个中文双字词时不再触发，保留短关键词和部分个人问法。

用原 Q4 实测中的 12 条合成记录（仅保留正文和分类）与 20 道问题离线回放。三个版本均通过。

| 指标 | 1.1 | 1.2 |
| --- | --- | --- |
| 相关问题首条命中 / 摘要包含目标 | 10/10 · 10/10 | 10/10 · 10/10 |
| 无关问题检索误命中 | 1/10 | 0/10 |
| 无关问题注入记忆 | 10/10 | 0/10 |

运行 `node --test retrieval.test.js` 可复核新版。这是已知小样本的离线检索测试，换一种问法仍可能漏检。下方的模型实测保留原始结果。

### 实测数据

单机 Q4 实测，结果因硬件与量化版本而异。使用完整一轮，每版输入六类共 12 条合成事实。后续中断的测试未计入。

Windows 11 Pro · Ryzen 9 5900HX · 31.86 GiB RAM · RTX 3080 Laptop 16 GiB · Node.js 24.22.3 · `127.0.0.1:8080` · `qwen4-35b-a3b-custom-modelscope-q4-xl-t2`

![Qwen4-Memory 单机 Q4 实测数据：事实保存、检索命中、Token 节省与延迟](assets/screenshots/03-benchmarks.png)

```mermaid
flowchart LR
  A[用户输入] --> B[关键词检索并注入最多两条摘要] --> C[本地千问]
  C --> D[显示回复] --> E[若本轮未修改记忆则异步提取分类] --> F[本地文件]
  F --> B
```

| 指标 | 实测结果 |
| --- | --- |
| 保存的事实数，基础版 / 密码版 | 12/12 · 11/12 |
| 回复后成功提取并写入，平均 / 最大 | 基础版 5757.346 / 5887.314 ms · 密码版 4784.793 / 5077.876 ms |
| 基础版，每题重新开始对话 | 首条检索命中 10/10 · 答案包含目标词 10/10 |
| 基础版，无关问题 | 检索误命中 1/10 · 另有 9/10 未命中仍注入摘要 · 回复提及合成记忆 0/10 |
| 同一问题，12 轮历史与两条摘要对比 | 输入从 1823 降至 1163 Token，减少 36.2%。KV 缓存节省仅按 Token 比例估算，实际字节数未测。 |
| 本地读写均值，基础版 / 密码版 | 写入 5.982 / 6.003 ms（各 30 次）· 读取 0.250 / 0.304 ms（各 100 次） |
| 密码版解锁 | 平均 122.540 ms（12 次） |

基础版有 9 条、密码版有 8 条在回复过程中直接保存。两版各有 3 次成功的回复后写入计时，不计回复生成时间和密码版一次未写入的尝试。计时输入不同，不能据此判断加密让提取更快。

复现时下载完整仓库，先加载本地模型，将命令中的 ID 换成实际服务 ID。[查看实测汇总](https://github.com/ShenZihaoLab/Qwen4-Memory/blob/main/benchmarks/summary.json)

```sh
node benchmarks/run-benchmark.mjs --port 8080 --model qwen4-35b-a3b-custom-modelscope-q4-xl-t2 --output benchmarks/results/run.json
node benchmarks/summarize.mjs benchmarks/results/run.json
```

### 安装与启动

1. 准备 Node.js 22 或更新版本，以及已经加载 Qwen4-35B-A3B 的本地 OpenAI 兼容服务。服务需要支持工具调用，响应中的 model 须和请求一致。下载包不含模型和推理服务。
2. 解压一个版本，在 package.json 所在目录打开终端。运行 `npm test` 进行离线验证。
3. 运行 `node start.js --check` 确认模型 ID。默认访问 `http://127.0.0.1:8080/v1/models`。端口不同可设置 `$env:Q4_PORT = "8081"`。若服务使用自定义别名、未提供模型列表或存在多个候选，请在当前 PowerShell 窗口设置 `$env:Q4_MODEL = "实际模型ID"`。手动设置会跳过识别，--check 仅显示选择结果，不验证推理。
4. 运行 `node start.js`。02 和 03 初次使用时设置并确认至少 12 个字符的密码。输入时不回显。以后每次启动需要解锁。仅查看记忆时可运行 `node start.js --list`。

以下示例演示跨会话检索与删除。使用 `/memory` 核对保存结果。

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

## DeepSeek Harness 接入（可选）

先在独立终端初始化所选版本，然后创建独立的 DeepSeek Harness 测试配置，避免同时加载其他记忆插件。通过宿主的本地 bundle 安装功能（install_bundle）选择解压目录，入口为 dsh.js，注册文件为 cordis.patch.yml。独立启动器不会更改 DeepSeek Harness 配置。请在宿主环境显式指定 Q4_MODEL（与 --check 输出完全一致），重启测试宿主。旧入口 local-chat.js 和 DeepSeek Harness 未配置时沿用旧版 Q4 默认 ID。确保宿主使用相同的 Q4_MODEL、Q4_PORT 和本机回环地址，提供商 ID 默认 local-qwen4，可用 Q4_PROVIDER 调整。选择本地模型并新建根会话。设置 bundle 配置 autoRetain 为 false 可关闭 DeepSeek Harness 自动整理。

02 和 03 的桌面解锁依赖 Windows PowerShell 和 WPF。仅在独立密码框输入密码，取消或超时将中断访问。解锁按宿主会话对象缓存，退出宿主后重新验证。03 在本地模型进入执行步骤时锁定会话，拦截 model.select，并在 pre-step 和提示词阶段再次检查。重开会话时根据保留的本地请求头或记忆标记恢复锁定。切换模型需新建会话。

**隐私边界**　01 和 02 切换至在线模型时，宿主可能重放之前的聊天内容。03 依赖宿主事件和已保留的会话历史，不能保护手动复制、导出、宿主日志、其他联网工具或绕过适配器的调用。加密仅覆盖记忆文件。请使用可信的本机服务，避免输入凭据。需要减少宿主暴露面时使用独立终端。

## 开发与验证

- memory.js 提供存储、检索和工具，local-chat.js 提供 localTurn 和 retainTurn，vault.js 提供密码解锁。其他本地客户端可自行在可信界面收集密码，调用 unlock(storeFile(), password) 后将返回值以 { config: { codec } } 传给两个聊天函数。首次创建时给 unlock 传第三个参数 true。
- `npm test` 使用临时目录及合成数据运行离线测试。`host.test.js` 按实际宿主事件顺序回放，检查请求隔离、拒绝与取消、并发会话及模型锁。
- 项目独立开发，与模型厂商无隶属关系。

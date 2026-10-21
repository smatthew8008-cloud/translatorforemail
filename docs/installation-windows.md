# 安装、配置与卸载（Windows）

适用环境：Windows 10/11，Thunderbird ESR **153.x**（已在 153.5.1 实测）。`manifest.json` 的 `strict_min_version` 设为 153.0：更早版本未经测试，不声明兼容。

## 1. 安装

1. 打开 Thunderbird → 右上角菜单 ☰ → **附加组件和主题**（或 `Ctrl+Shift+A`）。
2. 点击齿轮图标 ⚙ → **从文件安装附加组件…**。
3. 选择 `N:\claude\TRANSFOREMAIL\dist\tb-ai-bilingual-assistant-0.1.0.xpi`，确认权限后安装。
4. 安装完成后会自动打开“设置”页。

说明：
- XPI 没有经过 Mozilla 签名。Thunderbird 默认允许安装未签名的扩展；如果企业策略禁止，需要 IT 放行。
- 校验文件：`dist\tb-ai-bilingual-assistant-0.1.0.xpi.sha256`。可在 PowerShell 中运行 `Get-FileHash <xpi> -Algorithm SHA256` 核对。

扩展申请的权限及用途：

| 权限 | 用途 |
| --- | --- |
| compose | 读取/写入当前撰写窗口的主题与正文、注册编辑器脚本 |
| messagesRead | 只读取您点击“AI 翻译/回复”按钮时正在显示的那一封邮件 |
| storage / unlimitedStorage | 设置与本地词库（IndexedDB） |
| scripting | 在撰写编辑器中插入文字（支持 Ctrl+Z） |
| 可选：所配置 AI 服务的域名 | 只在设置页点击“保存并授权”时按单个域名申请 |

扩展**不申请**发送邮件（compose.send）、读取全部账户、所有网站或本地程序（nativeMessaging）的权限。

## 2. 配置 AI 服务

设置页（附加组件管理器 → AI 双语邮件助手 → 选项，或助手窗口右上角“设置”）：

| 服务类型 | 适用 | 需要填写 |
| --- | --- | --- |
| 模拟服务 | 无密钥时测试流程；**不产生真实译文** | 无 |
| Anthropic Claude | 云端生成 | 基础地址 `https://api.anthropic.com`、模型名（默认 `claude-opus-5-5`）、API 密钥 |
| OpenAI 兼容接口 | 本地模型（Ollama、LM Studio 等） | 基础地址（如 `http://localhost:11434/v1`）、模型名 |

步骤：选择服务 → 填写 → **保存并授权访问该地址**（Thunderbird 会弹出权限确认）→ **连接测试**（只发送一句不含个人信息的测试文字）。

- 密钥默认只保存到本次 Thunderbird 关闭为止。勾选“重启后仍保留”会把密钥存入扩展本地存储，**未加密**。
- Anthropic 服务默认开启 `fallbacks: "default"`：当安全分类器拒绝请求时，由服务端自动改用备用模型。不需要时可在设置中关闭。
- 首次向某个云端服务发送内容前，助手会列出将要发送的内容，请您确认。

## 3. 使用入口

- **撰写窗口工具栏 → “AI 邮件助手”**：打开与该撰写窗口绑定的助手窗口（生成、翻译、润色、调整语气、术语查询）。
- **阅读邮件时工具栏 → “AI 翻译/回复”**：翻译当前显示的这一封邮件，或根据中文意图起草回复。
- 助手**从不发送邮件**：写入草稿后，由您检查并自行点击发送。

## 4. 卸载与数据保留

- 附加组件管理器中移除扩展即可。Thunderbird 会同时删除该扩展的存储，包括设置、密钥和 IndexedDB 词库。
- **卸载前请先在“词库管理 → 导出与备份”中创建备份**（JSON 文件，包含我的词典与来源记录）。重新安装后可用“从备份恢复”导入。第三方来源数据（MeSH/EMDN）需要按许可重新导入数据包。
- 升级：直接安装新版本 XPI。扩展 ID 不变，数据会保留。

## 5. 从源码构建与测试

本机没有 Node.js 时，`tools\node.cmd` / `tools/node.sh` 会借用 VS Code 内置的 Node 运行时。

```bash
sh tools/node.sh --test tests/*.test.js
```

```bash
sh tools/node.sh tools/build-xpi.js
```

```bash
sh tools/node.sh tools/tb-e2e.js
```

`tb-e2e.js` 会用 `data/build/e2e/profile` 下全新的**临时配置文件**启动 Thunderbird，不读写您的真实配置和邮件。启动后自动运行扩展自检页，并在 `data/build/e2e/` 中保存报告和截图。也可以在已安装的扩展中打开 `moz-extension://…/ui/selftest.html` 手动运行“不含撰写窗口”的自检。

# Thunderbird AI 双语邮件助手

面向医疗器械行业（心胸外科、神经外科、手术器械及一次性耗材）的 Thunderbird 扩展。可以把中文要点写成英文或德文商务邮件，支持翻译、润色和来信回复；内置离线的本地中英德术语库，提供固定译法和生成后校验。

- 安装包：`dist/tb-ai-bilingual-assistant-0.4.0.xpi`（附 `.sha256`）
- 需求与开发计划：`Thunderbird_AI_Bilingual_Assistant_CLAUDE.md`（`CLAUDE.md` 为同一份副本）

| 文档 | 内容 |
| --- | --- |
| [docs/installation-windows.md](docs/installation-windows.md) | 安装、配置 AI 服务、卸载与数据保留、构建与测试 |
| [docs/terminology-guide.md](docs/terminology-guide.md) | 术语库使用：固定译法、候选选择、导入导出、来源数据、备份回滚 |
| [docs/terminology-sources.md](docs/terminology-sources.md) | 术语来源与授权调查、下载记录、待补条件 |
| [docs/acceptance.md](docs/acceptance.md) | 验收结果（自动测试、Thunderbird 实测、待人工验证） |
| [docs/architecture.md](docs/architecture.md) | 环境诊断、接口核实、结构与技术决策 |
| [docs/privacy.md](docs/privacy.md) | 隐私与数据处理 |

## 自定义翻译模型

进入扩展设置，在“添加翻译模型”中选择平台，查看地址、订阅说明和官方文档。点击“添加所选平台”，填写该平台的 API 密钥，获取模型列表或手填模型 ID，然后保存、授权并测试已保存配置。自建服务可使用 OpenAI Chat Completions 或 Anthropic Messages 兼容接口。

每个配置对应一个模型。可复制已保存配置并重新填入密钥，为实时翻译与润色选择不同模型。删除默认配置会切换至模拟服务，请重新选择可用模型。重启后保留密钥使用未加密的本地扩展存储。

平台目录随版本更新。获取模型列表需要联网，返回内容取决于平台与账号权限，可能包含非聊天模型。聊天订阅不等于 API 额度，使用前请核对平台计费和数据处理条款。

## 快速命令

本机没有 Node.js 时，`tools/node.sh`（`tools\node.cmd`）会使用 VS Code 内置的 Node 运行时。

```bash
sh tools/node.sh --test tests/*.test.js
```

```bash
sh tools/node.sh tools/build-xpi.js
```

```bash
sh tools/node.sh tools/tb-e2e.js
```

助手不会发送邮件。所有写入草稿的内容都需要您检查后自行发送。

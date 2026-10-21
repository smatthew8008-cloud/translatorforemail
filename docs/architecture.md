# 架构与技术决策

## 环境诊断（2026-10-21）

| 项目 | 实测 |
| --- | --- |
| 操作系统 | Windows 10 Pro 10.0.19045 |
| Thunderbird | ESR 153.5.1（zh-CN, x64），安装于 `L:\Program Files\Mozilla Thunderbird`，build 20261020144802 |
| N: 盘 | 本地盘（非映射网络盘） |
| Node.js | 未安装；用 VS Code 内置 Node v24.21.0（`ELECTRON_RUN_AS_NODE=1`）运行测试与构建 |
| Python | 仅 Windows 应用商店占位程序，不可用 |
| git | 2.56 |

API 核实方式：从 TB 153 的 `omni.ja` 中提取 MailExtension schema，确认 MV3 下可用的接口：
- `compose.getComposeDetails / setComposeDetails / beginNew / beginReply`
- `scripting.compose.registerScripts`（权限 compose）
- `compose_action`、`message_display_action`
- `messageDisplay.getDisplayedMessages`
- `messages.get / getFull / listInlineTextParts`
- `storage.session`、`optional_host_permissions`

`tabs.executeScript` 在 MV3 中已移除，因此用撰写脚本加 `tabs.sendMessage` 的方式插入内容。实测发现：`scripting.compose.getRegisteredScripts({ids})` 查询不存在的 id 时会抛异常，因此先取全部脚本再比对。

## 结构

```text
extension/
  manifest.json              MV3，strict_min_version 153.0
  background.js              事件页：注册撰写脚本、工具栏按钮 → 打开工作台窗口
  compose-script.js          撰写编辑器内：读取选区，用 execCommand 插入（保留原生撤销）
  src/lib/                   normalize（检索规范化）、csv、html（转义/拆分签名引用）
  src/terminology/           model（词条模型）、engine（索引/识别/排序/决策）、importer（导入/差异/导出）
  src/validation/            terms（约束、占位符、锁定/否定校验）、facts（型号/数字/货币）
  src/ai/                    prompt、errors、pipeline（超时/取消/重试/校验）、segments（分段实时翻译与缓存），providers: mock / anthropic / openai-compatible
  src/storage/db.js          IndexedDB：单事务导入、快照回滚、备份恢复
  src/compose/               草稿读写（版本比对、撤销）、来信读取
  src/settings/              设置与密钥（storage.session 优先）
  ui/                        workbench（来信对照 + 双栏实时编写）、term-panel（词典侧栏）、dictionary（词库管理）、options（设置）、selftest（集成自检）
  data/                      demo-terms.json（演示词条）、sources.json（授权登记表）
tools/                       build-xpi、import-mesh、import-emdn、xlsx、tb-e2e（Marionette 端到端）、node 包装脚本
tests/                       Node 单元测试（node:test）
```

## 关键决策

1. **纯 MailExtension，不依赖本地辅助程序。** 词库用扩展的 IndexedDB 保存，查询时在内存建索引（10 万条约 0.9 秒）。N 盘只用于项目、原始数据包和导出备份；文件通过用户选择导入导出。
2. **AI 请求在工作台窗口（扩展页面）中发出，而不是在后台事件页。** 事件页可能被挂起，会中断长请求。迟到的响应用请求序号丢弃。
3. **固定译法不只靠提示词。** 产品/品牌/型号用占位符保护，其余用约束加生成后校验（出现次数、改写、禁用译法、否定语境）。有错误时阻止“一键应用”。
4. **写入撰写窗口优先用编辑器脚本 `execCommand`。** 只在光标、选区或开头插入，签名、引用、附件和内联图片不受影响，Ctrl+Z 可以撤销。“替换正文”用 DOM 拆分 `.moz-signature`、`.moz-cite-prefix` 和 `blockquote[type=cite]`，只替换用户输入部分。每次写入前比较草稿版本（SHA-256），生成期间草稿被改动时，先询问再写入。助手提供的“撤销上次应用”基于写入前的快照。
5. **不引入 npm 依赖。** 扩展是原生 ES 模块，构建只做语法检查和确定性 ZIP 打包（固定时间戳，同一源码得到相同字节）。Anthropic 接口用 `fetch` 直接调用：扩展里无法使用打包后的 SDK，所以选择原生 HTTP。
6. **兼容范围只声明实测过的版本**（153.0+）。

## 数据模型与需求文档实体的对应

| 需求实体 | 实现 |
| --- | --- |
| Concept + Term | `Entry`：一个概念对应 `terms.{zh,en,de}[]`，每个词形带 `type`（preferred/synonym/abbr）；某语言缺失时数组为空 |
| TranslationRule | 用户层 Entry 的 `lock.mode` / `lock.variants` / `forbidden` / `scope` |
| Mapping | 用 `sourceRef`（如 MeSH DescriptorUI）锚定。跨来源映射表（exact/broader/narrower/related/unverified）**本版尚未实现** |
| SourceLicense | `extension/data/sources.json` 加导入包的 `source.license` |
| ImportBatch | IndexedDB `batches` 与 `snapshots`（回滚用） |
| ReviewRecord | 词条中的 `status` 和 `provenance`（method/date/reviewer）。独立的审核历史表**尚未实现** |

## 0.2.0 补充：分段实时翻译

- `src/ai/segments.js`：用户自己写的内容按**行**切分，来信按**空行分段**（因为来信常有硬换行，段内换行保留）。每段的缓存键 = 原文 + 语言 + 语气 + 影响该段的术语约束；**不含服务**，所以用强模型“重新生成”的译文不会被之后的实时翻译覆盖。缓存值记录是哪个服务译的。
- 一次请求只发送需要翻译的段（JSON `segments`），附带整篇作为上下文（`<document>`）；回复时附带来信。模型按 id 返回，缺段时给出提示，不会错位。
- 受保护名称在每段内换成同一个占位符，按段还原并核对出现次数。整篇拼回后，统一做术语（锁定、否定语境）与事实校验；右侧手改之后也会重新校验。
- 设置 v2：`profiles`（每个服务一份配置、一把密钥）+ `liveProfile` / `regenProfile`；`migrateSettings` 把 v1 的配置和密钥迁移过来（有单元测试）。

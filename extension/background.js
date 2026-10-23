// 后台（事件页）：注册撰写窗口脚本、响应工具栏按钮。AI 请求与词库操作在助手窗口内完成，
// 避免事件页被挂起时中断长请求。

import { loadSignatures, signatureBlock, signatureText } from './src/signatures/signatures.js';

const COMPOSE_SCRIPT_ID = 'tbai-compose';

async function registerComposeScript() {
  try {
    // 带 ids 过滤查询不存在的脚本会抛异常（TB 153 实测），因此取全部再比对。
    const existing = await messenger.scripting.compose.getRegisteredScripts();
    if (existing.some(s => s.id === COMPOSE_SCRIPT_ID)) return;
    await messenger.scripting.compose.registerScripts([{ id: COMPOSE_SCRIPT_ID, js: ['compose-script.js'] }]);
  } catch (e) {
    console.error('[tbai] 注册撰写脚本失败', e);
  }
}
registerComposeScript();

function openAssistant(params) {
  const url = messenger.runtime.getURL(`ui/workbench.html?${new URLSearchParams(params)}`);
  return messenger.windows.create({ url, type: 'popup', width: 1360, height: 900, allowScriptsToClose: true });
}

messenger.composeAction.onClicked.addListener(tab => openAssistant({ compose: tab.id }));

messenger.messageDisplayAction.onClicked.addListener(async tab => {
  const list = await messenger.messageDisplay.getDisplayedMessages(tab.id);
  const messages = list?.messages ?? list ?? [];
  if (!messages.length) return;
  // 只处理用户当前显示的第一封邮件，不读取其他邮件。
  openAssistant({ message: messages[0].id });
});

messenger.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') messenger.runtime.openOptionsPage();
});

// ---------- 签名：撰写正文右键 → 插入签名（插入到右键点击处的光标位置） ----------

const SIG_ROOT = 'tbai-sig';
const SIG_MANAGE = 'tbai-sig-manage';
const SIG_MANAGE_ACTION = 'tbai-sig-manage-action';

async function buildSignatureMenus() {
  await messenger.menus.removeAll();
  const sigs = await loadSignatures();
  messenger.menus.create({ id: SIG_ROOT, title: '插入签名', contexts: ['compose_body'] });
  for (const s of sigs) {
    messenger.menus.create({ id: `${SIG_ROOT}:${s.id}`, parentId: SIG_ROOT, title: s.purpose ? `${s.name}（${s.purpose}）` : s.name, contexts: ['compose_body'] });
  }
  if (sigs.length) messenger.menus.create({ id: `${SIG_ROOT}-sep`, parentId: SIG_ROOT, type: 'separator', contexts: ['compose_body'] });
  messenger.menus.create({ id: SIG_MANAGE, parentId: SIG_ROOT, title: sigs.length ? '管理签名…' : '尚无签名，点此创建…', contexts: ['compose_body'] });
  messenger.menus.create({ id: SIG_MANAGE_ACTION, title: '管理签名…', contexts: ['compose_action'] });
}
buildSignatureMenus().catch(e => console.error('[tbai] 创建签名菜单失败', e));

messenger.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.signatures) buildSignatureMenus().catch(e => console.error('[tbai] 更新签名菜单失败', e));
});

async function insertSignature(tabId, sigId) {
  const sig = (await loadSignatures()).find(s => s.id === sigId);
  if (!sig) return { ok: false, reason: 'not_found' };
  const details = await messenger.compose.getComposeDetails(tabId);
  return messenger.tabs.sendMessage(tabId, {
    type: 'tbai:insert', mode: 'cursor', plain: !!details.isPlainText,
    html: signatureBlock(sig), text: `\n${signatureText(sig.html)}\n`
  });
}

messenger.menus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (id === SIG_MANAGE || id === SIG_MANAGE_ACTION) {
    return messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') });
  }
  if (id.startsWith(`${SIG_ROOT}:`)) {
    const r = await insertSignature(tab.id, id.slice(SIG_ROOT.length + 1)).catch(e => ({ ok: false, reason: e.message }));
    if (!r?.ok) console.error('[tbai] 插入签名失败', r);
  }
  return undefined;
});

// 自检页面与端到端测试用：打开指定扩展页面。
messenger.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'tbai:open-page' && /^ui\/[a-z-]+\.html(\?.*)?$/.test(msg.path)) {
    return messenger.tabs.create({ url: messenger.runtime.getURL(msg.path) }).then(() => true);
  }
  return undefined;
});

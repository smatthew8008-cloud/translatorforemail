// 后台（事件页）：注册撰写窗口脚本、响应工具栏按钮。AI 请求与词库操作在助手窗口内完成，
// 避免事件页被挂起时中断长请求。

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
  const url = messenger.runtime.getURL(`ui/assistant.html?${new URLSearchParams(params)}`);
  return messenger.windows.create({ url, type: 'popup', width: 1180, height: 860, allowScriptsToClose: true });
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

// 自检页面与端到端测试用：打开指定扩展页面。
messenger.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'tbai:open-page' && /^ui\/[a-z-]+\.html(\?.*)?$/.test(msg.path)) {
    return messenger.tabs.create({ url: messenger.runtime.getURL(msg.path) }).then(() => true);
  }
  return undefined;
});

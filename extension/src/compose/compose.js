// 撰写窗口读写。只修改用户选择写入的字段（主题/正文），不触碰收件人、抄送、附件。
// 写入前比较内容版本：生成期间草稿被修改时，由界面提示用户而不是直接覆盖。

import { textToHtml, splitDraftHtml, splitDraftPlain, replaceUserPart, sha256Hex } from '../lib/html.js';

export async function readDraft(tabId) {
  const d = await messenger.compose.getComposeDetails(tabId);
  const content = d.isPlainText ? d.plainTextBody : d.body;
  return {
    tabId,
    isPlainText: !!d.isPlainText,
    subject: d.subject || '',
    body: d.body || '',
    plainTextBody: d.plainTextBody || '',
    version: await sha256Hex(`${d.subject}\u0000${content}`)
  };
}

export function userPartText(draft) {
  return draft.isPlainText ? splitDraftPlain(draft.plainTextBody).user.trim() : splitDraftHtml(draft.body).userText;
}

async function scriptCall(tabId, msg, tries = 8) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await messenger.tabs.sendMessage(tabId, msg);
      if (r !== undefined) return r;
    } catch { /* 撰写脚本尚未加载 */ }
    await new Promise(r => setTimeout(r, 250));
  }
  return null;
}

export async function getSelection(tabId) {
  return (await scriptCall(tabId, { type: 'tbai:getSelection' }, 2)) || { hasSelection: false, text: '', unavailable: true };
}

// mode: 'top' | 'cursor' | 'replaceSelection' | 'replaceUserPart' | 'subject'
// 返回 {ok, reason, undo}：undo 为写入前快照，可通过 undoApply 恢复。
// appendHtml/appendText：附在译文后面的内容（签名）；applySubject：同时应用主题（与正文属于同一次可撤销写入）。
export async function applyToDraft(tabId, { mode, subject, body, expectedVersion, expectedSelection, force = false, appendHtml = '', appendText = '', applySubject = false }) {
  const before = await readDraft(tabId);
  if (expectedVersion && before.version !== expectedVersion && !force) {
    return { ok: false, reason: 'draft_changed', before };
  }
  const undo = { tabId, subject: before.subject, body: before.body, plainTextBody: before.plainTextBody, isPlainText: before.isPlainText };
  if (mode === 'subject') {
    await messenger.compose.setComposeDetails(tabId, { subject });
  } else if (mode === 'replaceUserPart') {
    if (before.isPlainText) {
      const { rest } = splitDraftPlain(before.plainTextBody);
      const sig = appendText && !rest.includes(appendText.trim()) ? `\n\n${appendText.trim()}` : '';
      await messenger.compose.setComposeDetails(tabId, { plainTextBody: `${body}${sig}\n\n${rest}`.trimEnd() + '\n' });
    } else {
      // 附加签名时先移除本插件上次插入的签名，“更新”不会重复。
      const drop = appendHtml ? '.tbai-signature' : null;
      await messenger.compose.setComposeDetails(tabId, { body: replaceUserPart(before.body, textToHtml(body) + appendHtml, { dropSelector: drop }) });
    }
  } else {
    const r = await scriptCall(tabId, {
      type: 'tbai:insert', mode, text: appendText ? `${body}\n\n${appendText.trim()}` : body,
      html: textToHtml(body) + appendHtml + (mode === 'top' ? '<p><br></p>' : ''),
      plain: before.isPlainText, expectedSelection
    });
    if (!r) return { ok: false, reason: 'script_unavailable', before };
    if (!r.ok) return { ok: false, reason: r.reason, before };
  }
  if (applySubject && subject && mode !== 'subject') await messenger.compose.setComposeDetails(tabId, { subject });
  const after = await readDraft(tabId);
  return { ok: true, undo, afterVersion: after.version };
}

// 撤销：仅当草稿在应用后未被再次修改时直接恢复；否则返回 changed 由界面确认。
export async function undoApply(undo, { afterVersion, force = false } = {}) {
  const now = await readDraft(undo.tabId);
  if (afterVersion && now.version !== afterVersion && !force) return { ok: false, reason: 'changed_after_apply' };
  const details = { subject: undo.subject };
  if (undo.isPlainText) details.plainTextBody = undo.plainTextBody; else details.body = undo.body;
  await messenger.compose.setComposeDetails(undo.tabId, details);
  return { ok: true };
}

export async function composeTabExists(tabId) {
  try {
    const t = await messenger.tabs.get(tabId);
    return t?.type === 'messageCompose';
  } catch { return false; }
}

// 回复草稿：使用 Thunderbird 默认“回复发件人”，不修改收件人；生成内容插入正文开头（引用之上）。
export async function createReplyDraft(messageId, text, extra = {}) {
  const tab = await messenger.compose.beginReply(messageId, 'replyToSender');
  const ready = await scriptCall(tab.id, { type: 'tbai:ping' }, 20);
  if (!ready) return { ok: false, reason: 'script_unavailable', tabId: tab.id };
  const draft = await readDraft(tab.id);
  const r = await applyToDraft(tab.id, { mode: 'top', body: text, expectedVersion: draft.version, ...extra });
  return { ...r, tabId: tab.id };
}

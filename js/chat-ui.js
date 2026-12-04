import { CHAT_ENDPOINT } from './chat-config.js';
import { sendChat } from './chat-client.js';
import { INTERESTS, formatWhen, displayLocation, isUpcoming, audience } from './engine.js';

const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text, cls, label = text) => { const n = el('button', text, cls); n.type = 'button'; n.setAttribute('aria-label', label); n.title = label; return n; };

// Model output is parsed into text nodes and a small, safe Markdown subset.
export function renderChatMarkdown(text) {
  const root = el('div', null, 'chat-markdown'); let list;
  function inline(value, parent) {
    for (const part of value.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:\/\/events\.berkeley\.edu\/[^\s)]+\))/g)) {
      if (part.startsWith('**') && part.endsWith('**')) parent.append(el('strong', part.slice(2, -2)));
      else if (part.startsWith('`') && part.endsWith('`')) parent.append(el('code', part.slice(1, -1)));
      else if (part.startsWith('[')) { const m = part.match(/^\[([^\]]+)\]\((https:\/\/events\.berkeley\.edu\/[^\s)]+)\)$/); if (m) { const a = el('a', m[1]); a.href = m[2]; a.target = '_blank'; a.rel = 'noopener noreferrer'; parent.append(a); } else parent.append(document.createTextNode(part)); }
      else parent.append(document.createTextNode(part));
    }
  }
  for (const line of String(text).split('\n')) {
    if (!line.trim()) { list = null; continue; }
    const item = line.match(/^\s*[-*] (.+)$/);
    if (item) { if (!list) { list = el('ul'); root.append(list); } const li = el('li'); inline(item[1], li); list.append(li); }
    else { list = null; const p = el('p'); inline(line, p); root.append(p); }
  }
  return root;
}

export function createChat({ getContext, openDetail, savePreferences }) {
  const drawer = el('aside', null, 'chat-drawer'); drawer.id = 'bulletin-chat-drawer'; drawer.hidden = true; drawer.setAttribute('aria-labelledby', 'chat-heading');
  const entry = button('✦', 'chat-entry', 'Open Bulletin AI chat'); entry.setAttribute('aria-controls', drawer.id); entry.setAttribute('aria-expanded', 'false');
  const header = el('header', null, 'chat-header'), brand = el('div', null, 'chat-brand'), title = el('div');
  const heading = el('h2', 'Bulletin AI'); heading.id = 'chat-heading'; heading.tabIndex = -1;
  title.append(heading, el('small', 'Your campus event guide')); brand.append(el('span', '✦', 'chat-brand-icon'), title);
  const actions = el('div', null, 'chat-header-actions');
  const fresh = button('↻', 'chat-icon-button', 'New chat'), settingsButton = button('⚙', 'chat-icon-button', 'Privacy and settings'), closeButton = button('×', 'chat-icon-button', 'Close chat');
  actions.append(fresh, settingsButton, closeButton); header.append(brand, actions);

  const setup = el('section', null, 'chat-setup');
  setup.append(el('span', '✦', 'chat-setup-icon'), el('h3', 'Find your next campus event'), el('p', 'Ask about talks, workshops, free food, and more. Recommendations come from the current Berkeley Bulletin catalog.'));
  const privacyText = 'Private adult demo. Gemini receives your messages, recent conversation, and retrieved public event text. Google may use free-service content for product improvement and human review. Do not send personal or confidential information. History stays in memory until cleared.';
  const consentLabel = el('label', null, 'chat-check'), consent = el('input'); consent.type = 'checkbox'; consentLabel.append(consent, el('span', 'I am 18+, in the US, and explicitly agree to send this conversation to Gemini.'));
  const shareLabel = el('label', null, 'chat-check'), share = el('input'); share.type = 'checkbox'; shareLabel.append(share, el('span', 'Share my saved topic preferences (optional).'));
  const tokenLabel = el('label', 'Private demo access code', 'chat-field-label'), token = el('input'); token.type = 'password'; token.id = 'chat-demo-code'; tokenLabel.htmlFor = token.id; token.placeholder = 'Enter access code'; token.autocomplete = 'off';
  const setupStatus = el('p', null, 'chat-status'); setupStatus.setAttribute('role', 'status');
  const begin = button('Start chatting →', 'chat-primary', 'Start chatting');
  setup.append(el('p', privacyText, 'chat-privacy'), consentLabel, shareLabel, tokenLabel, token, setupStatus, begin);

  const conversation = el('section', null, 'chat-conversation'); conversation.hidden = true;
  const scroll = el('div', null, 'chat-scroll'), empty = el('div', null, 'chat-empty'), starters = el('div', null, 'chat-starters');
  empty.append(el('span', '✦', 'chat-empty-icon'), el('h3', 'What would you like to explore?'), el('p', 'Discover events happening around Berkeley.'));
  const input = el('textarea'); input.rows = 1; input.maxLength = 700; input.placeholder = 'Ask about campus events…'; input.setAttribute('aria-label', 'Message to Bulletin AI');
  for (const phrase of ['What’s happening this week?', 'Find free food tomorrow', 'Recommend AI talks']) { const b = button(phrase, 'chat-starter'); b.onclick = () => { input.value = phrase; resize(); ready(); input.focus(); }; starters.append(b); }
  empty.append(starters); const log = el('div', null, 'chat-log'); log.setAttribute('role', 'log'); log.setAttribute('aria-live', 'polite'); log.setAttribute('aria-relevant', 'additions'); scroll.append(empty, log);
  const bottom = el('div', null, 'chat-bottom'), status = el('p', null, 'chat-status'); status.setAttribute('role', 'status');
  const form = el('form', null, 'chat-form'), send = button('➤', 'chat-send', 'Send message'); send.type = 'submit'; form.append(input, send);
  bottom.append(status, form, el('small', 'AI can make mistakes. Check event details before you go.', 'chat-disclaimer')); conversation.append(scroll, bottom);

  const settings = el('section', null, 'chat-settings'); settings.hidden = true;
  const back = button('← Back to chat', 'chat-back'), forget = button('Clear access and conversation', 'chat-secondary');
  settings.append(back, el('h3', 'Privacy and settings'), el('p', privacyText, 'chat-privacy'), el('p', 'Saved topic preferences are shared only if you opt in. Your access code stays in this tab’s memory. Clearing access also clears this conversation.'), forget);
  drawer.append(header, setup, conversation, settings); document.body.append(entry, drawer);

  let history = [], state = {}, controller = null, revision = 0, configured = false, returnFocus = null, pending = null;
  const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 96;
  const follow = (yes = true) => { if (yes) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; }); };
  function resize() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 144)}px`; }
  function view(name) { setup.hidden = name !== 'setup'; conversation.hidden = name !== 'conversation'; settings.hidden = name !== 'settings'; }
  function ready() {
    const context = getContext(); begin.disabled = !consent.checked || !token.value.trim() || !CHAT_ENDPOINT || !context.ready;
    setupStatus.textContent = !CHAT_ENDPOINT ? 'AI gateway is not configured. The event board is still available.' : !context.ready ? 'Waiting for the event catalog.' : 'Access code stays only in this tab.';
    input.disabled = !configured || !CHAT_ENDPOINT || !context.ready || !!controller;
    send.disabled = input.disabled || !input.value.trim();
    status.textContent = controller ? 'Gemini is thinking…' : !context.ready ? 'Waiting for the event catalog.' : !navigator.onLine ? 'You appear to be offline. You can still browse events.' : '';
  }
  function reset() { revision++; controller?.abort(); controller = null; history = []; state = {}; pending = null; log.replaceChildren(); empty.hidden = false; input.value = ''; resize(); ready(); follow(); }
  function open() { returnFocus = document.activeElement; drawer.hidden = false; entry.setAttribute('aria-expanded', 'true'); view(configured ? 'conversation' : 'setup'); ready(); (configured ? input : consent).focus(); }
  function close() { drawer.hidden = true; entry.setAttribute('aria-expanded', 'false'); if (returnFocus?.isConnected) returnFocus.focus(); else entry.focus(); }
  entry.onclick = open; closeButton.onclick = close;
  fresh.onclick = () => { reset(); view(configured ? 'conversation' : 'setup'); (configured ? input : consent).focus(); };
  settingsButton.onclick = () => { view('settings'); back.focus(); }; back.onclick = () => { view('conversation'); input.focus(); };
  forget.onclick = () => { reset(); configured = false; consent.checked = false; share.checked = false; token.value = ''; view('setup'); consent.focus(); };
  begin.onclick = () => { if (begin.disabled) return; configured = true; view('conversation'); ready(); input.focus(); };
  consent.onchange = share.onchange = () => { if (configured) reset(); ready(); }; token.oninput = ready;
  input.oninput = () => { resize(); ready(); };
  input.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } };
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !drawer.hidden) { if (!settings.hidden) { view('conversation'); input.focus(); } else close(); } });
  window.addEventListener('online', ready); window.addEventListener('offline', ready);
  function bubble(role) { const row = el('div', null, `chat-row chat-${role}`); if (role !== 'user') row.append(el('span', role === 'assistant' ? '✦' : '!', 'chat-avatar')); const content = el('div', null, 'chat-bubble'); row.append(content); log.append(row); empty.hidden = true; return content; }
  function response(result, rows) {
    const row = el('div', null, 'chat-row chat-assistant'); row.append(el('span', '✦', 'chat-avatar')); const content = el('div', null, 'chat-bubble');
    if (result.verification === 'mock-test') content.append(el('strong', 'TEST TRANSPORT — no live Gemini request. '));
    content.append(renderChatMarkdown(result.message));
    rows.forEach(e => { const card = button('', 'chat-card', `View details for ${e.title}`); const topic = Object.entries(e.topicWeights || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || e.tags?.[0] || 'Campus event'; card.append(el('span', topic, 'chat-card-topic'), el('strong', e.title), el('span', `◷ ${formatWhen(e)}`, 'chat-card-meta'), el('span', `⌖ ${displayLocation(e)}`, 'chat-card-meta'), el('span', 'View event details ↗', 'chat-card-link')); card.onclick = () => { close(); openDetail(e.id, open); }; content.append(card); });
    if (result.preference_proposal) { const p = result.preference_proposal; const confirm = button(`Confirm saved topics: ${p.interests.join(', ') || 'none'} (${p.frequency})`, 'chat-preference'); confirm.onclick = async () => { confirm.disabled = true; try { await savePreferences(p); confirm.textContent = 'Preferences saved by your confirmation'; } catch { confirm.disabled = false; confirm.textContent = 'Could not save. Retry confirmation'; } }; content.append(confirm); }
    row.append(content); return row;
  }
  async function submit(message, retry = false) {
    if (!configured || controller || !message || !CHAT_ENDPOINT || !getContext().ready) return;
    const context = getContext(), epoch = revision, shouldFollow = atBottom();
    if (!retry) { bubble('user').textContent = message; input.value = ''; resize(); }
    pending?.remove(); pending = null;
    const typing = bubble('assistant'); typing.classList.add('chat-typing'); typing.setAttribute('aria-label', 'Gemini is thinking'); typing.append(el('span'), el('span'), el('span')); follow(shouldFollow);
    const active = new AbortController(); controller = active; ready(); const timeout = setTimeout(() => active.abort(), 90000);
    try {
      const result = await sendChat(CHAT_ENDPOINT, token.value, { message, history, preferences: share.checked ? context.profile : {}, state, consent: true }, active.signal);
      if (epoch !== revision) return;
      const rows = result.event_ids.map(id => context.events.find(e => e.id === id));
      if (rows.some(e => !e || audience(e) || !isUpcoming(e, new Date()))) throw new Error('invalid_event');
      if (result.preference_proposal) { const p = result.preference_proposal; if (!Array.isArray(p.interests) || p.interests.some(t => !INTERESTS.includes(t)) || !['daily', 'weekly', 'monthly'].includes(p.frequency)) throw new Error('invalid_proposal'); }
      typing.parentElement.replaceWith(response(result, rows));
      history = [...history, { role: 'user', text: message }, { role: 'assistant', text: result.message.slice(0, 700) }].slice(-8); state = result.state;
    } catch (error) {
      if (epoch === revision) { typing.parentElement.remove(); const problem = bubble('error'); problem.append(el('p', error.message === 'quota_exhausted' ? 'Demo quota reached. Try later or browse the event board.' : !navigator.onLine ? 'You are offline. Reconnect and retry this message.' : 'The assistant could not respond. Retry this message or browse the event board.')); const retryButton = button('↻ Retry message', 'chat-retry'); retryButton.onclick = () => { problem.parentElement.remove(); submit(message, true); }; problem.append(retryButton); pending = problem.parentElement; }
    } finally { clearTimeout(timeout); if (epoch === revision) { controller = null; ready(); follow(shouldFollow); if (!drawer.hidden && settings.hidden) input.focus(); } }
  }
  form.onsubmit = event => { event.preventDefault(); if (!input.value.trim() || send.disabled) return; submit(input.value.trim()); };
  ready(); return { open, refresh: ready };
}

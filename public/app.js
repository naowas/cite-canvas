const elements = {
  sidebar: document.querySelector('#sidebar'),
  documentList: document.querySelector('#documentList'),
  documentCount: document.querySelector('#documentCount'),
  conversationCount: document.querySelector('#conversationCount'),
  historyList: document.querySelector('#historyList'),
  fileInput: document.querySelector('#fileInput'),
  uploadZone: document.querySelector('#uploadZone'),
  uploadProgress: document.querySelector('#uploadProgress'),
  apiStatus: document.querySelector('#apiStatus'),
  statusTitle: document.querySelector('#statusTitle'),
  statusCopy: document.querySelector('#statusCopy'),
  conversation: document.querySelector('#conversation'),
  conversationTitle: document.querySelector('#conversationTitle'),
  welcome: document.querySelector('#welcome'),
  messages: document.querySelector('#messages'),
  chatForm: document.querySelector('#chatForm'),
  questionInput: document.querySelector('#questionInput'),
  sendButton: document.querySelector('#sendButton'),
  activityDrawer: document.querySelector('#activityDrawer'),
  drawerBackdrop: document.querySelector('#drawerBackdrop'),
  toastStack: document.querySelector('#toastStack'),
};

const state = {
  documents: [],
  conversations: [],
  activeConversationId: null,
  busy: false,
  pollTimer: null,
};

const numberFormatter = new Intl.NumberFormat();

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  }[char]));
}

function inlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([1-9]\d*)\]/g, '<strong>[$1]</strong>');
}

function renderMarkdown(value) {
  const lines = String(value).split('\n');
  let html = '';
  let inList = false;
  for (const line of lines) {
    const listMatch = line.match(/^\s*[-*]\s+(.+)/);
    if (listMatch) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inlineMarkdown(listMatch[1])}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      if (line.trim()) html += `<p>${inlineMarkdown(line)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function toast(message, type = '') {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  elements.toastStack.append(node);
  setTimeout(() => node.remove(), 4200);
}

function relativeTime(value) {
  const seconds = Math.max(1, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function documentMeta(doc) {
  if (doc.status === 'ready') return `${doc.page_count} pages · ${doc.chunk_count} sections`;
  if (doc.status === 'failed') return doc.error || 'Indexing failed';
  if (doc.chunk_count > 0) return `Indexing ${doc.processed_chunks}/${doc.chunk_count}`;
  return doc.status === 'queued' ? 'Waiting to index' : 'Reading PDF…';
}

function renderDocuments() {
  elements.documentCount.textContent = state.documents.length;
  if (!state.documents.length) {
    elements.documentList.innerHTML = '<div class="empty-docs">Upload your first PDF to begin.</div>';
    return;
  }
  elements.documentList.innerHTML = state.documents.map((doc) => `
    <article class="document-card" title="${escapeHtml(documentMeta(doc))}">
      <span class="doc-icon">PDF</span>
      <div class="doc-info">
        <strong>${escapeHtml(doc.original_name)}</strong>
        <span><i class="${doc.status === 'queued' ? 'processing' : doc.status}"></i>${escapeHtml(documentMeta(doc))}</span>
      </div>
      <button class="delete-doc" data-delete-document="${doc.id}" aria-label="Delete ${escapeHtml(doc.original_name)}">
        <svg viewBox="0 0 24 24"><path d="M4 7h16m-10 4v6m4-6v6M9 7l1-3h4l1 3m-9 0 1 14h10l1-14"/></svg>
      </button>
    </article>
  `).join('');
}

function renderConversations() {
  elements.conversationCount.textContent = state.conversations.length;
  if (!state.conversations.length) {
    elements.historyList.innerHTML = '<div class="empty-docs">Your conversations will appear here.</div>';
    return;
  }
  elements.historyList.innerHTML = state.conversations.map((chat) => `
    <article class="history-card ${chat.id === state.activeConversationId ? 'active' : ''}" data-conversation="${chat.id}">
      <div><strong>${escapeHtml(chat.title)}</strong><span>${chat.message_count} messages · ${relativeTime(chat.updated_at)}</span></div>
      <button class="delete-history" data-delete-conversation="${chat.id}" aria-label="Delete conversation">
        <svg viewBox="0 0 24 24"><path d="M4 7h16m-10 4v6m4-6v6M9 7l1-3h4l1 3m-9 0 1 14h10l1-14"/></svg>
      </button>
    </article>
  `).join('');
}

async function loadDocuments() {
  try {
    const response = await fetch('/api/documents');
    if (!response.ok) throw new Error('Could not load documents.');
    state.documents = (await response.json()).documents;
    renderDocuments();
    const active = state.documents.some((doc) => ['queued', 'processing'].includes(doc.status));
    clearTimeout(state.pollTimer);
    if (active) state.pollTimer = setTimeout(loadDocuments, 1600);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function loadConversations() {
  try {
    const response = await fetch('/api/conversations');
    if (!response.ok) throw new Error('Could not load chat history.');
    state.conversations = (await response.json()).conversations;
    renderConversations();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function checkHealth() {
  try {
    const response = await fetch('/api/health');
    const health = await response.json();
    const ready = health.ok && health.openaiConfigured;
    elements.apiStatus.className = `status-dot ${ready ? 'ok' : 'error'}`;
    elements.statusTitle.textContent = ready ? 'All systems ready' : 'Setup needed';
    elements.statusCopy.textContent = health.openaiConfigured ? 'Postgres + OpenAI connected' : 'Add OPENAI_API_KEY to .env';
  } catch {
    elements.apiStatus.className = 'status-dot error';
    elements.statusTitle.textContent = 'Service unavailable';
    elements.statusCopy.textContent = 'Open Activity for details';
  }
}

async function uploadFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf')) return toast('Please choose a PDF file.', 'error');
  elements.uploadProgress.hidden = false;
  elements.fileInput.disabled = true;
  const body = new FormData();
  body.append('file', file);
  try {
    const response = await fetch('/api/documents', { method: 'POST', body });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Upload failed.');
    toast(data.duplicate ? 'This exact PDF is already indexed.' : `${file.name} is being indexed.`);
    await loadDocuments();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    elements.uploadProgress.hidden = true;
    elements.fileInput.disabled = false;
    elements.fileInput.value = '';
  }
}

function usageMarkup(usage = {}, latencyMs = null) {
  if (!Number(usage.total_tokens ?? usage.totalTokens)) return '';
  const total = usage.total_tokens ?? usage.totalTokens;
  const latency = latencyMs ?? usage.latency_ms ?? usage.latencyMs;
  return `<div class="message-usage">${numberFormatter.format(total)} tokens${latency ? `<span></span>${(latency / 1000).toFixed(1)}s` : ''}${usage.model ? `<span></span>${escapeHtml(usage.model)}` : ''}</div>`;
}

function sourceMarkup(sources = []) {
  if (!sources.length) return '';
  return `<div class="source-strip">${sources.map((source) => `
    <span class="source-chip" title="${escapeHtml(source.excerpt)}">[${source.number}] ${escapeHtml(source.name)} · p. ${source.page}</span>
  `).join('')}</div>`;
}

function addMessage(role, content = '', options = {}) {
  elements.welcome.hidden = true;
  const node = document.createElement('article');
  node.className = `message ${role}`;
  const body = content
    ? `${renderMarkdown(content)}${sourceMarkup(options.sources)}${usageMarkup(options, options.latency_ms)}`
    : '<div class="thinking"><i></i><i></i><i></i></div>';
  node.innerHTML = role === 'user'
    ? `<div class="message-body">${body}</div><div class="message-avatar">You</div>`
    : `<div class="message-avatar">A</div><div class="message-body">${body}</div>`;
  elements.messages.append(node);
  elements.conversation.scrollTop = elements.conversation.scrollHeight;
  return node;
}

function newChat() {
  state.activeConversationId = null;
  elements.conversationTitle.textContent = 'Ask Atlas';
  elements.messages.innerHTML = '';
  elements.welcome.hidden = false;
  renderConversations();
  elements.questionInput.focus();
}

async function openConversation(id) {
  if (state.busy) return;
  try {
    const response = await fetch(`/api/conversations/${id}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Conversation could not be opened.');
    const chat = data.conversation;
    state.activeConversationId = chat.id;
    elements.conversationTitle.textContent = chat.title;
    elements.messages.innerHTML = '';
    chat.messages.forEach((message) => addMessage(message.role, message.content, message));
    if (!chat.messages.length) elements.welcome.hidden = false;
    renderConversations();
    elements.sidebar.classList.remove('open');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function parseSseBlock(block) {
  let event = 'message';
  let data = '';
  block.split('\n').forEach((line) => {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    if (line.startsWith('data:')) data += line.slice(5).trim();
  });
  return { event, data: data ? JSON.parse(data) : {} };
}

async function askQuestion(question) {
  if (state.busy) return;
  if (!state.documents.some((doc) => doc.status === 'ready')) {
    return toast('Upload a PDF and wait for indexing to finish first.', 'error');
  }

  state.busy = true;
  elements.sendButton.disabled = true;
  addMessage('user', question);
  const assistant = addMessage('assistant');
  const bodyNode = assistant.querySelector('.message-body');
  let answer = '';
  let sources = [];
  let usage = {};
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, conversationId: state.activeConversationId }),
    });
    if (!response.ok) {
      const data = await response.json();
      throw new Error(data.error || 'The answer could not be generated.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        if (!block.trim()) continue;
        const message = parseSseBlock(block);
        if (message.event === 'conversation') {
          state.activeConversationId = message.data.id;
          elements.conversationTitle.textContent = message.data.title;
        }
        if (message.event === 'sources') sources = message.data;
        if (message.event === 'usage') usage = message.data;
        if (message.event === 'delta') {
          answer += message.data.text;
          bodyNode.innerHTML = renderMarkdown(answer);
          elements.conversation.scrollTop = elements.conversation.scrollHeight;
        }
        if (message.event === 'error') throw new Error(message.data.error);
      }
    }
    bodyNode.innerHTML = `${renderMarkdown(answer)}${sourceMarkup(sources)}${usageMarkup(usage, usage.latencyMs)}`;
    await Promise.all([loadConversations(), loadActivity()]);
  } catch (error) {
    bodyNode.innerHTML = `<p>${escapeHtml(error.message)}</p>`;
    toast(error.message, 'error');
  } finally {
    state.busy = false;
    elements.sendButton.disabled = false;
    elements.questionInput.focus();
  }
}

function renderActivity(usage, logs) {
  const totals = usage.totals || {};
  document.querySelector('#usageTotal').textContent = numberFormatter.format(totals.total_tokens || 0);
  document.querySelector('#usageRequests').textContent = numberFormatter.format(totals.requests || 0);
  document.querySelector('#usageInput').textContent = numberFormatter.format(totals.input_tokens || 0);
  document.querySelector('#usageOutput').textContent = numberFormatter.format(totals.output_tokens || 0);
  document.querySelector('#usageCached').textContent = `${numberFormatter.format(totals.cached_tokens || 0)} cached`;
  document.querySelector('#usageLatency').textContent = `${numberFormatter.format(totals.average_duration_ms || 0)} ms average`;

  const maxTokens = Math.max(1, ...usage.byKind.map((item) => Number(item.total_tokens)));
  document.querySelector('#modelUsage').innerHTML = usage.byKind.length ? usage.byKind.map((item) => `
    <article class="model-row">
      <div><strong>${escapeHtml(item.model)}</strong><span>${item.kind} · ${numberFormatter.format(item.total_tokens)} tokens</span></div>
      <div class="model-bar"><i style="width:${Math.max(3, Number(item.total_tokens) / maxTokens * 100)}%"></i></div>
    </article>
  `).join('') : '<div class="empty-docs">Usage appears after the first indexed document or answer.</div>';

  document.querySelector('#logList').innerHTML = logs.length ? logs.map((entry) => `
    <article class="log-entry">
      <i class="log-level ${entry.level}"></i>
      <div><strong>${escapeHtml(entry.message)}</strong><span>${escapeHtml(entry.event_type)} · ${relativeTime(entry.created_at)}</span></div>
    </article>
  `).join('') : '<div class="empty-docs">No application events yet.</div>';
}

async function loadActivity() {
  try {
    const [usageResponse, logsResponse] = await Promise.all([fetch('/api/usage?days=30'), fetch('/api/logs?limit=80')]);
    if (!usageResponse.ok || !logsResponse.ok) throw new Error('Activity data could not be loaded.');
    const [usage, logs] = await Promise.all([usageResponse.json(), logsResponse.json()]);
    renderActivity(usage, logs.logs);
  } catch (error) {
    if (elements.activityDrawer.classList.contains('open')) toast(error.message, 'error');
  }
}

function openActivity() {
  elements.activityDrawer.classList.add('open');
  elements.activityDrawer.setAttribute('aria-hidden', 'false');
  elements.drawerBackdrop.hidden = false;
  loadActivity();
}

function closeActivity() {
  elements.activityDrawer.classList.remove('open');
  elements.activityDrawer.setAttribute('aria-hidden', 'true');
  elements.drawerBackdrop.hidden = true;
}

document.querySelectorAll('[data-sidebar-tab]').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('[data-sidebar-tab]').forEach((tab) => tab.classList.toggle('active', tab === button));
  document.querySelectorAll('[data-sidebar-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.sidebarPanel === button.dataset.sidebarTab));
}));

elements.fileInput.addEventListener('change', () => uploadFile(elements.fileInput.files[0]));
['dragenter', 'dragover'].forEach((name) => elements.uploadZone.addEventListener(name, (event) => {
  event.preventDefault(); elements.uploadZone.classList.add('dragging');
}));
['dragleave', 'drop'].forEach((name) => elements.uploadZone.addEventListener(name, (event) => {
  event.preventDefault(); elements.uploadZone.classList.remove('dragging');
}));
elements.uploadZone.addEventListener('drop', (event) => uploadFile(event.dataTransfer.files[0]));

elements.documentList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-delete-document]');
  if (!button) return;
  const doc = state.documents.find((item) => item.id === button.dataset.deleteDocument);
  if (!window.confirm(`Remove “${doc?.original_name || 'this document'}” and all indexed knowledge?`)) return;
  const response = await fetch(`/api/documents/${button.dataset.deleteDocument}`, { method: 'DELETE' });
  if (!response.ok) return toast('The document could not be removed.', 'error');
  toast('Document removed. Upload the revised PDF to update the knowledge base.');
  await Promise.all([loadDocuments(), loadActivity()]);
});

elements.historyList.addEventListener('click', async (event) => {
  const deleteButton = event.target.closest('[data-delete-conversation]');
  if (deleteButton) {
    event.stopPropagation();
    if (!window.confirm('Delete this conversation history?')) return;
    const id = deleteButton.dataset.deleteConversation;
    const response = await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (!response.ok) return toast('Conversation could not be deleted.', 'error');
    if (state.activeConversationId === id) newChat();
    await loadConversations();
    return;
  }
  const card = event.target.closest('[data-conversation]');
  if (card) openConversation(card.dataset.conversation);
});

elements.chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const question = elements.questionInput.value.trim();
  if (!question) return;
  elements.questionInput.value = '';
  elements.questionInput.style.height = 'auto';
  askQuestion(question);
});
elements.questionInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); elements.chatForm.requestSubmit(); }
});
elements.questionInput.addEventListener('input', () => {
  elements.questionInput.style.height = 'auto';
  elements.questionInput.style.height = `${elements.questionInput.scrollHeight}px`;
});

document.querySelectorAll('[data-question]').forEach((button) => button.addEventListener('click', () => askQuestion(button.dataset.question)));
document.querySelector('#newChatButton').addEventListener('click', newChat);
document.querySelector('#sidebarNewChat').addEventListener('click', newChat);
document.querySelector('#activityButton').addEventListener('click', openActivity);
document.querySelector('#activityClose').addEventListener('click', closeActivity);
document.querySelector('#drawerBackdrop').addEventListener('click', closeActivity);
document.querySelector('#refreshActivity').addEventListener('click', loadActivity);
document.querySelector('#menuButton').addEventListener('click', () => elements.sidebar.classList.add('open'));
document.querySelector('#sidebarClose').addEventListener('click', () => elements.sidebar.classList.remove('open'));
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeActivity(); });

Promise.all([loadDocuments(), loadConversations(), checkHealth(), loadActivity()]);

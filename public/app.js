const elements = {
  appShell: document.querySelector('#appShell'),
  authGate: document.querySelector('#authGate'),
  startupScreen: document.querySelector('#startupScreen'),
  startupCopy: document.querySelector('#startupCopy'),
  startupRetry: document.querySelector('#startupRetry'),
  loginForm: document.querySelector('#loginForm'),
  loginEmail: document.querySelector('#loginEmail'),
  loginPassword: document.querySelector('#loginPassword'),
  loginButton: document.querySelector('#loginButton'),
  loginError: document.querySelector('#loginError'),
  currentUser: document.querySelector('#currentUser'),
  logoutButton: document.querySelector('#logoutButton'),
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
  adminRefresh: document.querySelector('#refreshActivity'),
  drawerBackdrop: document.querySelector('#drawerBackdrop'),
  imageViewer: document.querySelector('#imageViewer'),
  imageViewerImage: document.querySelector('#imageViewerImage'),
  imageViewerTitle: document.querySelector('#imageViewerTitle'),
  imageViewerMeta: document.querySelector('#imageViewerMeta'),
  toastStack: document.querySelector('#toastStack'),
  userCreateForm: document.querySelector('#userCreateForm'),
  userList: document.querySelector('#userList'),
  qualityReviewList: document.querySelector('#qualityReviewList'),
  evalCaseList: document.querySelector('#evalCaseList'),
  evalRunList: document.querySelector('#evalRunList'),
};

const state = {
  user: null,
  documents: [],
  conversations: [],
  users: [],
  activeConversationId: null,
  busy: false,
  pollTimer: null,
  adminSection: 'overview',
  adminLoaded: new Set(),
};

const numberFormatter = new Intl.NumberFormat();
let mermaidPromise;
let diagramSequence = 0;

function isAdmin() {
  return state.user?.role === 'admin';
}

function showStartup(message = 'Checking your secure session…', error = false) {
  elements.appShell.hidden = true;
  elements.authGate.hidden = true;
  elements.startupScreen.hidden = false;
  elements.startupCopy.textContent = message;
  elements.startupRetry.hidden = !error;
  elements.startupScreen.querySelector('.startup-card').classList.toggle('error', error);
}

function showLogin(message = '') {
  clearTimeout(state.pollTimer);
  state.user = null;
  state.documents = [];
  state.conversations = [];
  state.activeConversationId = null;
  state.adminLoaded.clear();
  elements.appShell.hidden = true;
  elements.startupScreen.hidden = true;
  elements.authGate.hidden = false;
  elements.activityDrawer.classList.remove('open');
  elements.activityDrawer.setAttribute('aria-hidden', 'true');
  elements.drawerBackdrop.hidden = true;
  elements.imageViewer.hidden = true;
  elements.imageViewerImage.removeAttribute('src');
  document.body.style.overflow = '';
  elements.loginError.hidden = !message;
  elements.loginError.textContent = message;
  elements.loginPassword.value = '';
  setTimeout(() => elements.loginEmail.focus(), 0);
}

async function apiFetch(input, init) {
  const response = await fetch(input, init);
  if (response.status === 401) {
    showLogin('Your session expired. Sign in again.');
    throw new Error('Authentication required.');
  }
  return response;
}

async function enterApplication(user) {
  state.user = user;
  state.adminLoaded.clear();
  showStartup('Loading your workspace…');
  elements.authGate.hidden = true;
  elements.currentUser.textContent = `${user.email} · ${user.role}`;
  elements.uploadZone.hidden = !isAdmin();
  document.querySelector('#activityButton').hidden = !isAdmin();
  await Promise.all([
    loadDocuments(),
    loadConversations(),
    checkHealth(),
  ]);
  elements.startupScreen.hidden = true;
  elements.appShell.hidden = false;
}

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

function fencedBlockMarkup(language, source) {
  const normalizedLanguage = String(language || '').trim().toLowerCase();
  if (normalizedLanguage === 'mermaid') {
    return `
      <figure class="diagram-card" data-mermaid-diagram>
        <figcaption>
          <div class="diagram-title"><strong>Diagram</strong><span>Mermaid</span></div>
          <div class="diagram-actions" aria-label="Diagram controls">
            <button type="button" data-diagram-action="zoom-out" title="Zoom out" aria-label="Zoom out" disabled>
              <svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>
            </button>
            <button type="button" class="diagram-zoom" data-diagram-action="reset" title="Reset zoom" aria-label="Reset diagram zoom" disabled>100%</button>
            <button type="button" data-diagram-action="zoom-in" title="Zoom in" aria-label="Zoom in" disabled>
              <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
            </button>
            <button type="button" data-diagram-action="download" title="Download SVG" aria-label="Download diagram as SVG" disabled>
              <svg viewBox="0 0 24 24"><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14"/></svg>
            </button>
          </div>
        </figcaption>
        <div class="diagram-canvas">
          <pre class="mermaid-source">${escapeHtml(source)}</pre>
          <div class="diagram-status">Rendering diagram…</div>
        </div>
      </figure>`;
  }
  const languageClass = normalizedLanguage
    ? ` class="language-${escapeHtml(normalizedLanguage.replace(/[^a-z0-9_-]/g, ''))}"`
    : '';
  return `<pre class="code-block"><code${languageClass}>${escapeHtml(source)}</code></pre>`;
}

function renderMarkdown(value) {
  const lines = String(value).split('\n');
  let html = '';
  let listType = null;
  let fence = null;
  const closeList = () => {
    if (listType) html += `</${listType}>`;
    listType = null;
  };
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*```\s*([\w-]*)\s*$/);
    if (fenceMatch) {
      closeList();
      if (fence) {
        html += fencedBlockMarkup(fence.language, fence.lines.join('\n'));
        fence = null;
      } else {
        fence = { language: fenceMatch[1], lines: [] };
      }
      continue;
    }
    if (fence) {
      fence.lines.push(line);
      continue;
    }
    const heading = line.match(/^\s*(#{1,3})\s+(.+)/);
    const listMatch = line.match(/^\s*[-*]\s+(.+)/);
    const orderedMatch = line.match(/^\s*\d+[.)]\s+(.+)/);
    if (heading) {
      closeList();
      const level = Math.min(3, heading[1].length + 1);
      html += `<h${level}>${inlineMarkdown(heading[2])}</h${level}>`;
      continue;
    }
    if (listMatch) {
      if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
      html += `<li>${inlineMarkdown(listMatch[1])}</li>`;
    } else if (orderedMatch) {
      if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
      html += `<li>${inlineMarkdown(orderedMatch[1])}</li>`;
    } else {
      closeList();
      if (line.trim()) html += `<p>${inlineMarkdown(line)}</p>`;
    }
  }
  closeList();
  if (fence) html += fencedBlockMarkup(fence.language, fence.lines.join('\n'));
  return html;
}

async function getMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('/vendor/mermaid/mermaid.esm.min.mjs')
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
          flowchart: { htmlLabels: false, useMaxWidth: true },
          themeVariables: {
            primaryColor: '#eeebff',
            primaryTextColor: '#172033',
            primaryBorderColor: '#7162e5',
            lineColor: '#69738a',
            secondaryColor: '#f6f7fb',
            tertiaryColor: '#ffffff',
          },
        });
        return mermaid;
      })
      .catch((error) => {
        mermaidPromise = null;
        throw error;
      });
  }
  return mermaidPromise;
}

function showDiagramError(diagram, error) {
  diagram.dataset.mermaidState = 'error';
  diagram.classList.add('error');
  const status = diagram.querySelector('.diagram-status');
  status.textContent = `Could not render this diagram: ${error?.message || 'invalid Mermaid syntax'}`;
}

function setDiagramZoom(diagram, requestedScale) {
  const svg = diagram.querySelector('.diagram-canvas > svg');
  if (!svg) return;
  const scale = Math.min(2.5, Math.max(0.75, Number(requestedScale) || 1));
  diagram.dataset.diagramZoom = String(scale);
  svg.style.setProperty('width', `${scale * 100}%`, 'important');
  svg.style.setProperty('max-width', 'none', 'important');
  svg.style.setProperty('min-width', `${520 * scale}px`);
  const zoomLabel = diagram.querySelector('.diagram-zoom');
  if (zoomLabel) zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  const zoomOut = diagram.querySelector('[data-diagram-action="zoom-out"]');
  const zoomIn = diagram.querySelector('[data-diagram-action="zoom-in"]');
  if (zoomOut) zoomOut.disabled = scale <= 0.75;
  if (zoomIn) zoomIn.disabled = scale >= 2.5;
}

function downloadDiagram(diagram) {
  const svg = diagram.querySelector('.diagram-canvas > svg');
  if (!svg) return;
  const exportedSvg = svg.cloneNode(true);
  exportedSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  exportedSvg.removeAttribute('style');
  const viewBox = exportedSvg.getAttribute('viewBox')?.trim().split(/\s+/).map(Number);
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) {
    exportedSvg.setAttribute('width', String(Math.ceil(viewBox[2])));
    exportedSvg.setAttribute('height', String(Math.ceil(viewBox[3])));
  }
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(exportedSvg)}`;
  const url = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `citecanvas-diagram-${new Date().toISOString().replace(/[:.]/g, '-')}.svg`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function renderMermaidDiagrams(root) {
  const diagrams = [...root.querySelectorAll('[data-mermaid-diagram]:not([data-mermaid-state])')];
  if (!diagrams.length) return;

  diagrams.forEach((diagram) => { diagram.dataset.mermaidState = 'loading'; });
  let mermaid;
  try {
    mermaid = await getMermaid();
  } catch (error) {
    diagrams.forEach((diagram) => showDiagramError(diagram, error));
    return;
  }

  for (const diagram of diagrams) {
    if (!diagram.isConnected) continue;
    const source = diagram.querySelector('.mermaid-source')?.textContent.trim();
    if (!source) {
      showDiagramError(diagram, new Error('the Mermaid block is empty'));
      continue;
    }
    try {
      const { svg, bindFunctions } = await mermaid.render(`citecanvas-diagram-${++diagramSequence}`, source);
      if (!diagram.isConnected) continue;
      const canvas = diagram.querySelector('.diagram-canvas');
      canvas.innerHTML = svg;
      bindFunctions?.(canvas);
      diagram.dataset.mermaidState = 'rendered';
      diagram.querySelectorAll('[data-diagram-action]').forEach((button) => { button.disabled = false; });
      setDiagramZoom(diagram, 1);
    } catch (error) {
      showDiagramError(diagram, error);
    }
  }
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
  if (doc.status === 'ready') {
    const images = Number(doc.image_count) > 0 ? ` · ${doc.image_count} visuals` : '';
    return `${doc.page_count} pages · ${doc.chunk_count} sections${images}`;
  }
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
      ${isAdmin() ? `<button class="delete-doc" data-delete-document="${doc.id}" aria-label="Delete ${escapeHtml(doc.original_name)}">
        <svg viewBox="0 0 24 24"><path d="M4 7h16m-10 4v6m4-6v6M9 7l1-3h4l1 3m-9 0 1 14h10l1-14"/></svg>
      </button>` : '<span></span>'}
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
      <div class="history-content">
        <strong class="history-title">${escapeHtml(chat.title)}</strong>
        <div class="history-meta">
          <span>${chat.message_count} ${Number(chat.message_count) === 1 ? 'message' : 'messages'}</span>
          <time datetime="${escapeHtml(chat.updated_at)}">${relativeTime(chat.updated_at)}</time>
        </div>
      </div>
      <button class="delete-history" data-delete-conversation="${chat.id}" aria-label="Delete conversation">
        <svg viewBox="0 0 24 24"><path d="M4 7h16m-10 4v6m4-6v6M9 7l1-3h4l1 3m-9 0 1 14h10l1-14"/></svg>
      </button>
    </article>
  `).join('');
}

async function loadDocuments() {
  try {
    const response = await apiFetch('/api/documents');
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
    const response = await apiFetch('/api/conversations');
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
    elements.statusCopy.textContent = health.openaiConfigured
      ? 'Postgres connected · OpenAI configured'
      : 'Postgres connected · add OPENAI_API_KEY';
  } catch {
    elements.apiStatus.className = 'status-dot error';
    elements.statusTitle.textContent = 'Service unavailable';
    elements.statusCopy.textContent = 'Open Activity for details';
  }
}

async function uploadFile(file) {
  if (!file) return;
  if (!isAdmin()) return toast('Administrator access is required to upload documents.', 'error');
  if (!file.name.toLowerCase().endsWith('.pdf')) return toast('Please choose a PDF file.', 'error');
  elements.uploadProgress.hidden = false;
  elements.fileInput.disabled = true;
  const body = new FormData();
  body.append('file', file);
  try {
    const response = await apiFetch('/api/documents', { method: 'POST', body });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Upload failed.');
    toast(data.duplicate
      ? 'This exact PDF is already indexed.'
      : data.reindexed
        ? `${file.name} is being upgraded with visual search.`
        : `${file.name} is being indexed.`);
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

function feedbackMarkup(messageId, feedback = {}) {
  if (!messageId) return '';
  const rating = Number(feedback.feedback_rating ?? feedback.rating ?? 0);
  return `
    <section class="message-feedback" data-message-feedback="${messageId}">
      <div class="feedback-actions">
        <span>${rating ? 'Feedback saved' : 'Was this helpful?'}</span>
        <button type="button" class="${rating === 1 ? 'active' : ''}" data-feedback-rating="1" aria-label="Helpful answer" title="Helpful">✓</button>
        <button type="button" class="${rating === -1 ? 'active negative' : ''}" data-feedback-rating="-1" aria-label="Answer needs improvement" title="Needs improvement">×</button>
      </div>
      <form class="feedback-detail" hidden>
        <label>What should improve?
          <select name="reason">
            <option value="incorrect">Incorrect answer</option>
            <option value="incomplete">Incomplete answer</option>
            <option value="wrong_source">Wrong source or page</option>
            <option value="misunderstood">Misunderstood the question</option>
            <option value="wrong_language">Wrong language</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label>Optional detail
          <textarea name="comment" maxlength="1500" rows="2" placeholder="Tell the administrator what was missing…"></textarea>
        </label>
        <div><button type="button" data-feedback-cancel>Cancel</button><button type="submit">Send feedback</button></div>
      </form>
    </section>`;
}

function sourceMarkup(sources = []) {
  if (!sources.length) return '';
  return `<div class="source-strip"><span class="source-label">Sources</span>${sources.map((source) => (
    source.imageUrl
      ? `<button type="button" class="source-chip visual-source" data-view-image="${escapeHtml(source.imageUrl)}" data-image-name="${escapeHtml(source.name)}" data-image-page="${source.page}" title="${escapeHtml(source.excerpt)}">[${source.number}] ${escapeHtml(source.name)} · p. ${source.page}</button>`
      : `<span class="source-chip" title="${escapeHtml(source.excerpt)}">[${source.number}] ${escapeHtml(source.name)} · p. ${source.page}</span>`
  )).join('')}</div>`;
}

function visualGalleryMarkup(sources = []) {
  const allVisuals = sources.filter((source, index, all) => (
    source.imageUrl && all.findIndex((item) => item.imageUrl === source.imageUrl) === index
  ));
  const visuals = allVisuals.slice(0, 3);
  if (!visuals.length) return '';
  return `
    <section class="visual-evidence" aria-label="Visual evidence">
      <header class="visual-evidence-head">
        <div>
          <svg viewBox="0 0 24 24"><path d="M4 5h16v14H4zM4 15l4-4 3 3 2-2 7 7M15 9h.01"/></svg>
          <strong>Visual evidence</strong>
        </div>
        <span>${visuals.length}${allVisuals.length > visuals.length ? ` of ${allVisuals.length}` : ''} ${allVisuals.length === 1 ? 'page' : 'pages'}</span>
      </header>
      <div class="visual-grid">
        ${visuals.map((source) => `
          <button type="button" class="visual-card group" data-view-image="${escapeHtml(source.imageUrl)}" data-image-name="${escapeHtml(source.name)}" data-image-page="${source.page}">
            <span class="visual-card-toolbar"><span>Source [${source.number}]</span><svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></span>
            <img src="${escapeHtml(source.imageUrl)}" alt="${escapeHtml(source.name)}, page ${source.page}" loading="lazy">
            <footer><span>${escapeHtml(source.name)}</span><small>Page ${source.page}</small></footer>
          </button>
        `).join('')}
      </div>
    </section>`;
}

function addMessage(role, content = '', options = {}) {
  elements.welcome.hidden = true;
  const node = document.createElement('article');
  node.className = `message ${role}`;
  const body = content
    ? `${renderMarkdown(content)}${visualGalleryMarkup(options.sources)}${sourceMarkup(options.sources)}${usageMarkup(options, options.latency_ms)}`
    : '<div class="thinking"><i></i><i></i><i></i></div>';
  node.innerHTML = role === 'user'
    ? `<div class="message-body">${body}</div><div class="message-avatar">You</div>`
    : `<div class="message-body">${body}</div>${content ? feedbackMarkup(options.id, options) : ''}`;
  elements.messages.append(node);
  if (role === 'assistant' && content) void renderMermaidDiagrams(node);
  elements.conversation.scrollTop = elements.conversation.scrollHeight;
  return node;
}

function newChat() {
  state.activeConversationId = null;
  elements.conversationTitle.textContent = 'Ask CiteCanvas';
  elements.messages.innerHTML = '';
  elements.welcome.hidden = false;
  renderConversations();
  elements.questionInput.focus();
}

async function openConversation(id) {
  if (state.busy) return;
  try {
    const response = await apiFetch(`/api/conversations/${id}`);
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
  let assistantMessageId = null;
  try {
    const response = await apiFetch('/api/chat', {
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
        if (message.event === 'done') assistantMessageId = message.data.messageId;
        if (message.event === 'delta') {
          answer += message.data.text;
          bodyNode.innerHTML = renderMarkdown(answer);
          elements.conversation.scrollTop = elements.conversation.scrollHeight;
        }
        if (message.event === 'error') throw new Error(message.data.error);
      }
    }
    bodyNode.innerHTML = `${renderMarkdown(answer)}${visualGalleryMarkup(sources)}${sourceMarkup(sources)}${usageMarkup(usage, usage.latencyMs)}`;
    if (assistantMessageId) {
      assistant.dataset.messageId = assistantMessageId;
      assistant.insertAdjacentHTML('beforeend', feedbackMarkup(assistantMessageId));
    }
    await renderMermaidDiagrams(bodyNode);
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

async function submitAnswerFeedback(widget, payload) {
  const messageId = widget.dataset.messageFeedback;
  const response = await apiFetch(`/api/messages/${messageId}/feedback`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Feedback could not be saved.');
  widget.outerHTML = feedbackMarkup(messageId, data.feedback);
  toast(payload.rating === 1
    ? 'Thanks—this answer was marked helpful.'
    : 'Thanks—the answer was sent for administrator review.');
}

function renderUsage(usage) {
  const totals = usage.totals || {};
  document.querySelector('#usageTotal').textContent = numberFormatter.format(totals.total_tokens || 0);
  document.querySelector('#usageRequests').textContent = numberFormatter.format(totals.requests || 0);
  document.querySelector('#usageInput').textContent = numberFormatter.format(totals.input_tokens || 0);
  document.querySelector('#usageOutput').textContent = numberFormatter.format(totals.output_tokens || 0);
  document.querySelector('#usageCached').textContent = `${numberFormatter.format(totals.cached_tokens || 0)} cached`;
  document.querySelector('#usageLatency').textContent = `${numberFormatter.format(totals.average_duration_ms || 0)} ms average`;
  const promptCached = Number(totals.cached_tokens) || 0;
  const inputTokens = Number(totals.input_tokens) || 0;
  const answerCache = usage.cache?.answer || {};
  const embeddingCache = usage.cache?.embedding || {};
  document.querySelector('#promptCacheRate').textContent = `${inputTokens ? Math.round(promptCached / inputTokens * 100) : 0}%`;
  document.querySelector('#promptCacheTokens').textContent = `${numberFormatter.format(promptCached)} tokens reused`;
  document.querySelector('#answerCacheRate').textContent = `${Math.round(Number(answerCache.hitRate || 0) * 100)}%`;
  document.querySelector('#answerCacheHits').textContent = `${numberFormatter.format(answerCache.hits || 0)} hits`;
  document.querySelector('#embeddingCacheRate').textContent = `${Math.round(Number(embeddingCache.hitRate || 0) * 100)}%`;
  document.querySelector('#embeddingCacheHits').textContent = `${numberFormatter.format(embeddingCache.hits || 0)} hits`;
  document.querySelector('#cacheTokensSaved').textContent = numberFormatter.format(usage.cache?.savedTokens || 0);

  const maxTokens = Math.max(1, ...usage.byKind.map((item) => Number(item.total_tokens)));
  document.querySelector('#modelUsage').innerHTML = usage.byKind.length ? usage.byKind.map((item) => `
    <article class="model-row">
      <div><strong>${escapeHtml(item.model)}</strong><span>${item.kind} · ${numberFormatter.format(item.total_tokens)} tokens</span></div>
      <div class="model-bar"><i style="width:${Math.max(3, Number(item.total_tokens) / maxTokens * 100)}%"></i></div>
    </article>
  `).join('') : '<div class="empty-docs">Usage appears after the first indexed document or answer.</div>';
}

function renderLogs(logs) {
  document.querySelector('#logList').innerHTML = logs.length ? logs.map((entry) => `
    <article class="log-entry">
      <i class="log-level ${entry.level}"></i>
      <div><strong>${escapeHtml(entry.message)}</strong><span>${escapeHtml(entry.event_type)} · ${relativeTime(entry.created_at)}</span></div>
    </article>
  `).join('') : '<div class="empty-docs">No application events yet.</div>';
}

function renderQuality(quality) {
  const summary = quality.summary || {};
  document.querySelector('#qualitySatisfaction').textContent = `${Number(summary.satisfaction_percent || 0).toFixed(1)}%`;
  document.querySelector('#qualityHelpful').textContent = numberFormatter.format(summary.helpful || 0);
  document.querySelector('#qualityPending').textContent = numberFormatter.format(summary.pending || 0);
  document.querySelector('#qualityEvalCases').textContent = numberFormatter.format(summary.eval_cases || 0);

  elements.qualityReviewList.innerHTML = quality.feedback.length ? quality.feedback.map((item) => `
    <article class="quality-review-card" data-quality-feedback="${item.id}">
      <header><span>${escapeHtml(item.reason.replaceAll('_', ' '))}</span><small>${relativeTime(item.created_at)}</small></header>
      <strong>${escapeHtml(item.question || 'Question unavailable')}</strong>
      ${item.comment ? `<p class="quality-comment">${escapeHtml(item.comment)}</p>` : ''}
      <details><summary>Current answer</summary><p>${escapeHtml(item.answer)}</p></details>
      <label>Correct expected answer
        <textarea rows="4" maxlength="12000" data-quality-correction placeholder="Write the answer this question should receive…"></textarea>
      </label>
      <label>Reviewer notes
        <input maxlength="2000" data-quality-notes placeholder="Why this example is useful">
      </label>
      <footer>
        <button type="button" data-quality-action="dismiss">Dismiss</button>
        <button type="button" class="primary" data-quality-action="promote">Add to evaluations</button>
      </footer>
    </article>
  `).join('') : '<div class="empty-docs">No answers need review.</div>';

  elements.evalCaseList.innerHTML = quality.evalCases.length ? quality.evalCases.map((item) => `
    <article class="eval-case-row">
      <strong>${escapeHtml(item.question)}</strong>
      <span>${escapeHtml(item.language)} · ${relativeTime(item.created_at)}</span>
    </article>
  `).join('') : '<div class="empty-docs">Approved feedback will become evaluation cases.</div>';

  elements.evalRunList.innerHTML = quality.evalRuns.length ? quality.evalRuns.map((item) => `
    <article class="eval-run-row">
      <div><strong>${Math.round(Number(item.pass_rate) * 100)}% pass</strong><span>${escapeHtml(item.mode)} · ${item.passed_count}/${item.case_count} cases</span></div>
      <small>${relativeTime(item.created_at)}</small>
    </article>
  `).join('') : '<div class="empty-docs">Run <code>npm run eval</code> after approving cases.</div>';
}

function renderUsers() {
  elements.userList.innerHTML = state.users.length ? state.users.map((user) => `
    <article class="user-row ${user.active ? '' : 'inactive'}">
      <div>
        <strong>${escapeHtml(user.email)}</strong>
        <span>${escapeHtml(user.role)} · ${user.active ? 'active' : 'disabled'}${user.lastLoginAt ? ` · last login ${relativeTime(user.lastLoginAt)}` : ''}</span>
      </div>
      ${user.id === state.user.id
        ? '<small>You</small>'
        : `<button type="button" data-user-active="${user.id}" data-active="${user.active ? 'false' : 'true'}">${user.active ? 'Disable' : 'Enable'}</button>`}
    </article>
  `).join('') : '<div class="empty-docs">No authorized users.</div>';
}

async function loadUsers() {
  if (!isAdmin()) return;
  const response = await apiFetch('/api/admin/users');
  if (!response.ok) throw new Error('Authorized users could not be loaded.');
  state.users = (await response.json()).users;
  renderUsers();
}

function setAdminSection(section) {
  const safeSection = ['overview', 'quality', 'users', 'logs'].includes(section)
    ? section
    : 'overview';
  state.adminSection = safeSection;
  document.querySelectorAll('[data-admin-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.adminTab === safeSection);
  });
  document.querySelectorAll('[data-admin-panel]').forEach((panel) => {
    panel.classList.toggle('active', panel.dataset.adminPanel === safeSection);
  });
  return safeSection;
}

function adminPanel(section) {
  return document.querySelector(`[data-admin-panel="${section}"]`);
}

async function fetchAdminJson(url, fallbackMessage) {
  const response = await apiFetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || fallbackMessage);
  return data;
}

async function loadAdminSection(section = state.adminSection, force = false) {
  if (!isAdmin()) return;
  const safeSection = setAdminSection(section);
  if (!force && state.adminLoaded.has(safeSection)) return;
  const panel = adminPanel(safeSection);
  const errorNode = panel.querySelector('[data-admin-error]');
  panel.setAttribute('aria-busy', 'true');
  errorNode.hidden = true;
  if (state.adminSection === safeSection) elements.adminRefresh.disabled = true;
  try {
    if (safeSection === 'overview') {
      renderUsage(await fetchAdminJson('/api/usage?days=30', 'Usage data could not be loaded.'));
    }
    if (safeSection === 'quality') {
      renderQuality(await fetchAdminJson('/api/admin/quality?limit=30', 'Quality data could not be loaded.'));
    }
    if (safeSection === 'users') {
      await loadUsers();
    }
    if (safeSection === 'logs') {
      const data = await fetchAdminJson('/api/logs?limit=80', 'Application logs could not be loaded.');
      renderLogs(data.logs || []);
    }
    state.adminLoaded.add(safeSection);
  } catch (error) {
    errorNode.textContent = error.message;
    errorNode.hidden = false;
    if (elements.activityDrawer.classList.contains('open') && state.user) {
      toast(error.message, 'error');
    }
  } finally {
    panel.removeAttribute('aria-busy');
    if (state.adminSection === safeSection) elements.adminRefresh.disabled = false;
  }
}

function loadActivity() {
  if (!isAdmin()) return Promise.resolve();
  ['overview', 'quality', 'users', 'logs'].forEach((section) => state.adminLoaded.delete(section));
  if (!elements.activityDrawer.classList.contains('open')) return Promise.resolve();
  return loadAdminSection(state.adminSection, true);
}

function openActivity() {
  if (!isAdmin()) return;
  elements.activityDrawer.classList.add('open');
  elements.activityDrawer.setAttribute('aria-hidden', 'false');
  elements.drawerBackdrop.hidden = false;
  loadAdminSection(state.adminSection);
}

function closeActivity() {
  elements.activityDrawer.classList.remove('open');
  elements.activityDrawer.setAttribute('aria-hidden', 'true');
  elements.drawerBackdrop.hidden = true;
}

function openImageViewer({ url, name, page }) {
  elements.imageViewerImage.src = url;
  elements.imageViewerTitle.textContent = name || 'Document visual';
  elements.imageViewerMeta.textContent = page ? `PDF page ${page}` : 'PDF source';
  elements.imageViewer.hidden = false;
  document.body.style.overflow = 'hidden';
  document.querySelector('#imageViewerClose').focus();
}

function closeImageViewer() {
  if (elements.imageViewer.hidden) return;
  elements.imageViewer.hidden = true;
  elements.imageViewerImage.removeAttribute('src');
  document.body.style.overflow = '';
}

document.querySelectorAll('[data-sidebar-tab]').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('[data-sidebar-tab]').forEach((tab) => tab.classList.toggle('active', tab === button));
  document.querySelectorAll('[data-sidebar-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.sidebarPanel === button.dataset.sidebarTab));
}));

document.querySelectorAll('[data-admin-tab]').forEach((button) => button.addEventListener('click', () => {
  const section = setAdminSection(button.dataset.adminTab);
  loadAdminSection(section);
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
  if (!isAdmin()) return toast('Administrator access is required.', 'error');
  const doc = state.documents.find((item) => item.id === button.dataset.deleteDocument);
  if (!window.confirm(`Remove “${doc?.original_name || 'this document'}” and all indexed knowledge?`)) return;
  const response = await apiFetch(`/api/documents/${button.dataset.deleteDocument}`, { method: 'DELETE' });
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
    const response = await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (!response.ok) return toast('Conversation could not be deleted.', 'error');
    if (state.activeConversationId === id) newChat();
    await loadConversations();
    return;
  }
  const card = event.target.closest('[data-conversation]');
  if (card) openConversation(card.dataset.conversation);
});

elements.messages.addEventListener('click', async (event) => {
  const feedbackButton = event.target.closest('[data-feedback-rating]');
  if (feedbackButton) {
    const widget = feedbackButton.closest('[data-message-feedback]');
    const rating = Number(feedbackButton.dataset.feedbackRating);
    if (rating === -1) {
      widget.querySelector('.feedback-detail').hidden = false;
      widget.querySelector('select').focus();
      return;
    }
    try {
      await submitAnswerFeedback(widget, { rating: 1, reason: 'helpful' });
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
  const feedbackCancel = event.target.closest('[data-feedback-cancel]');
  if (feedbackCancel) {
    feedbackCancel.closest('.feedback-detail').hidden = true;
    return;
  }
  const diagramControl = event.target.closest('[data-diagram-action]');
  if (diagramControl) {
    const diagram = diagramControl.closest('[data-mermaid-diagram]');
    if (!diagram || diagramControl.disabled) return;
    const currentScale = Number(diagram.dataset.diagramZoom) || 1;
    const action = diagramControl.dataset.diagramAction;
    if (action === 'zoom-out') setDiagramZoom(diagram, currentScale - 0.25);
    if (action === 'zoom-in') setDiagramZoom(diagram, currentScale + 0.25);
    if (action === 'reset') setDiagramZoom(diagram, 1);
    if (action === 'download') downloadDiagram(diagram);
    return;
  }
  const target = event.target.closest('[data-view-image]');
  if (!target) return;
  openImageViewer({
    url: target.dataset.viewImage,
    name: target.dataset.imageName,
    page: target.dataset.imagePage,
  });
});

elements.messages.addEventListener('submit', async (event) => {
  const form = event.target.closest('.feedback-detail');
  if (!form) return;
  event.preventDefault();
  const widget = form.closest('[data-message-feedback]');
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await submitAnswerFeedback(widget, {
      rating: -1,
      reason: form.elements.reason.value,
      comment: form.elements.comment.value,
    });
  } catch (error) {
    submit.disabled = false;
    toast(error.message, 'error');
  }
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

document.querySelector('#newChatButton').addEventListener('click', newChat);
document.querySelector('#sidebarNewChat').addEventListener('click', newChat);
document.querySelector('#activityButton').addEventListener('click', openActivity);
document.querySelector('#activityClose').addEventListener('click', closeActivity);
document.querySelector('#drawerBackdrop').addEventListener('click', closeActivity);
document.querySelector('#imageViewerClose').addEventListener('click', closeImageViewer);
elements.imageViewer.addEventListener('click', (event) => { if (event.target === elements.imageViewer) closeImageViewer(); });
elements.adminRefresh.addEventListener('click', () => loadAdminSection(state.adminSection, true));
document.querySelector('#menuButton').addEventListener('click', () => elements.sidebar.classList.add('open'));
document.querySelector('#sidebarClose').addEventListener('click', () => elements.sidebar.classList.remove('open'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closeActivity(); closeImageViewer(); }
});

elements.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  elements.loginButton.disabled = true;
  elements.loginError.hidden = true;
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: elements.loginEmail.value.trim(),
        password: elements.loginPassword.value,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Sign-in failed.');
    await enterApplication(data.user);
  } catch (error) {
    elements.loginError.textContent = error.message;
    elements.loginError.hidden = false;
  } finally {
    elements.loginButton.disabled = false;
  }
});

elements.logoutButton.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } finally {
    showLogin();
  }
});

elements.userCreateForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const response = await apiFetch('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.querySelector('#newUserEmail').value.trim(),
        password: document.querySelector('#newUserPassword').value,
        role: document.querySelector('#newUserRole').value,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'User could not be created.');
    elements.userCreateForm.reset();
    toast(`${data.user.email} can now sign in.`);
    await loadUsers();
  } catch (error) {
    toast(error.message, 'error');
  }
});

elements.userList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-user-active]');
  if (!button) return;
  try {
    const active = button.dataset.active === 'true';
    const response = await apiFetch(`/api/admin/users/${button.dataset.userActive}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'User could not be updated.');
    toast(`${data.user.email} is now ${data.user.active ? 'active' : 'disabled'}.`);
    return loadUsers();
  } catch (error) {
    return toast(error.message, 'error');
  }
});

elements.qualityReviewList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-quality-action]');
  if (!button) return;
  const card = button.closest('[data-quality-feedback]');
  const action = button.dataset.qualityAction;
  const correctedAnswer = card.querySelector('[data-quality-correction]').value.trim();
  const reviewerNotes = card.querySelector('[data-quality-notes]').value.trim();
  if (action === 'promote' && correctedAnswer.length < 10) {
    return toast('Enter the corrected expected answer before adding this case.', 'error');
  }
  card.querySelectorAll('button').forEach((item) => { item.disabled = true; });
  try {
    const response = await apiFetch(`/api/admin/feedback/${card.dataset.qualityFeedback}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, correctedAnswer, reviewerNotes }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Feedback could not be reviewed.');
    toast(action === 'promote'
      ? 'Evaluation case created from the reviewed answer.'
      : 'Feedback dismissed.');
    return loadActivity();
  } catch (error) {
    card.querySelectorAll('button').forEach((item) => { item.disabled = false; });
    return toast(error.message, 'error');
  }
});

async function initializeAuthentication() {
  showStartup();
  try {
    const response = await fetch('/api/auth/me', { headers: { Accept: 'application/json' } });
    if (response.status === 401) return showLogin();
    if (!response.ok) throw new Error('The application services are not ready yet.');
    const { user } = await response.json();
    return enterApplication(user);
  } catch {
    return showStartup(
      'CiteCanvas could not verify your session. Check the application service and try again.',
      true,
    );
  }
}

elements.startupRetry.addEventListener('click', initializeAuthentication);
initializeAuthentication();

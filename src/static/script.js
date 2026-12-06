/* ── State ── */
let state = {
  notes: [],
  tags: [],
  folders: [],
  selectedId: null,
  activeTag: '',
  activeFolder: '',
  searchQuery: '',
};

let saveTimer = null;
let isSaving = false;
let currentNoteContent = { tags: [], content: '', title: '', folder: '', type: 'note' };
let ignoreNextNoteSelect = false;

/* ── API ── */
const api = {
  notes: {
    list: (params = {}) => {
      const qs = new URLSearchParams();
      if (params.q) qs.set('q', params.q);
      if (params.tag) qs.set('tag', params.tag);
      const q = qs.toString();
      return fetch('/api/notes' + (q ? '?' + q : '')).then(r => r.json());
    },
    get: (id) => fetch('/api/notes/' + encodeURIComponent(id)).then(r => {
      if (!r.ok) throw new Error('Not found');
      return r.json();
    }),
    create: (data) => fetch('/api/notes', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)
    }).then(r => r.json()),
    update: (id, data) => fetch('/api/notes/' + encodeURIComponent(id), {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)
    }).then(r => r.json()),
    delete: (id) => fetch('/api/notes/' + encodeURIComponent(id), {
      method: 'DELETE'
    }).then(r => r.json()),
    uploadAsset: (id, file) => {
      const fd = new FormData();
      fd.append('file', file);
      return fetch('/api/notes/' + encodeURIComponent(id) + '/assets', {
        method: 'POST',
        body: fd
      }).then(async r => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || 'Upload failed');
        return data;
      });
    },
  },
  tags: {
    list: () => fetch('/api/tags').then(r => r.json()),
    delete: (tag) => fetch('/api/tags/' + encodeURIComponent(tag), {
      method: 'DELETE'
    }).then(r => r.json()),
  },
  folders: {
    list: () => fetch('/api/folders').then(r => r.json()),
    create: (name) => fetch('/api/folders', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name})
    }).then(r => r.json()),
    delete: (name) => fetch('/api/folders/' + encodeURIComponent(name), {
      method: 'DELETE'
    }).then(r => r.json()),
  }
};

/* ── DOM refs ── */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

const noteList = $('#note-list');
const tagList = $('#tag-list');
const folderList = $('#folder-list');
const editorEmpty = $('#editor-empty');
const editorContent = $('#editor-content');
const noteTitle = $('#note-title');
const tagPills = $('#tag-pills');
const tagInput = $('#tag-input');
const tagSuggestions = $('#tag-suggestions');
const noteContent = $('#note-content');
const notePreview = $('#note-preview');
const noteFolder = $('#note-folder');
const saveStatus = $('#save-status');
const searchInput = $('#search-input');
const newNoteBtn = $('#new-note-btn');
const newTodoBtn = $('#new-todo-btn');
const deleteBtn = $('#delete-btn');
const allCount = $('#all-count');
const sidebarAll = document.querySelector('.sidebar-item[data-tag=""]');
const themeBtn = $('#theme-btn');
const themeDropdown = $('#theme-dropdown');
const themeLabel = $('#theme-label');
const themeOptions = $$('.theme-option');
const sidebarFooter = document.querySelector('.sidebar-footer');
const insertImageBtn = $('#insert-image-btn');
const insertImageLinkBtn = $('#insert-image-link-btn');
const imageFileInput = $('#image-file-input');
const todoEditor = $('#todo-editor');
const todoListEl = $('#todo-list');
const addTodoItemBtn = $('#add-todo-item-btn');

/* ── Render Functions ── */

function renderTagList() {
  let html = '';
  for (const t of state.tags) {
    const active = state.activeTag === t.tag ? ' active' : '';
    html += `<div class="tag-item ripple${active}" data-tag="${escapeHtml(t.tag)}">
      <span class="tag-dot"></span><span class="item-label">${escapeHtml(t.tag)}</span>
      <span class="count">${t.count}</span>
      <button class="item-remove" title="Remove tag">&times;</button>
    </div>`;
  }
  tagList.innerHTML = html;

  // highlight sidebar "All Notes"
  sidebarAll.classList.toggle('active', state.activeTag === '' && state.activeFolder === '');
  allCount.textContent = state.notes.length;
}

function renderFolderList() {
  let html = '';
  for (const f of state.folders) {
    const active = state.activeFolder === f.name ? ' active' : '';
    html += `<div class="folder-item ripple${active}" data-folder="${escapeHtml(f.name)}">
      <span class="folder-icon">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
      </span><span class="item-label">${escapeHtml(f.name)}</span>
      <span class="count">${f.count}</span>
      <button class="item-remove" title="Remove folder">&times;</button>
    </div>`;
  }
  if (folderList) folderList.innerHTML = html;
}

let animateNotesNextRender = true;

function renderNoteList() {
  if (state.notes.length === 0) {
    noteList.innerHTML = '<div class="empty-list">No notes yet. Click "+ New Note" or "+ New To-Do" to create one.</div>';
    noteList.classList.remove('animate-list');
    return;
  }
  let html = '';
  for (const n of state.notes) {
    const active = n.id === state.selectedId ? ' active' : '';
    const tagsHtml = n.tags.map(t => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('');
    const date = n.created ? n.created.split(',')[0] : '';
    const folderBadge = n.folder ? `<span class="folder-pill"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg> ${escapeHtml(n.folder)}</span>` : '';
    const typeBadge = `<span class="type-pill ${n.type === 'todo' ? 'is-todo' : 'is-note'}">${n.type === 'todo' ? 'To-Do' : 'Note'}</span>`;
    html += `<div class="note-card ripple${active}" data-id="${escapeHtml(n.id)}">
      <div class="note-card-title">${escapeHtml(n.title)}</div>
      <div class="note-card-preview">${escapeHtml(n.preview || (n.type === 'todo' ? 'Empty to-do list' : 'Empty note'))}</div>
      <div class="note-card-meta">
        ${typeBadge}
        ${n.tags.length ? `<span class="note-card-tags">${tagsHtml}</span>` : ''}
        ${folderBadge}
        <span class="note-card-date">${escapeHtml(date)}</span>
      </div>
    </div>`;
  }
  noteList.innerHTML = html;
  if (animateNotesNextRender) {
    noteList.classList.remove('animate-list');
    // restart animation
    void noteList.offsetWidth;
    noteList.classList.add('animate-list');
    animateNotesNextRender = false;
  }
}

function renderTagPills() {
  tagPills.innerHTML = currentNoteContent.tags.map(t =>
    `<span class="tag-pill">${escapeHtml(t)}<span class="remove-tag" data-tag="${escapeHtml(t)}">&times;</span></span>`
  ).join('');
}

function renderFolderSelector() {
  if (!noteFolder) return;
  const current = currentNoteContent.folder || '';
  let html = '<option value="">No folder</option>';
  for (const f of state.folders) {
    const sel = f.name === current ? ' selected' : '';
    html += `<option value="${escapeHtml(f.name)}"${sel}>${escapeHtml(f.name)}</option>`;
  }
  noteFolder.innerHTML = html;
  noteFolder.value = current;
}

function renderLocalMarkdownPreview(text) {
  // Minimal fallback for unsaved notes; saved notes use server-rendered markdown.
  const raw = text || '';
  if (!raw.trim()) return '<p><em>Nothing to preview.</em></p>';

  // Basic todo rendering for local fallback
  const lines = raw.split(/\r?\n/);
  const todoLines = lines.filter(l => /^\s*-\s*\[( |x|X)\]\s+/.test(l));
  if (todoLines.length && todoLines.length === lines.filter(l => l.trim()).length) {
    return '<ul class="todo-preview">' + lines.filter(l=>l.trim()).map(l => {
      const m = l.match(/^\s*-\s*\[( |x|X)\]\s+(.*)$/);
      if (!m) return '';
      const done = m[1].toLowerCase() === 'x';
      return `<li class="todo-preview-item ${done ? 'done' : ''}"><span class="todo-preview-box">${done ? '☑' : '☐'}</span><span>${escapeHtml(m[2])}</span></li>`;
    }).join('') + '</ul>';
  }

  const esc = escapeHtml(raw);
  let html = esc
    .replace(/!\[([^\]]*?)\]\((https?:\/\/[^\s)]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+?)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\n/g, '<br>');
  return `<p>${html}</p>`;
}

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  const prefix = before && !before.endsWith('\n') ? '\n' : '';
  const suffix = after && !after.startsWith('\n') ? '\n' : '';
  const insert = prefix + text + suffix;
  textarea.value = before + insert + after;
  const pos = (before + insert).length;
  textarea.focus();
  textarea.setSelectionRange(pos, pos);
  scheduleSave();
}

function isPreviewMode() {
  const active = document.querySelector('.tb-btn.active[data-mode]');
  return active && active.dataset.mode === 'preview';
}

function refreshPreview() {
  if (!isPreviewMode()) return;
  if (state.selectedId) {
    api.notes.get(state.selectedId).then(n => {
      if (n && typeof n.content_html === 'string') notePreview.innerHTML = n.content_html || '<p><em>Nothing to preview.</em></p>';
    }).catch(() => {
      notePreview.innerHTML = renderLocalMarkdownPreview(noteContent.value);
    });
  } else {
    notePreview.innerHTML = renderLocalMarkdownPreview(noteContent.value);
  }
}

function insertImageMarkdown(url, alt) {
  const safeAlt = (alt || 'image').replace(/[\[\]]/g, '').trim() || 'image';
  insertAtCursor(noteContent, `![${safeAlt}](${url})`);
  if (isPreviewMode()) refreshPreview();
}

function promptImageUrl() {
  const url = window.prompt('Paste image URL (https://...):');
  if (!url) return;
  const trimmed = url.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) {
    alert('Please enter a valid http(s) image URL.');
    return;
  }
  const alt = window.prompt('Alt text (optional):', 'image') || 'image';
  insertImageMarkdown(trimmed, alt);
}

function uploadImageFile(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) return Promise.resolve();
  return ensureNoteSavedForAttachment().then(id => {
    saveStatus.className = '';
    saveStatus.textContent = 'Uploading image...';
    return api.notes.uploadAsset(id, file).then(res => {
      const url = res.url || res.stored_url;
      const alt = (file.name || 'image').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'image';
      insertImageMarkdown(url, alt);
      saveStatus.className = 'saved';
      saveStatus.textContent = 'Image attached';
      // make sure saved content includes inserted markdown
      clearTimeout(saveTimer);
      return doSave({ silent: false }).then(() => {
        if (isPreviewMode()) refreshPreview();
      });
    });
  }).catch(err => {
    console.error(err);
    saveStatus.className = 'error';
    saveStatus.textContent = 'Image upload failed';
    alert(err.message || 'Image upload failed.');
  });
}

function handleImageFiles(fileList) {
  const files = Array.from(fileList || []).filter(f => f && f.type && f.type.startsWith('image/'));
  if (!files.length) return;
  // upload sequentially to keep markdown order predictable
  let p = Promise.resolve();
  files.forEach(file => { p = p.then(() => uploadImageFile(file)); });
}

/* ── Editor ── */

function showEditor(note) {
  editorEmpty.style.display = 'none';
  editorContent.style.display = 'flex';
  editorContent.classList.remove('panel-enter');
  void editorContent.offsetWidth;
  editorContent.classList.add('panel-enter');

  ignoreNextNoteSelect = true;
  noteTitle.value = note.title || '';
  currentNoteContent = {
    tags: [...(note.tags || [])],
    content: note.content || '',
    title: note.title || '',
    folder: note.folder || '',
    type: note.type === 'todo' ? 'todo' : 'note',
  };
  renderTagPills();
  renderFolderSelector();
  noteContent.value = note.content || '';
  renderTodoEditor();
  applyEditorTypeUI();

  notePreview.innerHTML = note.content_html || renderLocalMarkdownPreview(note.content || '');
  saveStatus.className = '';
  saveStatus.textContent = '';
  ignoreNextNoteSelect = false;

  // mode
  const editBtn = document.querySelector('.tb-btn[data-mode="edit"]');
  const previewBtn = document.querySelector('.tb-btn[data-mode="preview"]');
  const previewActive = document.querySelector('.tb-btn.active')?.dataset.mode === 'preview';
  if (previewActive) {
    noteContent.style.display = 'none';
    if (todoEditor) todoEditor.style.display = 'none';
    notePreview.style.display = 'block';
    editBtn.classList.remove('active');
    previewBtn.classList.add('active');
    refreshPreview();
  } else {
    notePreview.style.display = 'none';
    if (currentEditorType() === 'todo') {
      noteContent.style.display = 'none';
      if (todoEditor) todoEditor.style.display = 'flex';
    } else {
      noteContent.style.display = 'block';
      if (todoEditor) todoEditor.style.display = 'none';
    }
    editBtn.classList.add('active');
    previewBtn.classList.remove('active');
  }
}

function showEmptyState() {
  editorEmpty.style.display = 'flex';
  editorContent.style.display = 'none';
  editorContent.classList.remove('panel-enter');
  state.selectedId = null;
}

function selectNote(id) {
  if (id === state.selectedId) return;
  animateNotesNextRender = false;
  state.selectedId = id;
  if (!id) { showEmptyState(); renderNoteList(); return; }
  api.notes.get(id).then(note => {
    if (!note || note.error) { showEmptyState(); return; }
    showEditor(note);
    renderNoteList();
  }).catch(() => showEmptyState());
}

/* ── Auto-save ── */

function scheduleSave() {
  if (ignoreNextNoteSelect) return;
  if (!state.selectedId && !noteTitle.value.trim() && !noteContent.value.trim()) return;
  clearTimeout(saveTimer);
  saveStatus.className = '';
  saveStatus.textContent = 'Unsaved';
  saveTimer = setTimeout(() => { doSave(); }, 800);
}

function parseTodoContent(content) {
  const items = [];
  const lines = (content || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s*(.*)$/);
    if (m) {
      items.push({ done: m[1].toLowerCase() === 'x', text: m[2] || '' });
    } else if (line.trim()) {
      // preserve plain lines as unchecked items
      items.push({ done: false, text: line.replace(/^\s*-\s*/, '').trim() });
    }
  }
  return items;
}

function serializeTodoItems(items) {
  return (items || []).map(it => `- [${it.done ? 'x' : ' '}] ${it.text || ''}`).join('\n');
}

function getCurrentTodoItems() {
  return parseTodoContent(currentNoteContent.content || '');
}

function setCurrentTodoItems(items, opts = {}) {
  currentNoteContent.content = serializeTodoItems(items);
  if (opts.render !== false) renderTodoEditor();
  if (opts.save !== false) scheduleSave();
  if (isPreviewMode()) refreshPreview();
}

function renderTodoEditor() {
  if (!todoListEl) return;
  const items = getCurrentTodoItems();
  if (!items.length) {
    todoListEl.innerHTML = '<div class="todo-empty">No items yet. Add one below.</div>';
    return;
  }
  todoListEl.innerHTML = items.map((item, idx) => `
    <div class="todo-item ${item.done ? 'done' : ''}" data-index="${idx}">
      <label class="todo-check">
        <input type="checkbox" ${item.done ? 'checked' : ''} aria-label="Mark item done">
        <span class="todo-check-ui"></span>
      </label>
      <input type="text" class="todo-text" value="${escapeHtml(item.text)}" placeholder="To-do item...">
      <button class="todo-delete" type="button" title="Remove item">&times;</button>
    </div>
  `).join('');
}

function reorderTodosWithCheckedAtBottom(items) {
  const unchecked = [];
  const checked = [];
  items.forEach(item => (item.done ? checked : unchecked).push(item));
  return unchecked.concat(checked);
}

function currentEditorType() {
  return currentNoteContent.type === 'todo' ? 'todo' : 'note';
}

function applyEditorTypeUI() {
  const isTodo = currentEditorType() === 'todo';
  if (todoEditor) todoEditor.style.display = isTodo ? 'flex' : 'none';
  // in todo mode, hide raw textarea; preview still possible
  if (isTodo) {
    noteContent.style.display = 'none';
  }
  // hide image insert buttons for todo? keep them but they insert into markdown content not visible; better hide.
  if (insertImageBtn) insertImageBtn.style.display = isTodo ? 'none' : '';
  if (insertImageLinkBtn) insertImageLinkBtn.style.display = isTodo ? 'none' : '';
  const help = $('#md-help-btn');
  // keep help visible
  if (isTodo) {
    noteContent.placeholder = '';
  }
}

function collectNotePayload() {
  if (currentEditorType() === 'todo') {
    // ensure serialized
    currentNoteContent.content = serializeTodoItems(getCurrentTodoItems());
  } else {
    currentNoteContent.content = noteContent.value || '';
  }
  return {
    title: noteTitle.value.trim() || 'untitled',
    content: currentNoteContent.content || '',
    tags: [...currentNoteContent.tags],
    folder: noteFolder ? noteFolder.value : (currentNoteContent.folder || ''),
    type: currentEditorType(),
  };
}

function doSave(options = {}) {
  const { silent = false } = options;
  const payload = collectNotePayload();

  // avoid saving completely empty brand-new note with no title/content
  if (!state.selectedId && !noteTitle.value.trim() && !noteContent.value.trim()) {
    return Promise.resolve(null);
  }

  if (!silent) {
    saveStatus.className = '';
    saveStatus.textContent = 'Saving...';
  }
  isSaving = true;

  const req = !state.selectedId
    ? api.notes.create(payload)
    : api.notes.update(state.selectedId, payload);

  return req.then(result => {
    if (result && result.id) {
      state.selectedId = result.id;
      currentNoteContent.title = result.id;
      currentNoteContent.folder = result.folder || '';
    }
    if (!silent) {
      saveStatus.className = 'saved';
      saveStatus.textContent = 'Saved';
    }
    loadNotes({ animate: false });
    loadTags();
    loadFolders();
    return result;
  }).catch((err) => {
    if (!silent) {
      saveStatus.className = 'error';
      saveStatus.textContent = 'Error';
    }
    throw err;
  }).finally(() => {
    isSaving = false;
  });
}

function ensureNoteSavedForAttachment() {
  if (state.selectedId) return Promise.resolve(state.selectedId);
  // Need a persisted note so assets have a stable home.
  const hasContent = noteTitle.value.trim() || noteContent.value.trim() || (currentNoteContent.tags && currentNoteContent.tags.length);
  if (!hasContent) {
    // create an untitled note shell
    noteTitle.value = noteTitle.value || 'untitled';
  }
  clearTimeout(saveTimer);
  return doSave({ silent: false }).then(r => {
    if (!r || !r.id) throw new Error('Could not save note');
    return r.id;
  });
}

/* ── Load ── */

function loadNotes(opts = {}) {
  const params = {};
  if (state.activeTag) params.tag = state.activeTag;
  if (state.activeFolder) params.folder = state.activeFolder;
  if (state.searchQuery) params.q = state.searchQuery;
  if (opts.animate) animateNotesNextRender = true;
  api.notes.list(params).then(notes => {
    state.notes = notes;
    renderNoteList();
    allCount.textContent = notes.length;
    if (state.selectedId && !notes.find(n => n.id === state.selectedId)) {
      showEmptyState();
    }
  });
}

function loadTags() {
  api.tags.list().then(tags => {
    state.tags = tags;
    renderTagList();
  });
}

function loadFolders() {
  api.folders.list().then(folders => {
    state.folders = folders;
    renderFolderList();
    renderFolderSelector();
  });
}

function loadAll() {
  loadNotes({ animate: false });
  loadTags();
  loadFolders();
}

/* ── Confirm dialog ── */

function showConfirm(msg) {
  return new Promise(resolve => {
    const modal = $('#confirm-modal');
    const msgEl = $('#confirm-msg');
    const okBtn = $('#confirm-ok');
    const cancelBtn = $('#confirm-cancel');
    msgEl.textContent = msg;
    modal.style.display = 'flex';
    function cleanup(result) {
      modal.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
    }
    function onOk() { cleanup(true); resolve(true); }
    function onCancel() { cleanup(false); resolve(false); }
    function onBackdrop(e) { if (e.target === modal) { cleanup(false); resolve(false); } }
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
  });
}

/* ── Helpers ── */
function escapeHtml(s) {
  if (typeof s !== 'string') return '';
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

/* ── Theme System ── */

const THEMES = {
  'light':          { label: 'Light',     group: 'light' },
  'sepia':          { label: 'Sepia',     group: 'light' },
  'solarized-light':{ label: 'Solarized', group: 'light' },
  'one-dark':       { label: 'One Dark',  group: 'dark' },
  'nord':           { label: 'Nord',      group: 'dark' },
  'dracula':        { label: 'Dracula',   group: 'dark' },
};

function getSavedTheme() {
  return localStorage.getItem('nm-theme') || 'light';
}

function applyTheme(name) {
  document.documentElement.setAttribute('data-theme', name);
  localStorage.setItem('nm-theme', name);
  if (themeLabel) themeLabel.textContent = THEMES[name].label;
  themeOptions.forEach(el => el.classList.toggle('active', el.dataset.value === name));
  // sun/moon icon visibility
  const isDark = THEMES[name].group === 'dark';
  document.querySelector('.theme-btn .icon-sun').style.display = isDark ? 'none' : '';
  document.querySelector('.theme-btn .icon-moon').style.display = isDark ? '' : 'none';
}

function initTheme() {
  const saved = getSavedTheme();
  applyTheme(saved);
}

/* ── Event Handlers ── */

// Sidebar - All Notes
sidebarAll.addEventListener('click', () => {
  state.activeTag = '';
  state.activeFolder = '';
  sidebarAll.classList.add('active');
  document.querySelectorAll('.tag-item.active').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.folder-item.active').forEach(el => el.classList.remove('active'));
  searchInput.value = '';
  state.searchQuery = '';
  loadNotes({ animate: true });
});

// Sidebar - tag items (delegated)
tagList.addEventListener('click', (e) => {
  const remove = e.target.closest('.item-remove');
  if (remove) {
    const item = remove.closest('.tag-item');
    if (!item) return;
    const tag = item.dataset.tag;
    (async () => {
      if (!await showConfirm(`Remove tag "${tag}"? This will remove it from all notes.`)) return;
      api.tags.delete(tag).then(() => loadAll());
    })();
    return;
  }
  const item = e.target.closest('.tag-item');
  if (!item) return;
  const tag = item.dataset.tag;
  state.activeTag = tag;
  document.querySelectorAll('.tag-item.active').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.sidebar-item.active').forEach(el => el.classList.remove('active'));
  item.classList.add('active');
  searchInput.value = '';
  state.searchQuery = '';
  loadNotes({ animate: true });
});

// Sidebar - folder items (delegated)
if (folderList) {
  folderList.addEventListener('click', (e) => {
    const remove = e.target.closest('.item-remove');
    if (remove) {
      const item = remove.closest('.folder-item');
      if (!item) return;
      const folder = item.dataset.folder;
      const count = state.folders.find(f => f.name === folder)?.count || 0;
      const msg = count ? `Delete folder "${folder}" and all ${count} note(s) inside it?` : `Delete folder "${folder}"?`;
      (async () => {
        if (!await showConfirm(msg)) return;
        api.folders.delete(folder).then(() => {
          if (state.activeFolder === folder) {
            state.activeFolder = '';
            document.querySelectorAll('.sidebar-item.active').forEach(el => el.classList.remove('active'));
          }
          loadAll();
        });
      })();
      return;
    }
    const item = e.target.closest('.folder-item');
    if (!item) return;
    const folder = item.dataset.folder;
    state.activeFolder = folder;
    document.querySelectorAll('.folder-item.active').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.sidebar-item.active').forEach(el => el.classList.remove('active'));
    item.classList.add('active');
    searchInput.value = '';
    state.searchQuery = '';
    loadNotes({ animate: true });
  });
}

// New folder button
const newFolderBtn = $('#new-folder-btn');
const newFolderInput = $('#new-folder-input');
if (newFolderBtn && newFolderInput) {
  newFolderBtn.addEventListener('click', () => {
    const name = newFolderInput.value.trim();
    if (!name) return;
    api.folders.create(name).then(() => {
      newFolderInput.value = '';
      loadFolders();
    }).catch(() => {});
  });
  newFolderInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') newFolderBtn.click();
  });
}

// Note list click (delegated)
noteList.addEventListener('click', (e) => {
  const card = e.target.closest('.note-card');
  if (!card) return;
  selectNote(card.dataset.id);
});

// New note
newNoteBtn.addEventListener('click', () => {
  state.selectedId = null;
  currentNoteContent = { tags: [], content: '', title: '', folder: '', type: 'note' };
  showEditor({ title: '', tags: [], content: '', content_html: '', folder: '', type: 'note' });
  noteTitle.focus();
  renderNoteList();
});

// New to-do list
if (newTodoBtn) {
  newTodoBtn.addEventListener('click', () => {
    state.selectedId = null;
    currentNoteContent = { tags: [], content: '- [ ] ', title: '', folder: '', type: 'todo' };
    showEditor({ title: '', tags: [], content: '- [ ] ', content_html: '', folder: '', type: 'todo' });
    renderTodoEditor();
    noteTitle.focus();
    renderNoteList();
    // focus first todo input after render
    setTimeout(() => {
      const first = todoListEl ? todoListEl.querySelector('.todo-text') : null;
      if (first) first.focus();
    }, 0);
  });
}

// Delete
deleteBtn.addEventListener('click', async () => {
  if (!state.selectedId) return;
  if (!await showConfirm('Delete this note?')) return;
  api.notes.delete(state.selectedId).then(() => {
    showEmptyState();
    loadNotes({ animate: true });
    loadTags();
  });
});

// Search
searchInput.addEventListener('input', () => {
  state.searchQuery = searchInput.value.trim();
  if (!state.searchQuery && !state.activeTag) {
    loadNotes({ animate: true });
    return;
  }
  loadNotes({ animate: true });
});

// Title change
noteTitle.addEventListener('input', scheduleSave);

// Folder change
if (noteFolder) {
  noteFolder.addEventListener('change', () => {
    currentNoteContent.folder = noteFolder.value;
    scheduleSave();
  });
}

// Content change
noteContent.addEventListener('input', () => {
  if (currentEditorType() !== 'note') return;
  scheduleSave();
  if (isPreviewMode()) {
    // lightweight local preview while typing; server preview will refresh on save/select
    notePreview.innerHTML = renderLocalMarkdownPreview(noteContent.value);
  }
});

// Todo interactions
if (addTodoItemBtn) {
  addTodoItemBtn.addEventListener('click', () => {
    const items = getCurrentTodoItems();
    items.push({ done: false, text: '' });
    setCurrentTodoItems(items, { render: true, save: true });
    setTimeout(() => {
      const inputs = todoListEl.querySelectorAll('.todo-text');
      if (inputs.length) inputs[inputs.length - 1].focus();
    }, 0);
  });
}

if (todoListEl) {
  todoListEl.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    const row = cb.closest('.todo-item');
    if (!row) return;
    const idx = Number(row.dataset.index);
    const items = getCurrentTodoItems();
    if (!items[idx]) return;
    items[idx].done = cb.checked;
    // move checked items to bottom, unchecked stay at top (stable relative order)
    const reordered = reorderTodosWithCheckedAtBottom(items);
    setCurrentTodoItems(reordered, { render: true, save: true });
  });

  todoListEl.addEventListener('input', (e) => {
    const input = e.target.closest('.todo-text');
    if (!input) return;
    const row = input.closest('.todo-item');
    if (!row) return;
    const idx = Number(row.dataset.index);
    const items = getCurrentTodoItems();
    if (!items[idx]) return;
    items[idx].text = input.value;
    currentNoteContent.content = serializeTodoItems(items);
    scheduleSave();
  });

  todoListEl.addEventListener('click', (e) => {
    const del = e.target.closest('.todo-delete');
    if (!del) return;
    const row = del.closest('.todo-item');
    if (!row) return;
    const idx = Number(row.dataset.index);
    const items = getCurrentTodoItems();
    if (idx < 0 || idx >= items.length) return;
    items.splice(idx, 1);
    setCurrentTodoItems(items, { render: true, save: true });
  });

  todoListEl.addEventListener('keydown', (e) => {
    const input = e.target.closest('.todo-text');
    if (!input) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const row = input.closest('.todo-item');
      const idx = Number(row?.dataset.index ?? -1);
      const items = getCurrentTodoItems();
      const pos = idx >= 0 ? idx + 1 : items.length;
      items.splice(pos, 0, { done: false, text: '' });
      setCurrentTodoItems(items, { render: true, save: true });
      setTimeout(() => {
        const inputs = todoListEl.querySelectorAll('.todo-text');
        if (inputs[pos]) inputs[pos].focus();
      }, 0);
    }
  });
}

// Tag input
tagInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    const val = tagInput.value.trim().replace(/,/g, '').replace(/\s+/g, ' ');
    if (val && !currentNoteContent.tags.includes(val)) {
      currentNoteContent.tags.push(val);
      renderTagPills();
      tagInput.value = '';
      tagSuggestions.style.display = 'none';
      scheduleSave();
    }
  }
  if (e.key === 'Backspace' && !tagInput.value && currentNoteContent.tags.length) {
    currentNoteContent.tags.pop();
    renderTagPills();
    scheduleSave();
  }
});

tagInput.addEventListener('input', () => {
  const val = tagInput.value.trim().toLowerCase();
  if (!val) { tagSuggestions.style.display = 'none'; return; }
  const matches = state.tags
    .map(t => t.tag)
    .filter(t => t.toLowerCase().startsWith(val) && !currentNoteContent.tags.includes(t));
  if (!matches.length) { tagSuggestions.style.display = 'none'; return; }
  tagSuggestions.innerHTML = matches.map(t => `<div data-tag="${escapeHtml(t)}">${escapeHtml(t)}</div>`).join('');
  tagSuggestions.style.display = 'block';
});

tagSuggestions.addEventListener('click', (e) => {
  const div = e.target.closest('[data-tag]');
  if (!div) return;
  const tag = div.dataset.tag;
  if (!currentNoteContent.tags.includes(tag)) {
    currentNoteContent.tags.push(tag);
    renderTagPills();
    scheduleSave();
  }
  tagInput.value = '';
  tagSuggestions.style.display = 'none';
});

// Remove tag (delegated)
tagPills.addEventListener('click', (e) => {
  const rem = e.target.closest('.remove-tag');
  if (!rem) return;
  const tag = rem.dataset.tag;
  currentNoteContent.tags = currentNoteContent.tags.filter(t => t !== tag);
  renderTagPills();
  scheduleSave();
});

// Edit/Preview toggle
document.querySelectorAll('.tb-btn[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tb-btn[data-mode]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const mode = btn.dataset.mode;
    if (mode === 'edit') {
      notePreview.style.display = 'none';
      if (currentEditorType() === 'todo') {
        noteContent.style.display = 'none';
        if (todoEditor) todoEditor.style.display = 'flex';
        renderTodoEditor();
      } else {
        noteContent.style.display = 'block';
        if (todoEditor) todoEditor.style.display = 'none';
      }
    } else {
      // sync todo content before preview
      if (currentEditorType() === 'todo') {
        currentNoteContent.content = serializeTodoItems(getCurrentTodoItems());
        noteContent.value = currentNoteContent.content;
      }
      noteContent.style.display = 'none';
      if (todoEditor) todoEditor.style.display = 'none';
      notePreview.style.display = 'block';
      refreshPreview();
    }
  });
});

// Image attachment
if (insertImageBtn && imageFileInput) {
  insertImageBtn.addEventListener('click', () => imageFileInput.click());
  imageFileInput.addEventListener('change', () => {
    handleImageFiles(imageFileInput.files);
    imageFileInput.value = '';
  });
}

if (insertImageLinkBtn) {
  insertImageLinkBtn.addEventListener('click', promptImageUrl);
}

// Paste image from clipboard (screenshots)
noteContent.addEventListener('paste', (e) => {
  const items = (e.clipboardData && e.clipboardData.items) ? Array.from(e.clipboardData.items) : [];
  const imageItems = items.filter(it => it.type && it.type.startsWith('image/'));
  if (!imageItems.length) return;
  e.preventDefault();
  const files = imageItems.map(it => it.getAsFile()).filter(Boolean);
  handleImageFiles(files);
});

// Drag/drop image files
noteContent.addEventListener('dragover', (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
    e.preventDefault();
  }
});
noteContent.addEventListener('drop', (e) => {
  const files = e.dataTransfer ? Array.from(e.dataTransfer.files || []) : [];
  const images = files.filter(f => f.type && f.type.startsWith('image/'));
  if (!images.length) return;
  e.preventDefault();
  handleImageFiles(images);
});

// Theme dropdown toggle
themeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  themeDropdown.classList.toggle('open');
  const chev = themeBtn.querySelector('.chevron');
  if (chev) chev.classList.toggle('open');
});

// Theme option click
themeOptions.forEach(el => {
  el.addEventListener('click', () => {
    applyTheme(el.dataset.value);
    themeDropdown.classList.remove('open');
    const chev = themeBtn.querySelector('.chevron');
    if (chev) chev.classList.remove('open');
  });
});

// Close dropdown on outside click
document.addEventListener('click', () => {
  themeDropdown.classList.remove('open');
  const chev = themeBtn.querySelector('.chevron');
  if (chev) chev.classList.remove('open');
});

// Sidebar toggle on tablets
const menuBtn = $('#menu-btn');
const backdrop = $('#sidebar-backdrop');
if (menuBtn) {
  menuBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');
    backdrop.classList.toggle('open');
  });
  backdrop.addEventListener('click', () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('open');
  });
}

// Markdown help modal
const mdHelpBtn = $('#md-help-btn');
const mdModal = $('#markdown-modal');
if (mdHelpBtn && mdModal) {
  mdHelpBtn.addEventListener('click', () => { mdModal.style.display = 'flex'; });
  mdModal.querySelector('.modal-close')?.addEventListener('click', () => { mdModal.style.display = 'none'; });
  mdModal.addEventListener('click', (e) => { if (e.target === mdModal) mdModal.style.display = 'none'; });
}

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    clearTimeout(saveTimer);
    doSave();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
    e.preventDefault();
    newNoteBtn.click();
  }
});

// Click outside tag suggestions
document.addEventListener('click', (e) => {
  if (!e.target.closest('#note-tags')) {
    tagSuggestions.style.display = 'none';
  }
});

// Keep-alive heartbeat — server shuts down ~120s after last heartbeat
setInterval(() => { fetch('/api/heartbeat'); }, 30000);

// Update check
const updateBanner = $('#update-banner');
const updateText = updateBanner?.querySelector('.update-banner-text');
const updateLink = updateBanner?.querySelector('.update-banner-link');
const updateClose = updateBanner?.querySelector('.update-banner-close');

function checkForUpdate() {
  if (!updateBanner) return;
  fetch('/api/check-update')
    .then(r => r.json())
    .then(data => {
      if (!data.update_available) return;
      if (data.current_version === data.latest_version) return;
      const dismissed = localStorage.getItem('nm-update-dismissed');
      if (dismissed === data.latest_version) return;
      updateText.textContent = `A new version (v${data.latest_version}) is available.`;
      updateLink.href = data.download_url;
      updateBanner.style.display = 'flex';
    })
    .catch(() => {});
}

if (updateClose) {
  updateClose.addEventListener('click', () => {
    updateBanner.style.display = 'none';
    // Don't show again for this version
    fetch('/api/check-update')
      .then(r => r.json())
      .then(data => {
        if (data.latest_version) {
          localStorage.setItem('nm-update-dismissed', data.latest_version);
        }
      })
      .catch(() => {});
  });
}

// Shutdown server when tab closes
window.addEventListener('beforeunload', () => {
  navigator.sendBeacon('/api/shutdown');
});

/* ── Init ── */
initTheme();
loadAll();
checkForUpdate();

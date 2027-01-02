'use strict';
/* ---------- Проекты: группировка чатов по темам и отдельные инструкции ---------- */
let activeProjectId = '';
let _projsFilter = '';

function hexAlpha(hex, a) {
  const m = String(hex || '#3b82f6').replace('#', '');
  const full = m.length === 3 ? m[0] + m[0] + m[1] + m[1] + m[2] + m[2] : m;
  const r = parseInt(full.slice(0, 2), 16) || 59;
  const g = parseInt(full.slice(2, 4), 16) || 130;
  const b = parseInt(full.slice(4, 6), 16) || 246;
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

function pluralChats(n) {
  const k = Math.abs(Number(n) || 0) % 100;
  const k1 = k % 10;
  if (k > 10 && k < 20) return n + ' чатов';
  if (k1 > 1 && k1 < 5) return n + ' чата';
  if (k1 === 1) return n + ' чат';
  return n + ' чатов';
}

function fmtProjTime(ts) {
  const d = Number(ts) || 0;
  if (!d) return '';
  const now = new Date();
  const dt = new Date(d);
  if (dt.toDateString() === now.toDateString()) {
    return dt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  const y = new Date(now.getTime() - 864e5);
  if (dt.toDateString() === y.toDateString()) return 'Вчера';
  return dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

function sortedProjects() {
  return (Array.isArray(S.projects) ? S.projects : [])
    .slice()
    .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
}

function saveProjectsState(touchChat) {
  if (typeof save === 'function') save();
  if (touchChat && touchChat.messages && touchChat.messages.length && typeof syncPushChat === 'function') {
    syncPushChat(touchChat);
  }
  renderDrawerProjects();
  if (typeof renderDrawer === 'function') renderDrawer(true);
  if (typeof renderTop === 'function') renderTop();
  const projsPg = $('#projectsPage');
  if (projsPg && projsPg.classList.contains('open')) renderProjectsPage();
  const projPg = $('#projectPage');
  if (projPg && projPg.classList.contains('open')) {
    if (activeProjectId && getProject(activeProjectId)) renderProjectPage();
    else closeProjectPage();
  }
  const pfPg = $('#projFilesPage');
  if (pfPg && pfPg.classList.contains('open')) {
    if (activeProjectId && getProject(activeProjectId)) renderProjectFilesPage();
    else closeProjectFilesPage();
  }
  if (typeof renderMsgs === 'function' && cur && !busy) renderMsgs();
}

function createProject(data) {
  const now = Date.now();
  const proj = normProject({
    id: 'prj_' + uid(),
    name: data && data.name,
    color: data && data.color,
    icon: data && data.icon,
    instructions: data && data.instructions,
    created: now,
    updated: now
  });
  if (!proj) return null;
  if (!Array.isArray(S.projects)) S.projects = [];
  S.projects.unshift(proj);
  saveProjectsState();
  return proj;
}

function updateProject(id, patch) {
  const p = getProject(id);
  if (!p || !patch) return null;
  const merged = normProject(Object.assign({}, p, patch, { id: p.id, created: p.created, updated: Date.now() }));
  if (!merged) return null;
  Object.assign(p, merged);
  saveProjectsState();
  return p;
}

function deleteProject(id) {
  const p = getProject(id);
  if (!p) return false;
  const pid = String(p.id);
  if (Array.isArray(p.files) && p.files.length && typeof fileDel === 'function') {
    const fids = [];
    p.files.forEach(f => {
      if (f && f.id) {
        fids.push(f.id);
        if (typeof txtKey === 'function') fids.push(txtKey(f.id));
      }
    });
    if (fids.length) fileDel(fids);
  }
  const affected = [];
  (Array.isArray(S.chats) ? S.chats : []).forEach(c => {
    if (c && String(c.projectId || '') === pid) {
      delete c.projectId;
      c.updated = Date.now();
      affected.push(c);
    }
  });
  if (cur && String(cur.projectId || '') === pid) delete cur.projectId;
  S.projects = (S.projects || []).filter(x => x && String(x.id) !== pid);
  if (activeProjectId === pid) activeProjectId = '';
  saveProjectsState();
  affected.forEach(c => {
    if (c.messages && c.messages.length && typeof syncPushChat === 'function') syncPushChat(c);
  });
  return true;
}

function assignChatToProject(chat, projectId, silent) {
  if (!chat) return;
  const target = projectId ? getProject(projectId) : null;
  const now = Date.now();
  if (target) {
    chat.projectId = String(target.id);
    target.updated = now;
  } else {
    delete chat.projectId;
  }
  chat.updated = now;
  saveProjectsState(chat);
  if (!silent) {
    toast(target ? ('Добавлено в «' + target.name + '»') : 'Чат убран из проекта');
  }
}

/* ---------- Блок «Проекты» в боковом меню (до 4 проектов) ---------- */
let _drawerProjKey = '';
function renderDrawerProjects(force) {
  const listEl = $('#projList');
  const cntEl = $('#allProjsCnt');
  if (!listEl) return;
  const all = sortedProjects();
  const key = all.length + '|' + all.slice(0, 4).map(p => p.id + ':' + p.name + ':' + p.color + ':' + p.icon + ':' + projectChats(p.id).length).join('|');
  if (!force && key === _drawerProjKey) return;
  _drawerProjKey = key;
  if (cntEl) {
    if (all.length > 0) {
      cntEl.textContent = String(all.length);
      cntEl.hidden = false;
    } else {
      cntEl.hidden = true;
    }
  }
  if (!all.length) {
    listEl.innerHTML = '';
    listEl.hidden = true;
    return;
  }
  listEl.hidden = false;
  const top4 = all.slice(0, 4);
  listEl.innerHTML = top4.map(p => {
    const cnt = projectChats(p.id).length;
    const bg = hexAlpha(p.color, 0.16);
    return '<button type="button" class="dr-proj" data-pid="' + esc(p.id) + '">' +
      '<span class="dr-proj-ic" style="background:' + bg + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 16) + '</span>' +
      '<span class="dr-proj-n">' + esc(p.name) + '</span>' +
      (cnt ? '<span class="dr-proj-c">' + cnt + '</span>' : '') +
    '</button>';
  }).join('');
}

/* ---------- Страница «Все проекты» (#projectsPage) ---------- */
function openProjectsPage() {
  const pg = $('#projectsPage');
  if (!pg) return;
  if (pg.classList.contains('open')) { renderProjectsPage(); return; }
  _projsFilter = '';
  renderProjectsPage();
  pg.classList.add('open');
  pushLayer(closeProjectsPage);
}

function closeProjectsPage() {
  const pg = $('#projectsPage');
  if (!pg || !pg.classList.contains('open')) return;
  pg.classList.remove('open');
  popLayer(closeProjectsPage);
}

function renderProjectsPage() {
  const body = $('#projsBody');
  if (!body) return;
  const all = sortedProjects();
  if (!all.length) {
    body.innerHTML =
      '<div class="proj-empty">' +
        '<div class="proj-empty-ic">' + ic('folderPlus', 26) + '</div>' +
        '<b>Нет проектов</b>' +
        '<p>Нажмите «+ Проект» вверху, чтобы группировать чаты по теме и задавать инструкции для ИИ.</p>' +
      '</div>';
    return;
  }
  const q = _projsFilter.trim().toLowerCase();
  const filtered = q
    ? all.filter(p => p.name.toLowerCase().indexOf(q) >= 0 || (p.instructions && p.instructions.toLowerCase().indexOf(q) >= 0))
    : all;

  const filterHtml = all.length > 4
    ? '<div class="proj-filter"><label class="search"><span>' + ic('search', 17) + '</span><input id="projsQ" type="search" placeholder="Поиск проектов" value="' + esc(_projsFilter) + '" autocomplete="off"></label></div>'
    : '';

  const cardsHtml = filtered.length
    ? '<div class="proj-grid">' + filtered.map(p => {
        const chats = projectChats(p.id);
        const lastTs = chats.length ? Math.max(p.updated || 0, chats[0].updated || 0) : (p.updated || 0);
        const desc = p.instructions ? p.instructions : 'Без инструкций';
        return '<div class="proj-card" data-pid="' + esc(p.id) + '">' +
          '<div class="proj-card-ic" style="background:' + hexAlpha(p.color, 0.16) + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 20) + '</div>' +
          '<div class="proj-card-main">' +
            '<div class="proj-card-top">' +
              '<span class="proj-card-name">' + esc(p.name) + '</span>' +
              '<button type="button" class="proj-card-more" data-pmore="' + esc(p.id) + '" aria-label="Меню">' + ic('dots', 18) + '</button>' +
            '</div>' +
            '<div class="proj-card-desc">' + esc(desc) + '</div>' +
            '<div class="proj-card-meta"><span>' + pluralChats(chats.length) + '</span>' + (lastTs ? '<span>· ' + esc(fmtProjTime(lastTs)) + '</span>' : '') + '</div>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>'
    : '<div class="noc">Ничего не найдено</div>';

  const hadFocus = document.activeElement && document.activeElement.id === 'projsQ';
  const selPos = hadFocus ? document.activeElement.selectionStart : null;
  body.innerHTML = filterHtml + cardsHtml;
  const qIn = $('#projsQ');
  if (qIn) {
    qIn.addEventListener('input', () => {
      _projsFilter = qIn.value;
      renderProjectsPage();
    });
    if (hadFocus) {
      qIn.focus();
      try { if (selPos != null) qIn.setSelectionRange(selPos, selPos); } catch (e) {}
    }
  }
}

/* ---------- Страница конкретного проекта (#projectPage) ---------- */
function openProjectPage(id) {
  const p = getProject(id);
  if (!p) return;
  const changed = activeProjectId !== String(p.id);
  activeProjectId = String(p.id);
  const pg = $('#projectPage');
  if (!pg) return;
  if (changed) {
    const ta = $('#projInp');
    const sb = $('#projSendBtn');
    if (ta) { ta.value = ''; ta.style.height = 'auto'; ta.style.overflowY = 'hidden'; }
    if (sb) sb.disabled = true;
  }
  renderProjectPage();
  if (!pg.classList.contains('open')) {
    pg.classList.add('open');
    pushLayer(closeProjectPage);
  }
}

function closeProjectPage() {
  const pg = $('#projectPage');
  if (!pg || !pg.classList.contains('open')) return;
  pg.classList.remove('open');
  popLayer(closeProjectPage);
}

function chatSnippet(chat) {
  const msgs = Array.isArray(chat && chat.messages) ? chat.messages : [];
  if (!msgs.length) return 'Пустой чат';
  for (let i = msgs.length - 1; i >= 0; i--) {
    const t = String((msgs[i] && msgs[i].content) || '').replace(/\s+/g, ' ').trim();
    if (t) return t.length > 90 ? t.slice(0, 89) + '…' : t;
  }
  return msgs.length + ' сообщ.';
}

function renderProjectPage() {
  const p = getProject(activeProjectId);
  const titleEl = $('#projTitle');
  const body = $('#projBody');
  const ta = $('#projInp');
  if (!p || !body) return;
  if (titleEl) {
    titleEl.innerHTML =
      '<span class="proj-hdr-dot" style="background:' + hexAlpha(p.color, 0.2) + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 13) + '</span>' +
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name) + '</span>';
  }
  if (ta) ta.placeholder = 'Написать в «' + p.name + '»…';
  const chats = projectChats(p.id);
  if (!chats.length) {
    body.innerHTML =
      '<div class="proj-empty">' +
        '<div class="proj-empty-ic" style="background:' + hexAlpha(p.color, 0.16) + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 26) + '</div>' +
        '<b>' + esc(p.name) + '</b>' +
        '<p>Напишите сообщение ниже, чтобы начать новый чат в этом проекте.</p>' +
      '</div>';
    return;
  }
  body.innerHTML =
    '<div class="proj-sec-lbl"><span>Чаты проекта</span><span>' + chats.length + '</span></div>' +
    '<div class="proj-chat-list">' + chats.map(c => {
      const cnt = Array.isArray(c.messages) ? c.messages.length : 0;
      return '<div class="proj-chat" data-cid="' + esc(c.id) + '">' +
        '<div class="proj-chat-body">' +
          '<div class="proj-chat-t">' + esc(c.title || 'Новый чат') + '</div>' +
          '<div class="proj-chat-s">' + esc(chatSnippet(c)) + '</div>' +
          '<div class="proj-chat-m">' + esc(fmtProjTime(c.updated)) + (cnt ? (' · ' + cnt + ' сообщ.') : '') + '</div>' +
        '</div>' +
        '<button type="button" class="ib" data-cmore="' + esc(c.id) + '" aria-label="Меню">' + ic('dots', 18) + '</button>' +
      '</div>';
    }).join('') + '</div>';
}

/* ---------- Модалки создания / редактирования / перемещения ---------- */
function projectContextMenu(proj, anchor) {
  return new Promise(res => {
    const d = $('#dlg');
    d.innerHTML = '<div class="dcard" style="padding:10px">' +
      '<div class="pg" style="text-transform:none;letter-spacing:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(proj.name) + '</div>' +
      '<button class="pi" data-r="open">' + ic('folder', 18) + '<span style="flex:1;margin-left:10px">Открыть</span></button>' +
      '<button class="pi" data-r="edit">' + ic('edit', 18) + '<span style="flex:1;margin-left:10px">Редактировать</span></button>' +
      '<button class="pi" data-r="del" style="color:#ff8a8a">' + ic('trash', 18) + '<span style="flex:1;margin-left:10px">Удалить</span></button>' +
    '</div>';
    d.classList.add('context', 'on');
    positionContextMenu(anchor);
    const done = v => { d.classList.remove('on', 'context'); d.innerHTML = ''; d.onclick = null; popLayer(cancel); res(v); };
    const cancel = () => done(null);
    pushLayer(cancel);
    d.onclick = e => {
      if (e.target === d) return done(null);
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r);
    };
  });
}

function projectChatMenu(chat, anchor) {
  return new Promise(res => {
    const d = $('#dlg');
    d.innerHTML = '<div class="dcard" style="padding:10px">' +
      '<div class="pg" style="text-transform:none;letter-spacing:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(chat.title || 'Новый чат') + '</div>' +
      '<button class="pi" data-r="ren">' + ic('edit', 18) + '<span style="flex:1;margin-left:10px">Переименовать</span></button>' +
      '<button class="pi" data-r="move">' + ic('folder', 18) + '<span style="flex:1;margin-left:10px">Переместить в проект</span></button>' +
      '<button class="pi" data-r="remove">' + ic('x', 18) + '<span style="flex:1;margin-left:10px">Убрать из проекта</span></button>' +
      '<button class="pi" data-r="del" style="color:#ff8a8a">' + ic('trash', 18) + '<span style="flex:1;margin-left:10px">Удалить чат</span></button>' +
    '</div>';
    d.classList.add('context', 'on');
    positionContextMenu(anchor);
    const done = v => { d.classList.remove('on', 'context'); d.innerHTML = ''; d.onclick = null; popLayer(cancel); res(v); };
    const cancel = () => done(null);
    pushLayer(cancel);
    d.onclick = e => {
      if (e.target === d) return done(null);
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r);
    };
  });
}

function openProjectEditor(proj, opts) {
  opts = opts || {};
  return new Promise(res => {
    const d = $('#dlg');
    const isEdit = !!proj;
    let color = (proj && proj.color) || PROJECT_COLORS[0];
    let icon = (proj && proj.icon) || PROJECT_ICONS[0];
    d.classList.remove('context');
    d.innerHTML =
      '<div class="dcard proj-ed" role="dialog" aria-modal="true">' +
        '<h4>' + (isEdit ? 'Настройки проекта' : 'Новый проект') + '</h4>' +
        '<label class="proj-ed-lbl" for="projEdName">Название</label>' +
        '<input id="projEdName" maxlength="60" placeholder="Например: Работа, Учёба, Код" value="' + esc(isEdit ? proj.name : '') + '" autocomplete="off">' +
        '<span class="proj-ed-lbl">Цвет</span>' +
        '<div class="proj-swatches" id="projSwatches">' +
          PROJECT_COLORS.map(c => '<button type="button" class="proj-sw' + (c === color ? ' on' : '') + '" data-col="' + c + '" style="background:' + c + '" aria-label="Цвет ' + c + '"></button>').join('') +
        '</div>' +
        '<span class="proj-ed-lbl">Иконка</span>' +
        '<div class="proj-icons" id="projIcons">' +
          PROJECT_ICONS.map(n => '<button type="button" class="proj-ic-opt' + (n === icon ? ' on' : '') + '" data-ic="' + n + '" style="' + (n === icon ? ('background:' + color) : '') + '" aria-label="' + n + '">' + ic(n, 16) + '</button>').join('') +
        '</div>' +
        '<label class="proj-ed-lbl" for="projEdInst">Инструкции для ИИ (необязательно)</label>' +
        '<textarea id="projEdInst" class="proj-ed-ta" maxlength="2500" placeholder="Опишите роль, тон общения или контекст проекта…">' + esc(isEdit ? (proj.instructions || '') : '') + '</textarea>' +
        '<div class="drow" style="align-items:center">' +
          (isEdit ? '<button type="button" class="btn dan" data-pe="del" style="margin-right:auto">Удалить</button>' : '') +
          '<button type="button" class="btn" data-pe="cancel">Отмена</button>' +
          '<button type="button" class="btn pri" data-pe="save">' + (isEdit ? 'Сохранить' : 'Создать') + '</button>' +
        '</div>' +
      '</div>';
    d.classList.add('on');
    const nameIn = $('#projEdName');
    const instIn = $('#projEdInst');
    const syncIconTint = () => {
      d.querySelectorAll('.proj-ic-opt').forEach(b => {
        const on = b.dataset.ic === icon;
        b.classList.toggle('on', on);
        b.style.background = on ? color : '';
      });
    };
    const done = val => {
      d.classList.remove('on');
      d.innerHTML = '';
      d.onclick = null;
      d.style.paddingBottom = '';
      d.style.paddingTop = '';
      popLayer(cancel);
      res(val);
    };
    const cancel = () => done(null);
    pushLayer(cancel);
    d.onclick = async e => {
      if (e.target === d) return done(null);
      const sw = e.target.closest('[data-col]');
      if (sw) {
        color = sw.dataset.col;
        d.querySelectorAll('.proj-sw').forEach(x => x.classList.toggle('on', x === sw));
        syncIconTint();
        hap('light');
        return;
      }
      const ib = e.target.closest('[data-ic]');
      if (ib) {
        icon = ib.dataset.ic;
        syncIconTint();
        hap('light');
        return;
      }
      const act = e.target.closest('[data-pe]');
      if (!act) return;
      const v = act.dataset.pe;
      if (v === 'cancel') return done(null);
      if (v === 'del' && isEdit) {
        const pid = proj.id, pname = proj.name;
        done(null);
        const ok = await dialog({
          title: 'Удалить проект?',
          text: 'Проект «' + pname + '» будет удалён. Все чаты внутри сохранятся в общем списке.',
          ok: 'Удалить',
          danger: true
        });
        if (ok) {
          deleteProject(pid);
          toast('Проект удалён');
        }
        return;
      }
      if (v === 'save') {
        const nm = nameIn ? nameIn.value.trim() : '';
        if (!nm) {
          if (nameIn) nameIn.focus();
          toast('Введите название проекта');
          return;
        }
        const inst = instIn ? instIn.value.trim() : '';
        if (isEdit) {
          const updated = updateProject(proj.id, { name: nm, color: color, icon: icon, instructions: inst });
          toast('Проект обновлён');
          done(updated);
        } else {
          const created = createProject({ name: nm, color: color, icon: icon, instructions: inst });
          toast('Проект создан');
          done(created);
        }
      }
    };
    setTimeout(() => {
      try {
        if (opts.focusInstructions && instIn) instIn.focus();
        else if (nameIn) nameIn.focus();
      } catch (e) {}
    }, 60);
  });
}

function openMoveChatProjectModal(chat) {
  if (!chat) return;
  const d = $('#dlg');
  const all = sortedProjects();
  const curPid = String(chat.projectId || '');
  d.classList.remove('context');
  d.innerHTML =
    '<div class="dcard proj-ed" role="dialog" aria-modal="true">' +
      '<h4>Переместить чат</h4>' +
      '<p style="margin-bottom:10px">' + esc(chat.title || 'Новый чат') + '</p>' +
      '<div class="proj-pick-list">' +
        all.map(p => {
          const on = String(p.id) === curPid;
          return '<button type="button" class="pi' + (on ? ' sel' : '') + '" data-mp="' + esc(p.id) + '">' +
            '<span class="dr-proj-ic" style="background:' + hexAlpha(p.color, 0.16) + ';color:' + esc(p.color) + ';margin-right:8px">' + ic(p.icon || 'folder', 14) + '</span>' +
            '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name) + '</span>' +
            (on ? ic('check', 17) : '') +
          '</button>';
        }).join('') +
        '<button type="button" class="pi" data-mp="__new__">' +
          '<span class="dr-proj-ic" style="margin-right:8px">' + ic('plus', 14) + '</span>' +
          '<span style="flex:1">Новый проект…</span>' +
        '</button>' +
        (curPid && getProject(curPid)
          ? '<button type="button" class="pi" data-mp="__none__" style="color:#ff8a8a">' +
              '<span style="width:24px;display:grid;place-items:center;margin-right:8px">' + ic('x', 16) + '</span>' +
              '<span style="flex:1">Без проекта</span>' +
            '</button>'
          : '') +
      '</div>' +
      '<div class="drow"><button type="button" class="btn" data-mp="__cancel__">Закрыть</button></div>' +
    '</div>';
  d.classList.add('on');
  const close = () => {
    d.classList.remove('on');
    d.innerHTML = '';
    d.onclick = null;
    popLayer(close);
  };
  pushLayer(close);
  d.onclick = async e => {
    if (e.target === d) return close();
    const b = e.target.closest('[data-mp]');
    if (!b) return;
    const v = b.dataset.mp;
    close();
    if (v === '__cancel__') return;
    if (v === '__none__') { assignChatToProject(chat, ''); return; }
    if (v === '__new__') {
      const created = await openProjectEditor(null);
      if (created) assignChatToProject(chat, created.id);
      return;
    }
    assignChatToProject(chat, v);
  };
}

/* ---------- Общая сводка по чатам проекта и файлы проекта ---------- */
const _projSumInFlight = new Set();
let _projSumDirty = false;
let _projSumSaved = '';

function buildLocalProjectSummary(proj, excludeChatId) {
  if (!proj) return '';
  const all = projectChats(proj.id).filter(c => {
    if (!c) return false;
    if (excludeChatId && String(c.id) === String(excludeChatId)) return false;
    return Array.isArray(c.messages) && c.messages.length > 0;
  }).slice(0, 12);
  if (!all.length) return '';
  const sections = [];
  all.forEach(c => {
    const lines = [];
    const title = String(c.title || 'Без названия').replace(/\s+/g, ' ').trim();
    const sum = String(c.summary || '').trim();
    if (sum) {
      lines.push(sum.length > 420 ? sum.slice(0, 419).trimEnd() + '…' : sum);
    } else {
      const msgs = c.messages.filter(m => m && (m.content || (m.attachments && m.attachments.length) || (m.files && m.files.length) || m.docRef));
      const picked = msgs.length > 6 ? msgs.slice(0, 2).concat(msgs.slice(-4)) : msgs;
      picked.forEach(m => {
        const role = m.role === 'assistant' ? 'ИИ' : 'Пользователь';
        const txt = String(m.content || '').replace(/\s+/g, ' ').trim();
        if (txt) lines.push('- ' + role + ': ' + (txt.length > 140 ? txt.slice(0, 139).trimEnd() + '…' : txt));
      });
    }
    const fNames = [];
    c.messages.forEach(m => {
      if (m && m.docRef && m.docRef.title) fNames.push(m.docRef.title);
      [].concat((m && m.attachments) || [], (m && m.files) || []).forEach(a => {
        if (a && a.name) fNames.push(a.name);
      });
    });
    const uniqFiles = Array.from(new Set(fNames)).slice(0, 6);
    if (uniqFiles.length) lines.push('- Файлы: ' + uniqFiles.join(', '));
    if (lines.length) sections.push('### ' + title + '\n' + lines.join('\n'));
  });
  const joined = sections.join('\n\n').trim();
  return joined.length > 3200 ? joined.slice(0, 3199).trimEnd() + '…' : joined;
}

function collectProjectTranscriptForAI(proj) {
  const chats = projectChats(proj.id).filter(c => c && Array.isArray(c.messages) && c.messages.length > 0).slice(0, 12);
  const out = [];
  chats.forEach(c => {
    const t = String(c.title || 'Без названия').trim();
    const parts = [];
    if (c.summary) {
      parts.push('Резюме чата: ' + c.summary.slice(0, 500));
    } else {
      const tail = c.messages.slice(-6);
      tail.forEach(m => {
        const txt = String((m && m.content) || '').replace(/\s+/g, ' ').trim();
        if (!txt) return;
        parts.push((m.role === 'assistant' ? 'Ассистент' : 'Пользователь') + ': ' + txt.slice(0, 220));
      });
    }
    if (parts.length) out.push({ role: 'user', content: ('Чат «' + t + '»:\n' + parts.join('\n')).slice(0, 900) });
  });
  return out;
}

async function rebuildProjectSummary(proj, allowAI) {
  if (!proj) return '';
  const pid = String(proj.id);
  const local = buildLocalProjectSummary(proj);
  let finalSum = local;
  if (allowAI) {
    const transcript = collectProjectTranscriptForAI(proj);
    if (transcript.length > 0) {
      try {
        const sysMsg = 'Сделай единую краткую фактическую сводку по всем чатам проекта «' + proj.name + '» на русском языке (до 2000 символов). Группируй по темам, сохраняй ключевые факты, цели, принятые решения, названия файлов и открытые задачи. Без вступлений и воды.';
        if (tg && tg.initData && typeof isAvail === 'function' && isAvail('managed')) {
          const r = await cloudJson('POST', '/memory/summarize', {
            chat_id: 'proj_' + pid,
            prev_summary: String(proj.summary || '').slice(0, 800),
            covered_count: transcript.length,
            messages: transcript,
            is_byok: false
          });
          if (r && r.ok && r.summary && r.summary.trim().length >= 20) {
            finalSum = r.summary.trim().slice(0, 3200);
          }
        } else if (window.ContextEngine && typeof ContextEngine.pickBackgroundSummaryModel === 'function' && typeof callByokSummarize === 'function') {
          const pick = ContextEngine.pickBackgroundSummaryModel((cur && cur.model) || S.lastModel || '');
          if (pick && pick.byokCandidate) {
            const txt = transcript.map(x => x.content).join('\n\n').slice(0, 5000);
            const aiSum = await callByokSummarize(pick.byokCandidate, sysMsg, txt);
            if (aiSum && aiSum.length >= 20) finalSum = aiSum.trim().slice(0, 3200);
          }
        }
      } catch (e) {}
    }
  }
  const live = getProject(pid);
  if (live) {
    live.summary = finalSum;
    live.summaryUpdated = Date.now();
    if (typeof save === 'function') save();
    const pfPg = $('#projFilesPage');
    if (pfPg && pfPg.classList.contains('open') && String(activeProjectId) === pid && !_projSumDirty) {
      renderProjectFilesPage();
    }
  }
  return finalSum;
}

function scheduleProjectSummarize(pid, triggerChat, isByok, activeModelSpec) {
  if (!pid) return;
  const proj = getProject(pid);
  if (!proj || proj.summaryAuto === false) return;
  const key = String(proj.id);
  if (_projSumInFlight.has(key)) return;
  // Мгновенно обновляем локальную сводку, чтобы следующий чат сразу видел свежие факты
  const quick = buildLocalProjectSummary(proj);
  if (quick) {
    proj.summary = quick;
    proj.summaryUpdated = Date.now();
    if (typeof saveLocalOnly === 'function') saveLocalOnly();
  }
  const allChats = projectChats(key);
  const totalMsgs = allChats.reduce((n, c) => n + ((c && Array.isArray(c.messages)) ? c.messages.length : 0), 0);
  if (totalMsgs < 4) return;
  _projSumInFlight.add(key);
  setTimeout(async () => {
    try {
      const live = getProject(key);
      if (!live || live.summaryAuto === false) return;
      const transcript = collectProjectTranscriptForAI(live);
      if (!transcript.length) return;
      const sysMsg = 'Сделай единую краткую фактическую сводку по всем чатам проекта «' + live.name + '» на русском языке (до 2000 символов). Сохрани ключевые факты, цели, принятые решения, названия файлов и открытые задачи.';
      let newSum = '';
      if (isByok && window.ContextEngine && typeof callByokSummarize === 'function') {
        const pick = ContextEngine.pickBackgroundSummaryModel(activeModelSpec || (cur && cur.model) || '');
        if (pick && pick.byokCandidate) {
          const txt = transcript.map(x => x.content).join('\n\n').slice(0, 5000);
          newSum = await callByokSummarize(pick.byokCandidate, sysMsg, txt);
        }
      } else if (!isByok && tg && tg.initData) {
        const r = await cloudJson('POST', '/memory/summarize', {
          chat_id: 'proj_' + key,
          prev_summary: String(live.summary || '').slice(0, 800),
          covered_count: transcript.length,
          messages: transcript,
          exclude_model: String(activeModelSpec || ''),
          is_byok: false
        });
        if (r && r.ok && r.summary) newSum = r.summary;
      }
      if (newSum && newSum.trim().length >= 20) {
        live.summary = newSum.trim().slice(0, 3200);
        live.summaryUpdated = Date.now();
        if (typeof save === 'function') save();
        const pfPg = $('#projFilesPage');
        if (pfPg && pfPg.classList.contains('open') && String(activeProjectId) === key && !_projSumDirty) {
          renderProjectFilesPage();
        }
      }
    } catch (e) {}
    finally { _projSumInFlight.delete(key); }
  }, 800);
}

async function buildProjectContextBlock(pid, currentChatId) {
  const proj = getProject(pid);
  if (!proj) return '';
  const blocks = [];
  const otherChats = projectChats(proj.id).filter(c => c && String(c.id) !== String(currentChatId || '') && Array.isArray(c.messages) && c.messages.length > 0);
  const newestOtherTs = otherChats.reduce((mx, c) => Math.max(mx, Number(c.updated) || 0), 0);
  let sumText = String(proj.summary || '').trim();
  if ((!sumText && otherChats.length) || (otherChats.length && newestOtherTs > (Number(proj.summaryUpdated) || 0) && proj.summaryAuto !== false)) {
    const fresh = buildLocalProjectSummary(proj, currentChatId);
    if (fresh) sumText = fresh;
  }
  if (sumText) {
    blocks.push('[Общий контекст проекта «' + proj.name + '» — сводка по всем чатам проекта:]\n' + sumText);
  }
  const pFiles = Array.isArray(proj.files) ? proj.files : [];
  if (pFiles.length) {
    const BUDGET = 12000;
    let used = 0;
    const fParts = [];
    for (const f of pFiles) {
      if (!f || !f.id || used >= BUDGET) break;
      let txt = '';
      try {
        if (typeof fileGetTextBlob === 'function') {
          const tb = await fileGetTextBlob(f);
          if (tb && typeof blobText === 'function') txt = await blobText(tb);
        }
        if (!txt && typeof fileGet === 'function' && typeof txtKey === 'function') {
          const tb2 = await fileGet(txtKey(f.id));
          if (tb2 && typeof blobText === 'function') txt = await blobText(tb2);
        }
      } catch (e) {}
      if (txt && txt.trim()) {
        const rem = BUDGET - used;
        const slice = txt.trim().slice(0, rem);
        fParts.push('--- ' + f.name + ' ---\n' + slice);
        used += slice.length;
      }
    }
    if (fParts.length) {
      blocks.push('[Файлы проекта «' + proj.name + '»:]\n' + fParts.join('\n\n'));
    }
  }
  return blocks.join('\n\n').trim();
}

/* ---------- Страница «Файлы и контекст проекта» (#projFilesPage) ---------- */
function syncProjSumSaveBtn() {
  const b = $('#projSumSaveBtn');
  if (b) b.disabled = !_projSumDirty;
}

function openProjectFilesPage(pid) {
  const p = getProject(pid || activeProjectId);
  if (!p) return;
  activeProjectId = String(p.id);
  const pg = $('#projFilesPage');
  if (!pg) return;
  _projSumDirty = false;
  syncProjSumSaveBtn();
  renderProjectFilesPage();
  if (!pg.classList.contains('open')) {
    pg.classList.add('open');
    pushLayer(closeProjectFilesPage);
  }
}

function closeProjectFilesPage() {
  const pg = $('#projFilesPage');
  if (!pg || !pg.classList.contains('open')) return;
  pg.classList.remove('open');
  popLayer(closeProjectFilesPage);
  _projSumDirty = false;
  syncProjSumSaveBtn();
}

function collectProjectChatFiles(proj) {
  const out = [];
  const seen = new Set();
  projectChats(proj.id).forEach(c => {
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    msgs.forEach(m => {
      if (!m) return;
      if (m.docRef && m.docRef.title) {
        const key = 'doc:' + (m.docRef.id || m.docRef.title) + ':' + c.id;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: m.docRef.fileId || m.docRef.id || '', name: m.docRef.title, size: m.docRef.size || 0, kind: 'doc', chatId: c.id, chatTitle: c.title || 'Чат' });
        }
      }
      [].concat(m.attachments || [], m.files || []).forEach(a => {
        if (!a || !a.id) return;
        const key = 'f:' + a.id;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: a.id, name: a.name || 'file', size: a.size || 0, kind: a.kind || 'file', type: a.type || '', chatId: c.id, chatTitle: c.title || 'Чат' });
        }
      });
    });
  });
  return out;
}

function renderProjectFilesPage() {
  const p = getProject(activeProjectId);
  const body = $('#projFilesBody');
  if (!p || !body) return;
  const chatsCnt = projectChats(p.id).length;
  const pFiles = Array.isArray(p.files) ? p.files : [];
  const chatFiles = collectProjectChatFiles(p);
  const sumVal = String(p.summary || '');
  _projSumSaved = sumVal;
  const updLabel = p.summaryUpdated ? fmtProjTime(p.summaryUpdated) : 'ещё не обновлялась';

  const sumHtml =
    '<div class="gb mem-box pf-card">' +
      '<div class="pf-sum-head">' +
        '<span class="pf-badge">summary.md</span>' +
        '<span class="pf-sum-meta">' + pluralChats(chatsCnt) + ' · ' + esc(updLabel) + '</span>' +
        (sumVal ? '<button type="button" class="ib pf-ic-btn" data-pfa="copy-sum" aria-label="Копировать сводку">' + ic('copy', 16) + '</button>' : '') +
      '</div>' +
      '<textarea id="projSumEd" class="mem-textarea pf-sum-ta" placeholder="Общая сводка по всем чатам проекта формируется автоматически по мере общения и передаётся в каждый чат проекта. Вы также можете отредактировать её вручную.">' + esc(sumVal) + '</textarea>' +
      '<div class="mem-save-row"><span>Автообновление после ответов ИИ</span><span>' + sumVal.length + ' / 3500</span></div>' +
    '</div>';

  const pFilesHtml = pFiles.length
    ? pFiles.map(f =>
        '<div class="pf-row" data-pfid="' + esc(f.id) + '">' +
          '<span class="pf-ic">' + ic(f.kind === 'image' ? 'img' : 'file', 17) + '</span>' +
          '<div class="pf-info" data-pfa="view-pf">' +
            '<b>' + esc(f.name) + '</b>' +
            '<small>' + esc(typeof fmtSize === 'function' ? fmtSize(f.size) : (f.size + ' Б')) + (f.chars ? (' · ' + f.chars + ' симв.') : '') + '</small>' +
          '</div>' +
          '<button type="button" class="ib pf-ic-btn" data-pfa="del-pf" aria-label="Удалить файл">' + ic('trash', 16) + '</button>' +
        '</div>'
      ).join('')
    : '<div class="pf-empty">Добавьте документы, заметки или код — их текст автоматически учитывается во всех чатах проекта.</div>';

  const cFilesHtml = chatFiles.length
    ? '<div class="pf-sec-lbl"><span>Файлы из чатов проекта</span><span>' + chatFiles.length + '</span></div>' +
      '<div class="pf-list">' +
      chatFiles.map(f =>
        '<div class="pf-row" data-cid="' + esc(f.chatId) + '">' +
          '<span class="pf-ic">' + ic(f.kind === 'image' ? 'img' : 'file', 17) + '</span>' +
          '<div class="pf-info" data-pfa="open-chat">' +
            '<b>' + esc(f.name) + '</b>' +
            '<small>' + esc(f.chatTitle) + (f.size ? (' · ' + (typeof fmtSize === 'function' ? fmtSize(f.size) : (f.size + ' Б'))) : '') + '</small>' +
          '</div>' +
        '</div>'
      ).join('') +
      '</div>'
    : '';

  body.innerHTML =
    '<div class="pf-sec-lbl"><span>Общий контекст проекта</span></div>' +
    sumHtml +
    '<div class="pf-sec-lbl"><span>Файлы проекта (' + pFiles.length + '/20)</span><button type="button" class="pf-add-btn" data-pfa="add-file">' + ic('plus', 14) + '<span>Добавить</span></button></div>' +
    '<div class="pf-list">' + pFilesHtml + '</div>' +
    cFilesHtml;
}

async function handleProjectFilesUpload(fileList) {
  const p = getProject(activeProjectId);
  if (!p || !fileList || !fileList.length) return;
  if (!Array.isArray(p.files)) p.files = [];
  let added = 0;
  for (const f of Array.from(fileList)) {
    if (p.files.length >= 20) { toast('Максимум 20 файлов в проекте'); break; }
    try {
      let r = null;
      if (typeof prepareFile === 'function') r = await prepareFile(f);
      const id = 'pf_' + uid();
      let chars = 0;
      if (r && r.blob && typeof fileSave === 'function') {
        await fileSave(id, r.blob);
      } else if (typeof fileSave === 'function') {
        await fileSave(id, f);
      }
      if (r && typeof r.text === 'string' && r.text.trim() && typeof fileSaveText === 'function') {
        await fileSaveText(id, r.text);
        chars = r.text.length;
      } else if ((f.type && f.type.startsWith('text/')) || /\.(txt|md|json|csv|js|ts|py|html|css|xml|yaml|yml|log|sql)$/i.test(f.name || '')) {
        const txt = await f.text();
        if (txt && txt.trim() && typeof fileSaveText === 'function') {
          await fileSaveText(id, txt);
          chars = txt.length;
        }
      }
      p.files.unshift({
        id: id,
        name: String(f.name || 'file').slice(0, 160),
        kind: (r && r.kind) || ((f.type && f.type.startsWith('image/')) ? 'image' : 'text'),
        type: String((r && r.type) || f.type || '').slice(0, 80),
        size: Math.max(0, Math.round(Number((r && r.size) || f.size) || 0)),
        added: Date.now(),
        chars: chars
      });
      added++;
    } catch (e) {
      toast('Не удалось добавить «' + (f.name || 'файл') + '»');
    }
  }
  if (added > 0) {
    p.updated = Date.now();
    saveProjectsState();
    toast(added === 1 ? 'Файл добавлен в проект' : ('Добавлено файлов: ' + added));
  }
}

async function previewProjectFile(pf) {
  if (!pf || !pf.id) return;
  let txt = '';
  try {
    if (typeof fileGetTextBlob === 'function') {
      const tb = await fileGetTextBlob(pf);
      if (tb && typeof blobText === 'function') txt = await blobText(tb);
    }
    if (!txt && typeof fileGet === 'function' && typeof txtKey === 'function') {
      const tb2 = await fileGet(txtKey(pf.id));
      if (tb2 && typeof blobText === 'function') txt = await blobText(tb2);
    }
  } catch (e) {}
  const d = $('#dlg');
  d.classList.remove('context');
  d.innerHTML =
    '<div class="dcard proj-ed" role="dialog" aria-modal="true">' +
      '<h4>' + esc(pf.name) + '</h4>' +
      (txt
        ? '<pre class="pf-preview">' + esc(txt.slice(0, 8000)) + (txt.length > 8000 ? '\n…' : '') + '</pre>'
        : '<p>Текстовое предпросмотр недоступно для этого файла.</p>') +
      '<div class="drow">' +
        (txt ? '<button type="button" class="btn" data-pfv="copy">Копировать</button>' : '') +
        '<button type="button" class="btn pri" data-pfv="close">Закрыть</button>' +
      '</div>' +
    '</div>';
  d.classList.add('on');
  const close = () => { d.classList.remove('on'); d.innerHTML = ''; d.onclick = null; popLayer(close); };
  pushLayer(close);
  d.onclick = e => {
    if (e.target === d) return close();
    const b = e.target.closest('[data-pfv]');
    if (!b) return;
    if (b.dataset.pfv === 'copy' && typeof copyText === 'function') copyText(txt);
    else close();
  };
}

/* ---------- Инициализация и обработчики событий ---------- */
(function initProjectsUi() {
  const newProjBtn = $('#btnNewProj');
  const allProjsIc = $('#allProjsIc');
  const allProjsChev = $('#allProjsChev');
  const projsBack = $('#projsBack');
  const projBack = $('#projBack');
  const projTitle = $('#projTitle');
  const projFilesBtn = $('#projFilesBtn');
  const projFilesBack = $('#projFilesBack');
  const projSumSaveBtn = $('#projSumSaveBtn');
  const projSumRefreshBtn = $('#projSumRefreshBtn');
  const projFileInp = $('#projFileInp');
  const projSendBtn = $('#projSendBtn');
  const projInp = $('#projInp');
  if (newProjBtn) newProjBtn.innerHTML = ic('plus', 15);
  if (allProjsIc) allProjsIc.innerHTML = ic('grid', 17);
  if (allProjsChev) allProjsChev.innerHTML = ic('next', 15);
  if (projsBack) projsBack.innerHTML = ic('back', 24);
  if (projBack) projBack.innerHTML = ic('back', 24);
  if (projFilesBtn) projFilesBtn.innerHTML = ic('file', 18);
  if (projFilesBack) projFilesBack.innerHTML = ic('back', 24);
  if (projSumRefreshBtn) projSumRefreshBtn.innerHTML = ic('refresh', 19);
  if (projSendBtn) projSendBtn.innerHTML = ic('up', 20);

  if (projInp && projSendBtn) {
    const syncProjBtn = () => {
      projInp.style.height = 'auto';
      projInp.style.height = Math.min(projInp.scrollHeight, 110) + 'px';
      projInp.style.overflowY = projInp.scrollHeight > 110 ? 'auto' : 'hidden';
      projSendBtn.disabled = !projInp.value.trim();
    };
    const startProjMsg = () => {
      const p = getProject(activeProjectId);
      const txt = projInp.value.trim();
      if (!p || !txt) return;
      projInp.value = '';
      syncProjBtn();
      stopGen();
      newChat(p.id);
      closeProjectPage();
      closeProjectsPage();
      inp.value = txt;
      if (typeof autosize === 'function') autosize();
      if (typeof updateComposer === 'function') updateComposer();
      hap();
      send();
    };
    projInp.addEventListener('input', syncProjBtn);
    projInp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        startProjMsg();
      }
    });
    projSendBtn.addEventListener('click', startProjMsg);
  }

  if (newProjBtn) {
    newProjBtn.addEventListener('click', async () => {
      const created = await openProjectEditor(null);
      if (created) {
        if (typeof closeDrawer === 'function') closeDrawer();
        openProjectPage(created.id);
      }
    });
  }
  const allBtn = $('#btnAllProjs');
  if (allBtn) {
    allBtn.addEventListener('click', () => {
      if (typeof closeDrawer === 'function') closeDrawer();
      openProjectsPage();
    });
  }
  const projListEl = $('#projList');
  if (projListEl) {
    projListEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-pid]');
      if (!btn) return;
      if (typeof closeDrawer === 'function') closeDrawer();
      openProjectPage(btn.dataset.pid);
    });
  }

  if (projsBack) projsBack.addEventListener('click', closeProjectsPage);
  if (projBack) projBack.addEventListener('click', closeProjectPage);
  if (projFilesBack) projFilesBack.addEventListener('click', closeProjectFilesPage);

  const projsAdd = $('#projsAddBtn');
  if (projsAdd) {
    projsAdd.addEventListener('click', async () => {
      const created = await openProjectEditor(null);
      if (created) openProjectPage(created.id);
    });
  }
  const projsBody = $('#projsBody');
  if (projsBody) {
    projsBody.addEventListener('click', async e => {
      const more = e.target.closest('[data-pmore]');
      if (more) {
        e.stopPropagation();
        const p = getProject(more.dataset.pmore);
        if (!p) return;
        const act = await projectContextMenu(p, more);
        if (act === 'open') openProjectPage(p.id);
        else if (act === 'edit') openProjectEditor(p);
        else if (act === 'del') {
          const ok = await dialog({
            title: 'Удалить проект?',
            text: 'Проект «' + p.name + '» будет удалён. Все чаты внутри сохранятся в общем списке.',
            ok: 'Удалить',
            danger: true
          });
          if (ok) { deleteProject(p.id); toast('Проект удалён'); }
        }
        return;
      }
      const card = e.target.closest('.proj-card[data-pid]');
      if (card) openProjectPage(card.dataset.pid);
    });
  }

  if (projTitle) {
    projTitle.addEventListener('click', () => {
      const p = getProject(activeProjectId);
      if (p) openProjectEditor(p);
    });
  }
  if (projFilesBtn) {
    projFilesBtn.addEventListener('click', () => {
      if (activeProjectId) openProjectFilesPage(activeProjectId);
    });
  }
  if (projSumSaveBtn) {
    projSumSaveBtn.addEventListener('click', () => {
      const p = getProject(activeProjectId);
      const ed = $('#projSumEd');
      if (!p || !ed) return;
      p.summary = ed.value.trim().slice(0, 3500);
      p.summaryUpdated = Date.now();
      _projSumDirty = false;
      _projSumSaved = p.summary;
      syncProjSumSaveBtn();
      if (typeof save === 'function') save();
      toast('Сводка проекта сохранена');
    });
  }
  if (projSumRefreshBtn) {
    projSumRefreshBtn.addEventListener('click', async () => {
      const p = getProject(activeProjectId);
      if (!p) return;
      projSumRefreshBtn.classList.add('spin');
      try {
        _projSumDirty = false;
        syncProjSumSaveBtn();
        await rebuildProjectSummary(p, true);
        toast('Сводка проекта обновлена');
      } finally {
        projSumRefreshBtn.classList.remove('spin');
      }
    });
  }
  if (projFileInp) {
    projFileInp.addEventListener('change', async () => {
      if (projFileInp.files && projFileInp.files.length) {
        await handleProjectFilesUpload(projFileInp.files);
      }
      projFileInp.value = '';
    });
  }
  const pfBody = $('#projFilesBody');
  if (pfBody) {
    pfBody.addEventListener('input', e => {
      if (e.target && e.target.id === 'projSumEd') {
        _projSumDirty = e.target.value !== _projSumSaved;
        syncProjSumSaveBtn();
      }
    });
    pfBody.addEventListener('click', async e => {
      const p = getProject(activeProjectId);
      if (!p) return;
      const actEl = e.target.closest('[data-pfa]');
      if (!actEl) return;
      const act = actEl.dataset.pfa;
      if (act === 'copy-sum') {
        if (typeof copyText === 'function') copyText(p.summary || '');
      } else if (act === 'add-file') {
        if (projFileInp) projFileInp.click();
      } else if (act === 'view-pf') {
        const row = actEl.closest('[data-pfid]');
        const pf = row && Array.isArray(p.files) ? p.files.find(x => String(x.id) === String(row.dataset.pfid)) : null;
        if (pf) previewProjectFile(pf);
      } else if (act === 'del-pf') {
        const row = actEl.closest('[data-pfid]');
        const fid = row ? String(row.dataset.pfid) : '';
        if (!fid) return;
        p.files = (p.files || []).filter(x => String(x.id) !== fid);
        if (typeof fileDel === 'function') fileDel(typeof txtKey === 'function' ? [fid, txtKey(fid)] : [fid]);
        p.updated = Date.now();
        saveProjectsState();
        toast('Файл удалён');
      } else if (act === 'open-chat') {
        const row = actEl.closest('[data-cid]');
        const chat = row ? S.chats.find(c => String(c.id) === String(row.dataset.cid)) : null;
        if (chat) {
          stopGen();
          keepSpaceChat = null;
          cur = chat;
          errMsg = '';
          closeProjectFilesPage();
          closeProjectPage();
          closeProjectsPage();
          renderAll();
          stick = true;
        }
      }
    });
  }

  const projBody = $('#projBody');
  if (projBody) {
    projBody.addEventListener('click', async e => {
      const p = getProject(activeProjectId);
      if (!p) return;
      const cmore = e.target.closest('[data-cmore]');
      if (cmore) {
        e.stopPropagation();
        const chat = S.chats.find(c => String(c.id) === String(cmore.dataset.cmore));
        if (!chat) return;
        const act = await projectChatMenu(chat, cmore);
        if (act === 'ren') {
          const n = await dialog({ title: 'Переименовать чат', input: chat.title, ok: 'Сохранить' });
          if (n) {
            chat.title = n.slice(0, 80);
            chat.updated = Date.now();
            saveProjectsState(chat);
          }
        } else if (act === 'move') {
          openMoveChatProjectModal(chat);
        } else if (act === 'remove') {
          assignChatToProject(chat, '');
        } else if (act === 'del') {
          const ok = await dialog({ title: 'Удалить чат?', text: '«' + chat.title + '» будет удалён без возможности восстановления.', ok: 'Удалить', danger: true });
          if (ok) {
            const delId = chat.id;
            if (typeof fileDel === 'function' && typeof chatFileIds === 'function') fileDel(chatFileIds(chat));
            S.chats = S.chats.filter(c => c !== chat);
            if (typeof syncDeleteChat === 'function') syncDeleteChat(delId);
            if (cur === chat) { stopGen(); newChat(); }
            saveProjectsState();
          }
        }
        return;
      }
      const row = e.target.closest('.proj-chat[data-cid]');
      if (row) {
        const chat = S.chats.find(c => String(c.id) === String(row.dataset.cid));
        if (!chat) return;
        stopGen();
        keepSpaceChat = null;
        cur = chat;
        errMsg = '';
        if (typeof syncDrawerSel === 'function') syncDrawerSel();
        closeProjectPage();
        closeProjectsPage();
        renderAll();
        stick = true;
      }
    });
  }

  renderDrawerProjects();
})();

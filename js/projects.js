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
  const projsPg = $('#projectsPage');
  if (projsPg && projsPg.classList.contains('open')) renderProjectsPage();
  const projPg = $('#projectPage');
  if (projPg && projPg.classList.contains('open')) {
    if (activeProjectId && getProject(activeProjectId)) renderProjectPage();
    else closeProjectPage();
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
function renderDrawerProjects() {
  const listEl = $('#projList');
  const cntEl = $('#allProjsCnt');
  if (!listEl) return;
  const all = sortedProjects();
  if (cntEl) {
    if (all.length > 0) {
      cntEl.textContent = String(all.length);
      cntEl.hidden = false;
    } else {
      cntEl.hidden = true;
    }
  }
  if (!all.length) {
    listEl.innerHTML =
      '<button type="button" class="dr-proj-empty" data-new-proj="1">' +
        ic('folderPlus', 16) +
        '<span>Создать первый проект</span>' +
      '</button>';
    return;
  }
  const top4 = all.slice(0, 4);
  listEl.innerHTML = top4.map(p => {
    const cnt = projectChats(p.id).length;
    const bg = hexAlpha(p.color, 0.16);
    return '<button type="button" class="dr-proj" data-pid="' + esc(p.id) + '">' +
      '<span class="dr-proj-ic" style="background:' + bg + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 14) + '</span>' +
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
        '<p>Создайте проект, чтобы группировать чаты по теме и задавать общие инструкции для ИИ.</p>' +
        '<button type="button" class="btn pri" data-pa="new">Создать проект</button>' +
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
  activeProjectId = String(p.id);
  const pg = $('#projectPage');
  if (!pg) return;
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
  if (!p || !body) return;
  if (titleEl) {
    titleEl.innerHTML =
      '<span class="proj-hdr-dot" style="background:' + hexAlpha(p.color, 0.2) + ';color:' + esc(p.color) + '">' + ic(p.icon || 'folder', 13) + '</span>' +
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name) + '</span>';
  }
  const chats = projectChats(p.id);
  const instHtml =
    '<button type="button" class="proj-inst-card" data-pact="inst">' +
      '<span class="proj-inst-ic">' + ic('pen', 16) + '</span>' +
      '<span class="proj-inst-body">' +
        '<b>' + (p.instructions ? 'Инструкции проекта' : 'Добавить инструкции для ИИ') + '</b>' +
        '<span>' + esc(p.instructions || 'Задайте стиль ответов, роль или контекст, который будет применяться ко всем чатам в этом проекте.') + '</span>' +
      '</span>' +
    '</button>';

  const chatsHtml = chats.length
    ? '<div class="proj-chat-list">' + chats.map(c => {
        const cnt = Array.isArray(c.messages) ? c.messages.length : 0;
        return '<div class="proj-chat" data-cid="' + esc(c.id) + '">' +
          '<div class="proj-chat-body">' +
            '<div class="proj-chat-t">' + esc(c.title || 'Новый чат') + '</div>' +
            '<div class="proj-chat-s">' + esc(chatSnippet(c)) + '</div>' +
            '<div class="proj-chat-m">' + esc(fmtProjTime(c.updated)) + (cnt ? (' · ' + cnt + ' сообщ.') : '') + '</div>' +
          '</div>' +
          '<button type="button" class="ib" data-cmore="' + esc(c.id) + '" aria-label="Меню">' + ic('dots', 18) + '</button>' +
        '</div>';
      }).join('') + '</div>'
    : '<div class="noc" style="padding:26px 12px">В этом проекте пока нет чатов.<br>Напишите сообщение выше или добавьте существующие чаты.</div>';

  body.innerHTML =
    '<div class="proj-composer">' +
      '<textarea id="projInp" rows="1" placeholder="Новый чат в проекте «' + esc(p.name) + '»…" enterkeyhint="send"></textarea>' +
      '<button type="button" class="proj-send" id="projSendBtn" aria-label="Отправить" disabled>' + ic('up', 20) + '</button>' +
    '</div>' +
    '<div class="proj-acts-row">' +
      '<button type="button" class="btn" data-pact="new">' + ic('chatBubble', 16) + '<span>Новый чат</span></button>' +
      '<button type="button" class="btn" data-pact="add">' + ic('plus', 16) + '<span>Добавить чаты</span></button>' +
    '</div>' +
    instHtml +
    '<div class="proj-sec-lbl"><span>Чаты проекта</span><span>' + chats.length + '</span></div>' +
    chatsHtml;

  const ta = $('#projInp');
  const sb = $('#projSendBtn');
  if (ta && sb) {
    const syncBtn = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 110) + 'px';
      ta.style.overflowY = ta.scrollHeight > 110 ? 'auto' : 'hidden';
      sb.disabled = !ta.value.trim();
    };
    const startWithMsg = () => {
      const txt = ta.value.trim();
      if (!txt) return;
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
    ta.addEventListener('input', syncBtn);
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        startWithMsg();
      }
    });
    sb.addEventListener('click', startWithMsg);
  }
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

function openAddChatsToProjectModal(proj) {
  if (!proj) return;
  const pid = String(proj.id);
  const candidates = (Array.isArray(S.chats) ? S.chats : [])
    .filter(c => c && String(c.projectId || '') !== pid)
    .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
  if (!candidates.length) {
    toast('Все чаты уже в этом проекте');
    return;
  }
  const d = $('#dlg');
  const selected = new Set();
  d.classList.remove('context');
  d.innerHTML =
    '<div class="dcard proj-ed" role="dialog" aria-modal="true">' +
      '<h4>Добавить чаты</h4>' +
      '<p style="margin-bottom:8px">В проект «' + esc(proj.name) + '»</p>' +
      '<div class="proj-pick-list">' +
        candidates.map(c => {
          const other = c.projectId ? getProject(c.projectId) : null;
          return '<label class="proj-chk-row">' +
            '<input type="checkbox" data-ac="' + esc(c.id) + '">' +
            '<span class="pc-info">' +
              '<b>' + esc(c.title || 'Новый чат') + '</b>' +
              '<small>' + esc(other ? ('Проект: ' + other.name) : fmtProjTime(c.updated)) + '</small>' +
            '</span>' +
          '</label>';
        }).join('') +
      '</div>' +
      '<div class="drow">' +
        '<button type="button" class="btn" data-ap="cancel">Отмена</button>' +
        '<button type="button" class="btn pri" id="projAddConfirm" data-ap="ok" disabled>Добавить</button>' +
      '</div>' +
    '</div>';
  d.classList.add('on');
  const confirmBtn = $('#projAddConfirm');
  const close = () => {
    d.classList.remove('on');
    d.innerHTML = '';
    d.onclick = null;
    d.onchange = null;
    popLayer(close);
  };
  pushLayer(close);
  d.onchange = e => {
    const inp = e.target;
    if (!inp || !inp.dataset || !inp.dataset.ac) return;
    if (inp.checked) selected.add(inp.dataset.ac);
    else selected.delete(inp.dataset.ac);
    if (confirmBtn) {
      confirmBtn.disabled = selected.size === 0;
      confirmBtn.textContent = selected.size ? ('Добавить (' + selected.size + ')') : 'Добавить';
    }
  };
  d.onclick = e => {
    if (e.target === d) return close();
    const b = e.target.closest('[data-ap]');
    if (!b) return;
    if (b.dataset.ap === 'cancel') return close();
    if (b.dataset.ap === 'ok' && selected.size) {
      const now = Date.now();
      const moved = [];
      (S.chats || []).forEach(c => {
        if (c && selected.has(String(c.id))) {
          c.projectId = pid;
          c.updated = now;
          moved.push(c);
        }
      });
      proj.updated = now;
      close();
      saveProjectsState();
      moved.forEach(c => {
        if (c.messages && c.messages.length && typeof syncPushChat === 'function') syncPushChat(c);
      });
      toast('Добавлено чатов: ' + moved.length);
    }
  };
}

/* ---------- Инициализация и обработчики событий ---------- */
(function initProjectsUi() {
  const newProjBtn = $('#btnNewProj');
  const allProjsIc = $('#allProjsIc');
  const allProjsChev = $('#allProjsChev');
  const projsBack = $('#projsBack');
  const projBack = $('#projBack');
  const projEditBtn = $('#projEditBtn');
  const projMoreBtn = $('#projMoreBtn');
  if (newProjBtn) newProjBtn.innerHTML = ic('plus', 15);
  if (allProjsIc) allProjsIc.innerHTML = ic('grid', 15);
  if (allProjsChev) allProjsChev.innerHTML = ic('next', 15);
  if (projsBack) projsBack.innerHTML = ic('back', 24);
  if (projBack) projBack.innerHTML = ic('back', 24);
  if (projEditBtn) projEditBtn.innerHTML = ic('edit', 18);
  if (projMoreBtn) projMoreBtn.innerHTML = ic('dots', 20);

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
    projListEl.addEventListener('click', async e => {
      if (e.target.closest('[data-new-proj]')) {
        const created = await openProjectEditor(null);
        if (created) {
          if (typeof closeDrawer === 'function') closeDrawer();
          openProjectPage(created.id);
        }
        return;
      }
      const btn = e.target.closest('[data-pid]');
      if (!btn) return;
      if (typeof closeDrawer === 'function') closeDrawer();
      openProjectPage(btn.dataset.pid);
    });
  }

  if (projsBack) projsBack.addEventListener('click', closeProjectsPage);
  if (projBack) projBack.addEventListener('click', closeProjectPage);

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
      if (e.target.closest('[data-pa="new"]')) {
        const created = await openProjectEditor(null);
        if (created) openProjectPage(created.id);
        return;
      }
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

  if (projEditBtn) {
    projEditBtn.addEventListener('click', () => {
      const p = getProject(activeProjectId);
      if (p) openProjectEditor(p);
    });
  }
  if (projMoreBtn) {
    projMoreBtn.addEventListener('click', async () => {
      const p = getProject(activeProjectId);
      if (!p) return;
      const d = $('#dlg');
      d.innerHTML = '<div class="dcard" style="padding:10px">' +
        '<button class="pi" data-r="edit">' + ic('edit', 18) + '<span style="flex:1;margin-left:10px">Редактировать проект</span></button>' +
        '<button class="pi" data-r="add">' + ic('plus', 18) + '<span style="flex:1;margin-left:10px">Добавить чаты</span></button>' +
        '<button class="pi" data-r="del" style="color:#ff8a8a">' + ic('trash', 18) + '<span style="flex:1;margin-left:10px">Удалить проект</span></button>' +
      '</div>';
      d.classList.add('context', 'on');
      positionContextMenu(projMoreBtn);
      const act = await new Promise(res => {
        const done = v => { d.classList.remove('on', 'context'); d.innerHTML = ''; d.onclick = null; popLayer(cancel); res(v); };
        const cancel = () => done(null);
        pushLayer(cancel);
        d.onclick = ev => {
          if (ev.target === d) return done(null);
          const b = ev.target.closest('[data-r]');
          if (b) done(b.dataset.r);
        };
      });
      if (act === 'edit') openProjectEditor(p);
      else if (act === 'add') openAddChatsToProjectModal(p);
      else if (act === 'del') {
        const ok = await dialog({
          title: 'Удалить проект?',
          text: 'Проект «' + p.name + '» будет удалён. Все чаты внутри сохранятся в общем списке.',
          ok: 'Удалить',
          danger: true
        });
        if (ok) { deleteProject(p.id); toast('Проект удалён'); }
      }
    });
  }

  const projBody = $('#projBody');
  if (projBody) {
    projBody.addEventListener('click', async e => {
      const p = getProject(activeProjectId);
      if (!p) return;
      const pactEl = e.target.closest('[data-pact]');
      if (pactEl) {
        const act = pactEl.dataset.pact;
        if (act === 'new') {
          stopGen();
          newChat(p.id);
          closeProjectPage();
          closeProjectsPage();
          hap();
          setTimeout(() => { try { inp.focus(); } catch (err) {} }, 120);
        } else if (act === 'add') {
          openAddChatsToProjectModal(p);
        } else if (act === 'inst') {
          openProjectEditor(p, { focusInstructions: true });
        }
        return;
      }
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

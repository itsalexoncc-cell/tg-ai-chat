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
        if (typeof _projFileTextCache !== 'undefined') {
          Array.from(_projFileTextCache.keys()).forEach(k => { if (k.startsWith(f.id + ':')) _projFileTextCache.delete(k); });
        }
      }
    });
    if (fids.length) fileDel(fids);
  }
  if (typeof invalidateProjectCtxCache === 'function') invalidateProjectCtxCache(pid);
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
  const oldPid = String(chat.projectId || '');
  const target = projectId ? getProject(projectId) : null;
  const now = Date.now();
  if (target) {
    chat.projectId = String(target.id);
    target.updated = now;
  } else {
    delete chat.projectId;
  }
  chat.updated = now;
  if (typeof invalidateProjectCtxCache === 'function') {
    if (oldPid) invalidateProjectCtxCache(oldPid);
    if (target) invalidateProjectCtxCache(target.id);
  }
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

/* ---------- Экономная память проектов: delta-резюме, BM25-поиск, кэш, отдельный учёт расхода ---------- */
const _projSumInFlight = new Set();
const _projCtxCache = new Map();
const _projFileTextCache = new Map();
const PROJ_CTX_MAX_TOKENS = 8000;
const PROJ_CTX_CACHE_TTL = 5 * 60 * 1000;
const PROJ_CTX_CACHE_MAX = 60;
const PROJ_AI_COOLDOWN_MS = 3 * 60 * 1000;
const PROJ_BATCH_MIN_MSGS = 4;
const PROJ_BATCH_MIN_CHARS = 1800;
const PROJ_SUMMARY_MAX_CHARS = 2600;

const PROJ_TRIVIAL_RE = /^(?:привет|здравствуй(?:те)?|хай|ку|добр(?:ое|ый|ой)\s+(?:утро|день|вечер)|ок(?:ей)?|окей|ладно|понял(?:а)?|ясно|хорошо|супер|класс|отлично|спасибо(?:\s+большое)?|благодарю|пока|до\s+свидания|да|нет|ага|угу|\+|thanks|thank\s+you|ok|okay|hi|hello|hey|bye|sure|got\s+it)[!.,?\s👍🙏]*$/i;
const PROJ_HIST_INTENT_RE = /(?:ранее|раньше|прошл(?:ом|ых|ый|ой)|обсуждал|помнишь|вспомни|напомни|когда\s+мы|что\s+мы\s+решили|где\s+мы|в\s+друг(?:ом|их)\s+чате|истори|изначальн|поменял|передумал|обновил|earlier|previous|before|remember|we\s+discussed|history)/i;
const PROJ_FILE_INTENT_RE = /(?:файл|документ|вложени|прикрепл|код|скрипт|специфик|тз|конфиг|схем|таблиц|pdf|docx|txt|md|json|csv|sql|yaml|yml|file|doc|code|spec)/i;
const PROJ_BROAD_RE = /(?:все(?:х|м)?\s+(?:чат|файл|материал|данн)|полн(?:ый|ую|ое|ого)\s+(?:анализ|обзор|аудит|сводк|сравн)|сравн(?:и|ить)|обобщ(?:и|ить)|перепроверь\s+вс|проанализируй\s+вс|all\s+(?:chats|files)|full\s+(?:review|analysis|summary))/i;
const PROJ_REVISION_RE = /(?:передумал|изменил|изменили|теперь\s+вместо|вместо\s+|обновил|обновили|отменил|отменили|перешли\s+на|заменил|заменили|исправил|решили\s+иначе|уточнени|поправк|switched\s+to|changed\s+to|instead\s+of|updated\s+to|cancelled|canceled|replaced\s+with)/i;
const EXPLICIT_SUM_EDIT_RE = /(?:обнови|измени|дополни|перепиши|запиши\s+в|добавь\s+в|удали\s+из|исправь\s+в|актуализируй)\s+(?:[\w«»"']+\s+){0,2}(?:сводк|резюме|summary|память\s+проекта)/i;

const PROJ_FALLBACK_PRICES = [
  [/free$/i, 0, 0],
  [/gemini-2\.5-flash-lite/i, 0.10, 0.40],
  [/gemini-2\.5-flash/i, 0.30, 2.50],
  [/gpt-4\.1-nano/i, 0.10, 0.40],
  [/gpt-4o-mini/i, 0.15, 0.60],
  [/gpt-4\.1-mini/i, 0.40, 1.60],
  [/haiku/i, 0.80, 4.00],
  [/deepseek-chat/i, 0.27, 1.10],
  [/llama-3\.3-70b/i, 0.59, 0.79]
];

function projEstTokens(text) {
  if (window.ContextEngine && typeof ContextEngine.estimateTextTokens === 'function') {
    return ContextEngine.estimateTextTokens(text);
  }
  const s = String(text || '');
  return s ? Math.ceil(s.length / 2.6) : 0;
}

function projTokenize(text) {
  if (window.ContextEngine && typeof ContextEngine.tokenizeForSearch === 'function') {
    return ContextEngine.tokenizeForSearch(text);
  }
  const out = new Set();
  String(text || '').toLowerCase().replace(/[^а-яёa-z0-9._-]+/gi, ' ').split(' ').forEach(w => {
    const clean = w.replace(/^[._-]+|[._-]+$/g, '');
    if (clean.length >= 3) out.add(clean.length >= 6 ? clean.slice(0, 5) : clean);
  });
  return out;
}

function projOverlap(a, b) {
  if (window.ContextEngine && typeof ContextEngine.textOverlapRatio === 'function') {
    return ContextEngine.textOverlapRatio(a, b);
  }
  const ta = a instanceof Set ? a : projTokenize(a);
  const tb = b instanceof Set ? b : projTokenize(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  ta.forEach(t => { if (tb.has(t)) inter++; });
  return inter / Math.min(ta.size, tb.size);
}

function projShortHash(str) {
  const s = String(str || '');
  let h1 = 0xdeadbeef ^ s.length;
  let h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function fmtShortProjDate(ts) {
  const n = Number(ts) || 0;
  if (!n) return '';
  const d = new Date(n);
  return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0');
}

function isTrivialProjMsg(text) {
  const s = String(text || '').trim();
  if (!s || s.length <= 3) return true;
  return s.length <= 42 && PROJ_TRIVIAL_RE.test(s);
}

function ensureProjectMemoryUsage() {
  if (!S.projectMemoryUsage || typeof S.projectMemoryUsage !== 'object') {
    S.projectMemoryUsage = {
      promptTokens: 0, completionTokens: 0, costUsd: 0,
      aiCalls: 0, localOps: 0, cacheHits: 0, skippedUpdates: 0, savedTokensEst: 0,
      byProject: {}
    };
  }
  if (!S.projectMemoryUsage.byProject || typeof S.projectMemoryUsage.byProject !== 'object') {
    S.projectMemoryUsage.byProject = {};
  }
  return S.projectMemoryUsage;
}

function estimateClientModelCostUsd(modelId, pin, pout) {
  const m = String(modelId || '').toLowerCase();
  if (!m || m === 'local') return 0;
  if (typeof CATALOG === 'object' && CATALOG && Array.isArray(CATALOG.models)) {
    const found = CATALOG.models.find(x => x && String(x.id || '').toLowerCase() === m);
    if (found) {
      if (found.is_free) return 0;
      const pIn = Math.max(0, Number(found.price_input) || 0);
      const pOut = Math.max(0, Number(found.price_output) || 0);
      if (pIn > 0 || pOut > 0) return Number(((pin * pIn + pout * pOut) / 1e6).toFixed(8));
    }
  }
  for (let i = 0; i < PROJ_FALLBACK_PRICES.length; i++) {
    const [re, pIn, pOut] = PROJ_FALLBACK_PRICES[i];
    if (re.test(m)) return Number(((pin * pIn + pout * pOut) / 1e6).toFixed(8));
  }
  return Number((((pin + pout) * 0.25) / 1e6).toFixed(8));
}

function recordProjectMemoryOp(pid, opts) {
  opts = opts || {};
  const u = ensureProjectMemoryUsage();
  const key = String(pid || '');
  const bp = key
    ? (u.byProject[key] || (u.byProject[key] = {
        promptTokens: 0, completionTokens: 0, costUsd: 0,
        aiCalls: 0, localOps: 0, cacheHits: 0, skippedUpdates: 0, savedTokensEst: 0
      }))
    : null;
  const pin = Math.max(0, Math.round(Number(opts.promptTokens) || 0));
  const pout = Math.max(0, Math.round(Number(opts.completionTokens) || 0));
  const cost = Math.max(0, Number(opts.costUsd) || 0);
  const saved = Math.max(0, Math.round(Number(opts.savedTokensEst) || 0));
  const add = (tgt) => {
    tgt.promptTokens += pin;
    tgt.completionTokens += pout;
    tgt.costUsd = Number((tgt.costUsd + cost).toFixed(8));
    if (opts.aiCall) tgt.aiCalls += 1;
    if (opts.localOp) tgt.localOps += 1;
    if (opts.cacheHit) tgt.cacheHits += 1;
    if (opts.skipped) tgt.skippedUpdates += 1;
    tgt.savedTokensEst += saved;
  };
  add(u);
  if (bp) add(bp);
  if (typeof saveLocalOnly === 'function') saveLocalOnly();
}

function invalidateProjectCtxCache(pid) {
  const key = String(pid || '');
  if (!key) { _projCtxCache.clear(); return; }
  const prefix = key + '|';
  Array.from(_projCtxCache.keys()).forEach(k => {
    if (k.startsWith(prefix)) _projCtxCache.delete(k);
  });
}

function getProjectSummaryCoveredTerms(pid) {
  const p = getProject(pid);
  if (!p || !p.summary) return [];
  return Array.from(projTokenize(p.summary)).slice(0, 80);
}

function assessProjectQueryNeed(proj, query, currentMsgs) {
  const q = String(query || '').trim();
  const qToks = projTokenize(q);
  const sumToks = projTokenize((proj && proj.summary) || '');
  const pFiles = (proj && Array.isArray(proj.files)) ? proj.files : [];
  const qLow = q.toLowerCase();

  if (!q || isTrivialProjMsg(q) || qToks.size === 0) {
    return { tier: 0, maxTokens: 350, needHistory: false, needFiles: false, coverage: 1, qToks };
  }

  let matchedSum = 0;
  qToks.forEach(t => { if (sumToks.has(t)) matchedSum++; });
  const coverage = qToks.size > 0 ? (matchedSum / qToks.size) : 0;

  const hasHistIntent = PROJ_HIST_INTENT_RE.test(q);
  const hasBroadIntent = PROJ_BROAD_RE.test(q);
  const mentionsFileName = pFiles.some(f => {
    if (!f || !f.name) return false;
    const base = String(f.name).toLowerCase().replace(/\.[^.]+$/, '');
    return base.length >= 3 && qLow.indexOf(base) >= 0;
  });
  const hasFileIntent = mentionsFileName || (pFiles.length > 0 && PROJ_FILE_INTENT_RE.test(q));

  // Учитываем, насколько текущий вопрос уже покрыт последними репликами текущего чата
  let curChatCovered = false;
  if (!hasHistIntent && Array.isArray(currentMsgs) && currentMsgs.length >= 2) {
    const recentTxt = currentMsgs.slice(-4).map(m => String((m && m.content) || '')).join(' ');
    if (projOverlap(qToks, recentTxt) >= 0.8 && qToks.size >= 3) curChatCovered = true;
  }

  if (hasBroadIntent) {
    return {
      tier: 3,
      maxTokens: PROJ_CTX_MAX_TOKENS,
      needHistory: true,
      needFiles: pFiles.length > 0,
      coverage,
      qToks
    };
  }
  if (!hasHistIntent && !hasFileIntent && (curChatCovered || (sumToks.size >= 4 && coverage >= 0.65))) {
    return {
      tier: 1,
      maxTokens: 1200,
      needHistory: false,
      needFiles: false,
      coverage,
      qToks
    };
  }
  return {
    tier: 2,
    maxTokens: 3500,
    needHistory: hasHistIntent || coverage < 0.65,
    needFiles: pFiles.length > 0 && (hasFileIntent || coverage < 0.5),
    coverage,
    qToks
  };
}

function shouldNeedD1ProjectSearch(pid, currentChatId, query, currentMsgs) {
  const proj = getProject(pid);
  if (!proj) return false;
  const otherCnt = projectChats(proj.id).filter(c => c && String(c.id) !== String(currentChatId || '') && Array.isArray(c.messages) && c.messages.length > 0).length;
  if (!otherCnt && !(tg && tg.initData)) return false;
  const plan = assessProjectQueryNeed(proj, query, currentMsgs);
  return !!plan.needHistory;
}

/* Локальный BM25-поиск по истории чатов проекта (0 AI-вызовов, учёт свежести, изменений и дедупликации) */
function searchProjectChatsLocal(proj, currentChatId, query, opts) {
  opts = opts || {};
  const qToks = opts.qToks instanceof Set ? opts.qToks : projTokenize(query);
  if (!proj || !qToks.size) return '';
  const maxTokens = Math.max(120, Math.min(Number(opts.maxTokens) || 1000, 3200));
  const maxChats = Math.max(1, Math.min(Number(opts.maxChats) || 4, 6));
  const existingToks = opts.existingToks instanceof Set ? opts.existingToks : null;

  const chats = projectChats(proj.id).filter(c =>
    c && String(c.id) !== String(currentChatId || '') && Array.isArray(c.messages) && c.messages.length > 0
  );
  if (!chats.length) return '';

  // Собираем компактные чанки по всем чатам проекта
  const docs = [];
  const docTokensList = [];
  const now = Date.now();
  chats.forEach(c => {
    const title = String(c.title || 'Чат').trim();
    const titleToks = projTokenize(title);
    const sumTxt = String(c.summary || '').trim();
    const sumToks = projTokenize(sumTxt);
    const allToks = new Set();
    titleToks.forEach(t => allToks.add(t));
    sumToks.forEach(t => allToks.add(t));

    const chunks = [];
    const msgs = c.messages;
    const baseTs = Number(c.updated) || now;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || typeof m !== 'object') continue;
      const raw = String(m.content || '').replace(/\s+/g, ' ').trim();
      if (!raw || isTrivialProjMsg(raw)) continue;
      const ts = Number(m.timestamp) || Math.max(0, baseTs - (msgs.length - 1 - i) * 60000);
      const role = m.role === 'assistant' ? 'ИИ' : 'Пользователь';
      // Длинные сообщения делим на фрагменты ~260 символов, чтобы не тянуть лишний текст
      if (raw.length <= 280) {
        const toks = projTokenize(raw);
        toks.forEach(t => allToks.add(t));
        chunks.push({ role, ts, text: raw, toks, isRev: PROJ_REVISION_RE.test(raw) });
      } else {
        for (let off = 0; off < raw.length; off += 230) {
          const piece = raw.slice(off, off + 260).trim();
          if (piece.length < 18) continue;
          const toks = projTokenize(piece);
          toks.forEach(t => allToks.add(t));
          chunks.push({ role, ts, text: (off > 0 ? '…' : '') + piece + (off + 260 < raw.length ? '…' : ''), toks, isRev: PROJ_REVISION_RE.test(piece) });
        }
      }
    }
    docs.push({ id: c.id, title, updated: baseTs, titleToks, sumToks, summary: sumTxt, allToks, chunks });
    docTokensList.push(allToks);
  });

  // IDF по всем чатам проекта
  const N = docs.length;
  const idf = new Map();
  qToks.forEach(tok => {
    let df = 0;
    for (let i = 0; i < docTokensList.length; i++) if (docTokensList[i].has(tok)) df++;
    if (df > 0) idf.set(tok, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  });
  if (!idf.size) return '';

  const ranked = [];
  docs.forEach(d => {
    let titleScore = 0;
    qToks.forEach(tok => {
      const w = idf.get(tok);
      if (!w) return;
      if (d.titleToks.has(tok)) titleScore += 2.6 * w;
      if (d.sumToks.has(tok)) titleScore += 1.6 * w;
    });

    const scoredChunks = [];
    d.chunks.forEach(ch => {
      let hitW = 0, hits = 0;
      qToks.forEach(tok => {
        const w = idf.get(tok);
        if (w && ch.toks.has(tok)) { hitW += w; hits++; }
      });
      if (!hits) return;
      // Не дублируем то, что уже содержится в summary или текущем окне
      if (existingToks && existingToks.size >= 4 && ch.toks.size >= 3 && projOverlap(ch.toks, existingToks) >= 0.72) {
        return;
      }
      const ageDays = Math.max(0, (now - ch.ts) / 86400000);
      const recBoost = 1 + 0.35 * Math.exp(-ageDays / 30);
      const score = hitW * (1 + hits * 0.2) * recBoost * (ch.isRev ? 1.35 : 1);
      scoredChunks.push({ role: ch.role, ts: ch.ts, text: ch.text, isRev: ch.isRev, score });
    });

    if (!titleScore && !scoredChunks.length) return;
    scoredChunks.sort((a, b) => b.score - a.score || b.ts - a.ts);
    const topChunks = scoredChunks.slice(0, 2);
    const docAgeDays = Math.max(0, (now - d.updated) / 86400000);
    const docRec = 1 + 0.25 * Math.exp(-docAgeDays / 30);
    const totalScore = (titleScore + topChunks.reduce((s, x) => s + x.score, 0) * 1.3) * docRec;
    ranked.push({ id: d.id, title: d.title, updated: d.updated, summary: d.summary, chunks: topChunks, score: totalScore });
  });

  if (!ranked.length) return '';
  ranked.sort((a, b) => b.score - a.score || b.updated - a.updated);

  const header = '[Релевантные выдержки из истории чатов проекта:]\n';
  const lines = [];
  let usedTok = projEstTokens(header);
  for (let i = 0; i < ranked.length && i < maxChats; i++) {
    const c = ranked[i];
    const parts = [];
    if (c.chunks.length) {
      c.chunks.forEach(ch => {
        const dt = fmtShortProjDate(ch.ts);
        const tag = dt ? ('[' + dt + (ch.isRev ? ', актуально' : '') + '] ') : (ch.isRev ? '[актуально] ' : '');
        parts.push(tag + ch.role + ': ' + ch.text);
      });
    } else if (c.summary) {
      parts.push(c.summary.slice(0, 220));
    }
    if (!parts.length) continue;
    const dStr = fmtShortProjDate(c.updated);
    const line = '«' + c.title + '»' + (dStr ? ' (' + dStr + ')' : '') + ': ' + parts.join(' | ');
    const lt = projEstTokens(line) + 1;
    if (usedTok + lt > maxTokens) {
      if (!lines.length && maxTokens - usedTok > 40) {
        const maxChars = Math.max(120, Math.floor((maxTokens - usedTok) * 2.2));
        lines.push(line.slice(0, maxChars - 1).trimEnd() + '…');
      }
      break;
    }
    lines.push(line);
    usedTok += lt;
  }
  return lines.length ? (header + lines.join('\n')) : '';
}

async function readProjectFileTextCached(pf) {
  if (!pf || !pf.id) return '';
  const cKey = pf.id + ':' + (pf.chars || 0) + ':' + (pf.size || 0);
  if (_projFileTextCache.has(cKey)) return _projFileTextCache.get(cKey);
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
  txt = String(txt || '').trim();
  if (_projFileTextCache.size > 40) {
    const first = _projFileTextCache.keys().next().value;
    if (first) _projFileTextCache.delete(first);
  }
  _projFileTextCache.set(cKey, txt);
  return txt;
}

/* Селективная подача файлов проекта: всегда компактный индекс, а содержимое — только релевантными чанками */
async function buildProjectFilesSection(proj, query, opts) {
  const pFiles = (proj && Array.isArray(proj.files)) ? proj.files : [];
  if (!pFiles.length) return '';
  const needFiles = !!(opts && opts.needFiles);
  const maxTokens = Math.max(80, Math.min(Number(opts && opts.maxTokens) || 1200, 4000));
  const qToks = (opts && opts.qToks instanceof Set) ? opts.qToks : projTokenize(query);
  const qLow = String(query || '').toLowerCase();

  const pointerLine = '[Файлы проекта: ' + pFiles.map(f => f.name).join(', ').slice(0, 420) + ']';
  if (!needFiles) return pointerLine;

  const remTok = maxTokens - projEstTokens(pointerLine) - 8;
  if (remTok < 60) return pointerLine;

  const chunks = [];
  for (let i = 0; i < pFiles.length; i++) {
    const f = pFiles[i];
    const txt = await readProjectFileTextCached(f);
    if (!txt) continue;
    const baseName = String(f.name || '').toLowerCase().replace(/\.[^.]+$/, '');
    const nameMatch = baseName.length >= 3 && qLow.indexOf(baseName) >= 0;
    const segLen = 520;
    for (let off = 0; off < txt.length; off += 460) {
      const piece = txt.slice(off, off + segLen).trim();
      if (!piece) continue;
      const toks = projTokenize(piece);
      let hits = 0;
      qToks.forEach(t => { if (toks.has(t)) hits++; });
      const score = (nameMatch ? 4 : 0) + hits * 1.8 + (off === 0 && opts.tier >= 3 ? 1.2 : 0);
      if (score > 0 || (opts.tier >= 3 && off === 0)) {
        chunks.push({ file: f.name, text: piece, score, off });
      }
      if (off > 14000) break;
    }
  }
  if (!chunks.length) return pointerLine;
  chunks.sort((a, b) => b.score - a.score || a.off - b.off);

  const out = [];
  let usedTok = 0;
  for (let i = 0; i < chunks.length && i < 6; i++) {
    const ch = chunks[i];
    const entry = '--- ' + ch.file + ' ---\n' + ch.text;
    const et = projEstTokens(entry) + 2;
    if (usedTok + et > remTok) {
      if (!out.length && remTok > 45) {
        const mc = Math.max(120, Math.floor(remTok * 2.2));
        out.push(entry.slice(0, mc - 1).trimEnd() + '…');
      }
      break;
    }
    out.push(entry);
    usedTok += et;
  }
  return out.length ? (pointerLine + '\n' + out.join('\n\n')) : pointerLine;
}

function trimTextToTokenBudget(text, maxTokens) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (projEstTokens(s) <= maxTokens) return s;
  let hi = s.length;
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (projEstTokens(s.slice(0, mid)) <= maxTokens - 2) lo = mid;
    else hi = mid - 1;
  }
  return lo > 16 ? (s.slice(0, lo).trimEnd() + '…') : '';
}

function estimateNaiveProjectTokens(proj, currentChatId) {
  let chars = 0;
  projectChats(proj.id).forEach(c => {
    if (!c || String(c.id) === String(currentChatId || '')) return;
    (c.messages || []).forEach(m => { chars += String((m && m.content) || '').length + 12; });
  });
  let fileChars = 0;
  (proj.files || []).forEach(f => { fileChars += Math.min(12000, Math.max(0, Number(f.chars) || 0)); });
  fileChars = Math.min(12000, fileChars);
  return Math.ceil((chars + fileChars) / 2.6);
}

/* Главная сборка контекста проекта (адаптивный лимит до 8000 токенов, кэш, дедупликация, 0 AI-вызовов) */
async function buildProjectContextBlock(pid, currentChatId, opts) {
  opts = opts || {};
  const proj = getProject(pid);
  if (!proj) return '';
  const query = String(opts.query || '').trim();
  const currentMsgs = Array.isArray(opts.currentMsgs) ? opts.currentMsgs : [];
  const d1Hist = String(opts.d1HistoryContext || '').trim();
  const existingCtxText = String(opts.existingContextText || '');

  const otherChats = projectChats(proj.id).filter(c => c && String(c.id) !== String(currentChatId || '') && Array.isArray(c.messages) && c.messages.length > 0);
  const newestChatTs = otherChats.reduce((mx, c) => Math.max(mx, Number(c.updated) || 0), 0);
  const projFp = [
    proj.id,
    proj.summaryVersion || 0,
    proj.summaryUpdated || 0,
    newestChatTs,
    (proj.files || []).map(f => f.id + ':' + (f.chars || 0)).join(',')
  ].join(':');
  const qNorm = query.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 200);
  const cacheKey = proj.id + '|' + projFp + '|' + String(currentChatId || '') + '|' + projShortHash(qNorm + '|' + d1Hist.slice(0, 120));

  const now = Date.now();
  const hit = _projCtxCache.get(cacheKey);
  if (hit && (now - hit.ts) < PROJ_CTX_CACHE_TTL) {
    _projCtxCache.delete(cacheKey);
    _projCtxCache.set(cacheKey, hit);
    recordProjectMemoryOp(proj.id, { cacheHit: true, savedTokensEst: hit.savedEst || 0 });
    return hit.text;
  }

  const plan = assessProjectQueryNeed(proj, query, currentMsgs);
  const maxTokens = Math.min(PROJ_CTX_MAX_TOKENS, plan.maxTokens);
  const sections = [];
  let usedTokens = 0;

  // 1. Компактное резюме проекта (всегда приоритетнее истории)
  let sumText = String(proj.summary || '').trim();
  if (!sumText && otherChats.length) {
    sumText = buildLocalProjectSummary(proj, currentChatId, 900);
  }
  if (sumText && plan.tier > 0) {
    const sumHeader = '[Сводка проекта «' + proj.name + '»:]\n';
    const sumBudget = Math.min(plan.tier === 1 ? 850 : 1200, Math.floor(maxTokens * 0.45));
    const clippedSum = trimTextToTokenBudget(sumText, Math.max(80, sumBudget - projEstTokens(sumHeader)));
    if (clippedSum) {
      const blk = sumHeader + clippedSum;
      sections.push(blk);
      usedTokens += projEstTokens(blk);
    }
  } else if (sumText && plan.tier === 0) {
    // На тривиальных сообщениях («ок», «привет») не тянем всю сводку — только короткий указатель
    const shortPtr = '[Проект «' + proj.name + '»: резюме доступно (' + projEstTokens(sumText) + ' ток.), не подгружено для простого запроса.]';
    sections.push(shortPtr);
    usedTokens += projEstTokens(shortPtr);
  }

  const existingToks = projTokenize([sumText, existingCtxText, currentMsgs.slice(-4).map(m => (m && m.content) || '').join(' ')].join('\n'));

  // 2. Файлы проекта: компактный указатель всегда + релевантные фрагменты при необходимости
  if (Array.isArray(proj.files) && proj.files.length) {
    const remForFiles = Math.max(80, Math.min(Math.floor((maxTokens - usedTokens) * 0.55), plan.tier >= 3 ? 3500 : 1400));
    const fBlock = await buildProjectFilesSection(proj, query, {
      needFiles: plan.needFiles,
      maxTokens: remForFiles,
      qToks: plan.qToks,
      tier: plan.tier
    });
    if (fBlock) {
      const ft = projEstTokens(fBlock);
      if (usedTokens + ft <= maxTokens) {
        sections.push(fBlock);
        usedTokens += ft;
      }
    }
  }

  // 3. Релевантные выдержки из истории чатов (ТОЛЬКО если резюме недостаточно или есть явный запрос к истории)
  if (plan.needHistory) {
    const remForHist = Math.max(0, maxTokens - usedTokens - 12);
    if (remForHist >= 90) {
      let histBlock = '';
      if (d1Hist) {
        histBlock = trimTextToTokenBudget(d1Hist, remForHist);
      } else if (otherChats.length) {
        histBlock = searchProjectChatsLocal(proj, currentChatId, query, {
          qToks: plan.qToks,
          maxTokens: remForHist,
          maxChats: plan.tier >= 3 ? 6 : 4,
          existingToks
        });
      }
      if (histBlock) {
        sections.push(histBlock);
        usedTokens += projEstTokens(histBlock);
      }
    }
  }

  let result = sections.join('\n\n').trim();
  if (projEstTokens(result) > PROJ_CTX_MAX_TOKENS) {
    result = trimTextToTokenBudget(result, PROJ_CTX_MAX_TOKENS);
  }
  const builtTokens = projEstTokens(result);
  const naiveTokens = estimateNaiveProjectTokens(proj, currentChatId);
  const savedEst = Math.max(0, naiveTokens - builtTokens);

  if (_projCtxCache.size >= PROJ_CTX_CACHE_MAX) {
    const oldest = _projCtxCache.keys().next().value;
    if (oldest) _projCtxCache.delete(oldest);
  }
  _projCtxCache.set(cacheKey, { text: result, tokens: builtTokens, savedEst, ts: now });
  recordProjectMemoryOp(proj.id, { localOp: true, savedTokensEst: savedEst });

  if (window.ContextEngine && typeof ContextEngine.logContextMetrics === 'function') {
    ContextEngine.logContextMetrics('project_context', {
      project: proj.name,
      tier: plan.tier,
      budget: maxTokens,
      built_tokens: builtTokens,
      naive_tokens: naiveTokens,
      saved_tokens: savedEst,
      need_history: plan.needHistory,
      need_files: plan.needFiles,
      used_d1: !!d1Hist
    });
  }
  return result;
}

/* Локальная компактная сборка сводки (0 AI-вызовов, fallback и первичный бутстрап) */
function buildLocalProjectSummary(proj, excludeChatId, maxChars) {
  if (!proj) return '';
  const lim = Math.max(400, Math.min(Number(maxChars) || 1800, PROJ_SUMMARY_MAX_CHARS));
  const all = projectChats(proj.id).filter(c => {
    if (!c) return false;
    if (excludeChatId && String(c.id) === String(excludeChatId)) return false;
    return Array.isArray(c.messages) && c.messages.length > 0;
  }).slice(0, 10);
  if (!all.length) return '';
  const sections = [];
  all.forEach(c => {
    const lines = [];
    const title = String(c.title || 'Без названия').replace(/\s+/g, ' ').trim();
    const sum = String(c.summary || '').trim();
    if (sum) {
      lines.push(sum.length > 260 ? sum.slice(0, 259).trimEnd() + '…' : sum);
    } else {
      const msgs = c.messages.filter(m => m && m.content && !isTrivialProjMsg(m.content));
      const picked = msgs.length > 4 ? msgs.slice(0, 1).concat(msgs.slice(-3)) : msgs;
      picked.forEach(m => {
        const role = m.role === 'assistant' ? 'ИИ' : 'Пользователь';
        const txt = String(m.content || '').replace(/\s+/g, ' ').trim();
        if (txt) lines.push('- ' + role + ': ' + (txt.length > 130 ? txt.slice(0, 129).trimEnd() + '…' : txt));
      });
    }
    if (lines.length) sections.push('### ' + title + '\n' + lines.join('\n'));
  });
  const joined = sections.join('\n\n').trim();
  return joined.length > lim ? joined.slice(0, lim - 1).trimEnd() + '…' : joined;
}

function mergeProjectSummaryLocalClient(prevSummary, deltaItems, maxLen) {
  const lim = Math.max(500, Math.min(Number(maxLen) || 2200, PROJ_SUMMARY_MAX_CHARS));
  const existing = String(prevSummary || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const out = existing.slice();
  const seen = existing.map(l => projTokenize(l));
  (Array.isArray(deltaItems) ? deltaItems : []).forEach(item => {
    const raw = typeof item === 'string' ? item : ((item && item.content) || '');
    const clean = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!clean || isTrivialProjMsg(clean)) return;
    const line = clean.startsWith('-') ? clean : ('- ' + clean);
    const toks = projTokenize(line);
    if (toks.size >= 2 && seen.some(st => projOverlap(toks, st) >= 0.72)) return;
    out.push(line);
    seen.push(toks);
  });
  if (!out.length) return '';
  let joined = out.join('\n');
  while (joined.length > lim && out.length > 2) {
    const dropIdx = out.findIndex(l => !l.startsWith('#'));
    if (dropIdx >= 0) out.splice(dropIdx, 1);
    else out.shift();
    joined = out.join('\n');
  }
  return joined.length > lim ? joined.slice(0, lim - 1).trimEnd() + '…' : joined;
}

function collectProjectDeltaMessages(proj, fallbackAll) {
  const pending = Array.isArray(proj.summaryPending) ? proj.summaryPending : [];
  if (pending.length && !fallbackAll) {
    const out = [];
    pending.forEach(item => {
      const prefix = item.ct ? ('[' + item.ct + '] ') : '';
      if (item.u) out.push({ role: 'user', content: prefix + item.u });
      if (item.a) out.push({ role: 'assistant', content: item.a.slice(0, 260) });
    });
    return out.slice(-18);
  }
  const chats = projectChats(proj.id).filter(c => c && Array.isArray(c.messages) && c.messages.length > 0).slice(0, 10);
  const out = [];
  chats.forEach(c => {
    const t = String(c.title || 'Без названия').trim();
    if (c.summary) {
      out.push({ role: 'user', content: '[' + t + '] Резюме чата: ' + c.summary.slice(0, 380) });
      return;
    }
    c.messages.filter(m => m && m.content && !isTrivialProjMsg(m.content)).slice(-4).forEach(m => {
      out.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: (m.role === 'assistant' ? '' : ('[' + t + '] ')) + String(m.content).replace(/\s+/g, ' ').trim().slice(0, 220)
      });
    });
  });
  return out.slice(-18);
}

function isSignificantProjectTurn(proj, userText, assistantText) {
  const u = String(userText || '').trim();
  const a = String(assistantText || '').trim();
  const explicit = EXPLICIT_SUM_EDIT_RE.test(u);
  if (explicit) return { significant: true, explicit: true, salience: 10 };
  if (isTrivialProjMsg(u) && a.length < 180) return { significant: false, explicit: false, salience: 0 };
  if (u.length < 18 && a.length < 120) return { significant: false, explicit: false, salience: 0 };
  // Если это повтор уже имеющихся в резюме сведений — пропускаем
  if (proj && proj.summary && !PROJ_REVISION_RE.test(u)) {
    const qToks = projTokenize(u);
    if (qToks.size >= 4 && projOverlap(qToks, proj.summary) >= 0.85 && a.length < 220) {
      return { significant: false, explicit: false, salience: 0 };
    }
  }
  const salience = (PROJ_REVISION_RE.test(u) ? 3 : 0) + (/\d/.test(u) ? 1.5 : 0) + (u.length >= 60 ? 1.5 : 0.8) + (a.length >= 250 ? 1 : 0);
  return { significant: salience >= 1.5, explicit: false, salience };
}

function pickCheapByokProjectModel(activeModelSpec) {
  if (!window.ContextEngine || typeof ContextEngine.pickBackgroundSummaryModel !== 'function') return null;
  const pick = ContextEngine.pickBackgroundSummaryModel(activeModelSpec || (cur && cur.model) || '');
  const cand = pick && pick.byokCandidate;
  if (!cand) return null;
  // Используем BYOK-модель для суммаризации только если она дешёвая/бесплатная
  if (cand.score > 28) return null;
  return cand;
}

async function runProjectDeltaUpdate(proj, opts) {
  opts = opts || {};
  if (!proj) return '';
  const pid = String(proj.id);
  const deltaMsgs = collectProjectDeltaMessages(proj, !!opts.fullRefresh);
  if (!deltaMsgs.length) return String(proj.summary || '');

  const deltaHash = projShortHash((proj.summary || '').slice(0, 200) + '|' + deltaMsgs.map(m => m.content).join('\n'));
  if (!opts.force && deltaHash === proj.summaryHash) {
    recordProjectMemoryOp(pid, { skipped: true });
    return String(proj.summary || '');
  }

  let newSum = '';
  let usedModel = 'local';
  let usedEngine = 'local';
  let pin = 0, pout = 0, costUsd = 0;

  if (opts.allowAI) {
    const sysMsg =
      'Ты обновляешь компактное резюме проекта «' + proj.name + '» на русском языке (максимум 1800 символов). ' +
      'Сохрани неизменившиеся важные пункты из текущего резюме. Обнови или замени устаревшие решения новыми. ' +
      'Добавь ТОЛЬКО устойчивые факты, решения, требования, имена файлов и открытые задачи. ' +
      'Игнорируй приветствия, повторы и временные детали. Разделы: ## Цель, ## Решения и факты, ## Задачи. ' +
      (opts.explicitInstruction ? ('Выполни просьбу пользователя по обновлению сводки: «' + opts.explicitInstruction.slice(0, 220) + '». ') : '') +
      'Если значимых изменений нет — ответь строго: NO_CHANGES';
    const userMsg = (proj.summary ? ('ТЕКУЩЕЕ РЕЗЮМЕ:\n' + proj.summary + '\n\n') : '') +
      'НОВЫЕ СООБЩЕНИЯ (ДЕЛЬТА):\n' + deltaMsgs.map(m => (m.role === 'assistant' ? 'Ассистент: ' : 'Пользователь: ') + m.content).join('\n').slice(0, 3600);

    try {
      if (!opts.isByok && tg && tg.initData && typeof isAvail === 'function' && isAvail('managed')) {
        const pick = (window.ContextEngine && typeof ContextEngine.pickBackgroundSummaryModel === 'function')
          ? ContextEngine.pickBackgroundSummaryModel(opts.activeModelSpec || '')
          : { preferredCloudModels: [] };
        const r = await cloudJson('POST', '/memory/summarize', {
          scope: 'project',
          project_id: pid,
          project_name: proj.name,
          chat_id: 'proj_' + pid,
          prev_summary: String(proj.summary || '').slice(0, PROJ_SUMMARY_MAX_CHARS),
          covered_count: deltaMsgs.length,
          messages: deltaMsgs,
          exclude_model: String(opts.activeModelSpec || ''),
          preferred_models: (pick && pick.preferredCloudModels) || [],
          is_byok: false
        });
        if (r && r.ok) {
          usedEngine = r.engine || 'cloud';
          usedModel = r.model || 'cloud';
          if (r.usage) {
            pin = Math.max(0, Number(r.usage.prompt_tokens) || 0);
            pout = Math.max(0, Number(r.usage.completion_tokens) || 0);
            costUsd = Math.max(0, Number(r.usage.cost_usd) || 0);
          }
          if (r.unchanged) {
            newSum = String(proj.summary || '');
          } else if (r.summary && r.summary.trim().length >= 16) {
            newSum = r.summary.trim().slice(0, PROJ_SUMMARY_MAX_CHARS);
          }
        }
      } else if (typeof callByokSummarizeDetailed === 'function') {
        const cand = opts.force
          ? ((window.ContextEngine && ContextEngine.pickBackgroundSummaryModel(opts.activeModelSpec || '').byokCandidate) || null)
          : pickCheapByokProjectModel(opts.activeModelSpec);
        if (cand) {
          const res = await callByokSummarizeDetailed(cand, sysMsg, userMsg, 420);
          if (res && res.text) {
            usedEngine = 'byok';
            usedModel = res.model || cand.model;
            pin = res.promptTokens || 0;
            pout = res.completionTokens || 0;
            costUsd = estimateClientModelCostUsd(usedModel, pin, pout);
            if (/^NO_CHANGES[.!]?$/i.test(res.text.trim())) {
              newSum = String(proj.summary || '');
            } else if (res.text.trim().length >= 16) {
              newSum = res.text.trim().slice(0, PROJ_SUMMARY_MAX_CHARS);
            }
          }
        }
      }
    } catch (e) {}
  }

  if (!newSum && usedEngine === 'local') {
    newSum = mergeProjectSummaryLocalClient(proj.summary || '', deltaMsgs, 2200) || buildLocalProjectSummary(proj, '', 1800);
  }

  const live = getProject(pid);
  if (live) {
    if (newSum && newSum !== live.summary) {
      live.summary = newSum.slice(0, PROJ_SUMMARY_MAX_CHARS);
      live.summaryVersion = (Number(live.summaryVersion) || 0) + 1;
    }
    live.summaryUpdated = Date.now();
    live.summaryHash = deltaHash;
    live.summaryDirtyMsgs = 0;
    live.summaryDirtyChars = 0;
    live.summaryPending = [];
    if (usedEngine !== 'local') live.summaryAiUpdated = Date.now();
    invalidateProjectCtxCache(pid);
    recordProjectMemoryOp(pid, {
      promptTokens: pin,
      completionTokens: pout,
      costUsd,
      aiCall: usedEngine !== 'local',
      localOp: usedEngine === 'local'
    });
    if (typeof save === 'function') save();
    const pfPg = $('#projFilesPage');
    if (pfPg && pfPg.classList.contains('open') && String(activeProjectId) === pid) {
      renderProjectFilesPage();
    }
  }
  return newSum;
}

async function rebuildProjectSummary(proj, opts) {
  const o = typeof opts === 'boolean' ? { allowAI: opts, force: true, fullRefresh: true } : Object.assign({ allowAI: true, force: true, fullRefresh: true }, opts || {});
  if (!proj) return '';
  return await runProjectDeltaUpdate(proj, o);
}

/* Пакетное экономное обновление: НЕ запускает суммаризацию после каждого сообщения */
function scheduleProjectSummarize(pid, triggerChat, isByok, activeModelSpec, turnMeta) {
  if (!pid) return;
  const proj = getProject(pid);
  if (!proj || proj.summaryAuto === false) return;
  const key = String(proj.id);

  const uTxt = turnMeta && typeof turnMeta.userText === 'string'
    ? turnMeta.userText
    : '';
  const aTxt = turnMeta && typeof turnMeta.assistantText === 'string'
    ? turnMeta.assistantText
    : '';

  const sal = isSignificantProjectTurn(proj, uTxt, aTxt);
  if (!sal.significant) {
    recordProjectMemoryOp(key, { skipped: true });
    return;
  }

  // Копим компактную дельту вместо пересчёта всего проекта
  if (!Array.isArray(proj.summaryPending)) proj.summaryPending = [];
  proj.summaryPending.push({
    cid: triggerChat ? String(triggerChat.id || '') : '',
    ct: triggerChat ? String(triggerChat.title || '').slice(0, 60) : '',
    u: String(uTxt || '').replace(/\s+/g, ' ').trim().slice(0, 360),
    a: String(aTxt || '').replace(/\s+/g, ' ').trim().slice(0, 360),
    ts: Date.now(),
    sal: sal.salience
  });
  if (proj.summaryPending.length > 12) proj.summaryPending = proj.summaryPending.slice(-12);
  proj.summaryDirtyMsgs = (Number(proj.summaryDirtyMsgs) || 0) + 1;
  proj.summaryDirtyChars = (Number(proj.summaryDirtyChars) || 0) + uTxt.length + Math.min(360, aTxt.length);
  invalidateProjectCtxCache(key);

  const distinctChats = new Set(proj.summaryPending.map(x => x.cid).filter(Boolean)).size;
  const batchReady = proj.summaryDirtyMsgs >= PROJ_BATCH_MIN_MSGS ||
    proj.summaryDirtyChars >= PROJ_BATCH_MIN_CHARS ||
    distinctChats >= 2;
  const cooldownOk = sal.explicit || (Date.now() - (Number(proj.summaryAiUpdated) || 0)) >= PROJ_AI_COOLDOWN_MS;

  if ((!sal.explicit && (!batchReady || !cooldownOk)) || _projSumInFlight.has(key)) {
    if (typeof saveLocalOnly === 'function') saveLocalOnly();
    return;
  }

  _projSumInFlight.add(key);
  setTimeout(async () => {
    try {
      const live = getProject(key);
      if (!live || live.summaryAuto === false) return;
      await runProjectDeltaUpdate(live, {
        allowAI: true,
        isByok: !!isByok,
        activeModelSpec: String(activeModelSpec || ''),
        force: sal.explicit,
        explicitInstruction: sal.explicit ? uTxt : ''
      });
    } catch (e) {}
    finally { _projSumInFlight.delete(key); }
  }, 600);
}

/* ---------- Страница «Файлы и контекст проекта» (#projFilesPage — квадраты в 3 колонки) ---------- */
function openProjectFilesPage(pid) {
  const p = getProject(pid || activeProjectId);
  if (!p) return;
  activeProjectId = String(p.id);
  const pg = $('#projFilesPage');
  if (!pg) return;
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
}

function fileExtLabel(name, kind) {
  const m = /\.([a-z0-9]{1,6})$/i.exec(String(name || '').trim());
  if (m) return m[1].toUpperCase();
  if (kind === 'image') return 'IMG';
  if (kind === 'doc') return 'DOC';
  return 'FILE';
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
  const sumMeta = p.summaryUpdated
    ? fmtProjTime(p.summaryUpdated)
    : pluralChats(chatsCnt);

  const sumTile =
    '<div class="pf-tile is-sum" data-pfa="view-sum" role="button" tabindex="0" aria-label="Открыть сводку summary.md">' +
      '<div class="pf-tile-body">' +
        '<span class="pf-tile-ic">' + ic('book', 20) + '</span>' +
        '<span class="pf-tile-ext">MD</span>' +
        '<span class="pf-tile-name">summary.md</span>' +
        '<span class="pf-tile-meta">' + esc(sumMeta) + '</span>' +
      '</div>' +
    '</div>';

  const pFileTiles = pFiles.map(f =>
    '<div class="pf-tile" data-pfid="' + esc(f.id) + '">' +
      '<button type="button" class="pf-tile-del" data-pfa="del-pf" aria-label="Удалить файл">' + ic('x', 13) + '</button>' +
      '<div class="pf-tile-body" data-pfa="view-pf">' +
        '<span class="pf-tile-ic">' + ic(f.kind === 'image' ? 'img' : 'file', 20) + '</span>' +
        '<span class="pf-tile-ext">' + esc(fileExtLabel(f.name, f.kind)) + '</span>' +
        '<span class="pf-tile-name">' + esc(f.name) + '</span>' +
        '<span class="pf-tile-meta">' + esc(typeof fmtSize === 'function' ? fmtSize(f.size) : (f.size + ' Б')) + '</span>' +
      '</div>' +
    '</div>'
  ).join('');

  const cFilesHtml = chatFiles.length
    ? '<div class="pf-sec-lbl"><span>Файлы из чатов проекта</span><span>' + chatFiles.length + '</span></div>' +
      '<div class="pf-grid">' +
      chatFiles.map(f =>
        '<div class="pf-tile" data-cid="' + esc(f.chatId) + '" data-pfa="open-chat">' +
          '<div class="pf-tile-body">' +
            '<span class="pf-tile-ic">' + ic(f.kind === 'image' ? 'img' : 'file', 20) + '</span>' +
            '<span class="pf-tile-ext">' + esc(fileExtLabel(f.name, f.kind)) + '</span>' +
            '<span class="pf-tile-name">' + esc(f.name) + '</span>' +
            '<span class="pf-tile-meta">' + esc(f.chatTitle) + '</span>' +
          '</div>' +
        '</div>'
      ).join('') +
      '</div>'
    : '';

  body.innerHTML =
    '<div class="pf-sec-lbl"><span>Файлы и контекст (' + pFiles.length + '/20)</span><button type="button" class="pf-add-btn" data-pfa="add-file">' + ic('plus', 14) + '<span>Добавить</span></button></div>' +
    '<div class="pf-grid">' + sumTile + pFileTiles + '</div>' +
    cFilesHtml;
}

function previewProjectSummary(p) {
  if (!p) return;
  const txt = String(p.summary || '').trim();
  const u = ensureProjectMemoryUsage();
  const bp = (u.byProject && u.byProject[String(p.id)]) || { promptTokens: 0, completionTokens: 0, costUsd: 0, aiCalls: 0, localOps: 0, cacheHits: 0, skippedUpdates: 0, savedTokensEst: 0 };
  const totalTok = (bp.promptTokens || 0) + (bp.completionTokens || 0);
  const costStr = '$' + Number(bp.costUsd || 0).toFixed(4);
  const statsHtml =
    '<div class="pf-mem-stats">' +
      '<span>ИИ: ' + (bp.aiCalls || 0) + '</span>' +
      '<span>Лок.: ' + (bp.localOps || 0) + '</span>' +
      '<span>Кэш: ' + (bp.cacheHits || 0) + '</span>' +
      '<span>Ток.: ' + totalTok + '</span>' +
      '<span>' + esc(costStr) + '</span>' +
    '</div>';
  const d = $('#dlg');
  d.classList.remove('context');
  d.innerHTML =
    '<div class="dcard proj-ed" role="dialog" aria-modal="true">' +
      '<h4 style="display:flex;align-items:center;gap:8px">summary.md <span class="pf-badge">v' + (Number(p.summaryVersion) || 0) + '</span></h4>' +
      '<pre class="pf-preview">' + esc(txt || 'Сводка пока не сформирована. Она обновляется пакетно по мере накопления значимых сведений в чатах проекта.') + '</pre>' +
      '<p class="pf-ro-note">Только для чтения. Чтобы изменить вручную, попросите ИИ в чате проекта (например: «обнови сводку проекта: …»).</p>' +
      statsHtml +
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
    invalidateProjectCtxCache(p.id);
    p.updated = Date.now();
    saveProjectsState();
    toast(added === 1 ? 'Файл добавлен в проект' : ('Добавлено файлов: ' + added));
  }
}

async function previewProjectFile(pf) {
  if (!pf || !pf.id) return;
  const txt = await readProjectFileTextCached(pf);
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
  if (projSumRefreshBtn) {
    projSumRefreshBtn.addEventListener('click', async () => {
      const p = getProject(activeProjectId);
      if (!p) return;
      projSumRefreshBtn.classList.add('spin');
      try {
        await rebuildProjectSummary(p, { allowAI: true, force: true, fullRefresh: true });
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
    pfBody.addEventListener('click', async e => {
      const p = getProject(activeProjectId);
      if (!p) return;
      const actEl = e.target.closest('[data-pfa]');
      if (!actEl) return;
      const act = actEl.dataset.pfa;
      if (act === 'view-sum') {
        previewProjectSummary(p);
      } else if (act === 'add-file') {
        if (projFileInp) projFileInp.click();
      } else if (act === 'view-pf') {
        const row = actEl.closest('[data-pfid]');
        const pf = row && Array.isArray(p.files) ? p.files.find(x => String(x.id) === String(row.dataset.pfid)) : null;
        if (pf) previewProjectFile(pf);
      } else if (act === 'del-pf') {
        e.stopPropagation();
        const row = actEl.closest('[data-pfid]');
        const fid = row ? String(row.dataset.pfid) : '';
        if (!fid) return;
        p.files = (p.files || []).filter(x => String(x.id) !== fid);
        if (typeof fileDel === 'function') fileDel(typeof txtKey === 'function' ? [fid, txtKey(fid)] : [fid]);
        Array.from(_projFileTextCache.keys()).forEach(k => { if (k.startsWith(fid + ':')) _projFileTextCache.delete(k); });
        invalidateProjectCtxCache(p.id);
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

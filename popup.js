const STORAGE_KEYS = {
  SCOPE: "exportScope",
  INCLUDE_PINNED: "includePinned",
  BACKUP_MODE: "backupMode",
};

const el = (id) => document.getElementById(id);

/** listFocus: which meaning the single checkbox column has */
let listFocus = "group";
/** Sets of tab ids for Pick backup and for grouping */
const backupSel = new Set();
const groupSel = new Set();
let backupBulkInitDone = false;
let prevTabIds = new Set();
let lastTabsSnapshot = [];
let lastCurrentWinId = null;

/** Popup pages cannot use file://, chrome://, etc. as <img src> (blocked by the browser). */
function safeFaviconUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "data:") {
      return url;
    }
    return "";
  } catch {
    return "";
  }
}

async function loadSettings() {
  const data = await chrome.storage.sync.get({
    [STORAGE_KEYS.SCOPE]: "window",
    [STORAGE_KEYS.INCLUDE_PINNED]: true,
    [STORAGE_KEYS.BACKUP_MODE]: "all",
  });
  return data;
}

function applyScopeUI(scope) {
  el("btnWindow").classList.toggle("is-active", scope === "window");
  el("btnAll").classList.toggle("is-active", scope === "all");
  el("scopeHint").textContent = scope === "all" ? "All windows" : "This window";
}

function isBackupPickMode() {
  return el("btnBackupPick").classList.contains("is-active");
}

function applyListFocusUI() {
  el("btnListFocusBackup").classList.toggle("is-active", listFocus === "backup");
  el("btnListFocusGroup").classList.toggle("is-active", listFocus === "group");
  el("tabsUnified").dataset.listFocus = listFocus;
  updateTabsUnifiedHint();
}

function updateTabsUnifiedHint() {
  const h = el("tabsUnifiedHint");
  if (!h) return;
  if (listFocus === "backup" && isBackupPickMode()) {
    h.textContent = "Checkboxes: include in export (Pick mode).";
  } else if (listFocus === "group") {
    h.textContent = "Checkboxes: select tabs for Create / Ungroup (active window).";
  } else {
    h.textContent = "Turn Backup to Pick, then choose List → Backup to select export rows.";
  }
}

function applyBackupModeUI(mode) {
  el("btnBackupAll").classList.toggle("is-active", mode === "all");
  el("btnBackupPick").classList.toggle("is-active", mode === "pick");
  el("includePinnedWrap").hidden = mode === "pick";
  el("tabsUnified").dataset.backupMode = mode;
  if (mode === "all") {
    backupSel.clear();
    backupBulkInitDone = false;
    prevTabIds = new Set();
    if (listFocus === "backup") listFocus = "group";
  } else {
    backupBulkInitDone = false;
    listFocus = "backup";
  }
  applyListFocusUI();
  el("btnListFocusBackup").disabled = !isBackupPickMode();
  if (mode === "all") updateExportButtonState();
}

function setGroupingStatus(message, kind) {
  const s = el("groupingStatus");
  s.textContent = message || "";
  s.className = "grouping-status";
  if (kind === "success") s.classList.add("is-success");
  if (kind === "error") s.classList.add("is-error");
}

function syncBackupSelections(tabIds) {
  if (!isBackupPickMode()) {
    backupSel.clear();
    backupBulkInitDone = false;
    prevTabIds = new Set(tabIds);
    return;
  }
  const cur = new Set(tabIds);
  for (const id of [...backupSel]) if (!cur.has(id)) backupSel.delete(id);
  if (!backupBulkInitDone && tabIds.length) {
    tabIds.forEach((id) => backupSel.add(id));
    backupBulkInitDone = true;
  } else {
    for (const id of tabIds) {
      if (!prevTabIds.has(id)) backupSel.add(id);
    }
  }
  prevTabIds = new Set(tabIds);
}

function syncGroupSelections(tabIds) {
  const cur = new Set(tabIds);
  for (const id of [...groupSel]) if (!cur.has(id)) groupSel.delete(id);
}

function getExportSelectedIds() {
  if (!isBackupPickMode()) return [];
  return [...backupSel];
}

function updateExportButtonState() {
  const btn = el("exportBtn");
  const hint = el("exportHint");
  if (!isBackupPickMode()) {
    btn.disabled = false;
    if (hint) hint.hidden = true;
    return;
  }
  const n = getExportSelectedIds().length;
  btn.disabled = n === 0;
  if (hint) hint.hidden = n > 0;
}

async function refreshPreview() {
  el("statusLine").textContent = "";
  el("statusLine").className = "status";
  const payload = { action: "preview" };
  if (isBackupPickMode()) {
    payload.tabIds = getExportSelectedIds();
  }
  const res = await chrome.runtime.sendMessage(payload);
  if (!res?.ok) {
    el("statTabs").textContent = "—";
    el("statGroups").textContent = "—";
    el("groupList").innerHTML = "";
    el("emptyState").hidden = false;
    el("statusLine").textContent = res?.error || "Could not load tabs.";
    el("statusLine").classList.add("is-error");
    return;
  }
  el("statTabs").textContent = String(res.tabCount);
  el("statGroups").textContent = String(res.folders.length);
  const list = el("groupList");
  list.innerHTML = "";
  const empty = res.folders.length === 0 || res.tabCount === 0;
  el("emptyState").hidden = !empty;
  for (const f of res.folders) {
    const li = document.createElement("li");
    li.className = "group-row";
    li.innerHTML = `<span class="group-row__name" title="${escapeAttr(f.name)}">${escapeHtml(
      f.name
    )}</span><span class="group-row__meta">${f.count} URL${f.count === 1 ? "" : "s"}</span>`;
    list.appendChild(li);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/'/g, "&#39;");
}

function getPickerSelectedIds() {
  return [...groupSel].filter((id) =>
    lastTabsSnapshot.some((t) => t.id === id && t.windowId === lastCurrentWinId)
  );
}

function getPickerSelectedTabsMeta() {
  const selected = [];
  el("unifiedTabList").querySelectorAll(".tab-pick__row--unified").forEach((row) => {
    const cb = row.querySelector("input.tab-pick__cb");
    if (!cb?.checked || cb.disabled) return;
    const gid = Number(row.dataset.groupId);
    selected.push({
      tabId: Number(row.dataset.tabId),
      groupId: Number.isNaN(gid) ? -1 : gid,
    });
  });
  return selected;
}

function updateGroupingButtons() {
  const selected = getPickerSelectedIds();
  const meta = getPickerSelectedTabsMeta();
  const canCreate = selected.length >= 2;
  const canUngroup = meta.some((m) => m.groupId !== -1);
  el("createGroupBtn").disabled = !canCreate;
  el("ungroupBtn").disabled = !canUngroup;
}

function showCheckboxColumn() {
  if (listFocus === "group") return true;
  return listFocus === "backup" && isBackupPickMode();
}

async function refreshUnifiedTabList() {
  const settings = await loadSettings();
  const scope = settings[STORAGE_KEYS.SCOPE];
  const q = scope === "all" ? {} : { currentWindow: true };
  const tabs = await chrome.tabs.query(q);
  tabs.sort((a, b) => {
    if (a.windowId !== b.windowId) return a.windowId - b.windowId;
    return a.index - b.index;
  });
  const tabIds = tabs.map((t) => t.id);
  const cw = await chrome.windows.getCurrent();
  const currentWinId = cw.id;
  lastCurrentWinId = currentWinId;
  lastTabsSnapshot = tabs;

  syncBackupSelections(tabIds);
  syncGroupSelections(tabIds);

  const groupIds = [...new Set(tabs.filter((t) => t.groupId !== -1).map((t) => t.groupId))];
  const titleById = new Map();
  await Promise.all(
    groupIds.map(async (gid) => {
      try {
        const g = await chrome.tabGroups.get(gid);
        titleById.set(gid, g.title || "Group");
      } catch {
        titleById.set(gid, "Group");
      }
    })
  );

  const ul = el("unifiedTabList");
  ul.innerHTML = "";
  const showCb = showCheckboxColumn();

  for (const t of tabs) {
    const li = document.createElement("li");
    li.className = "tab-pick__row tab-pick__row--unified";
    li.dataset.tabId = String(t.id);
    li.dataset.groupId = String(t.groupId ?? -1);

    if (showCb) {
      const wrap = document.createElement("span");
      wrap.className = "tab-pick__cb-wrap";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "tab-pick__cb";
      cb.dataset.tabId = String(t.id);
      const canGroup = t.windowId === currentWinId;
      if (listFocus === "group") {
        cb.checked = groupSel.has(t.id);
        cb.disabled = !canGroup;
        if (!canGroup) cb.title = "Switch to that window to select this tab for grouping.";
        cb.setAttribute("aria-label", "Select for group");
        cb.addEventListener("change", () => {
          if (cb.checked) groupSel.add(t.id);
          else groupSel.delete(t.id);
          updateGroupingButtons();
        });
      } else {
        cb.checked = backupSel.has(t.id);
        cb.disabled = false;
        cb.setAttribute("aria-label", "Include in backup");
        cb.addEventListener("change", () => {
          if (cb.checked) backupSel.add(t.id);
          else backupSel.delete(t.id);
          updateExportButtonState();
          void refreshPreview();
        });
      }
      wrap.appendChild(cb);
      li.appendChild(wrap);
    }

    const fav = document.createElement("img");
    fav.className = "tab-pick__ico";
    fav.alt = "";
    const favSrc = safeFaviconUrl(t.favIconUrl);
    if (favSrc) fav.src = favSrc;
    else fav.classList.add("is-hidden");
    fav.addEventListener("error", () => fav.classList.add("is-hidden"));

    const main = document.createElement("div");
    main.className = "tab-pick__main";
    const title = document.createElement("span");
    title.className = "tab-pick__title";
    title.textContent = t.title || "Untitled";
    const url = document.createElement("span");
    url.className = "tab-pick__url";
    let host = (t.pendingUrl || t.url || "").replace(/^https?:\/\//, "");
    if (scope === "all") {
      host = `W${t.windowId} · ${host}`;
    }
    url.textContent = host;
    main.appendChild(title);
    main.appendChild(url);

    const chip = document.createElement("span");
    chip.className = "tab-pick__chip";
    if (t.groupId === -1) {
      chip.textContent = "—";
    } else {
      chip.classList.add("is-grouped");
      const gt = titleById.get(t.groupId) || "Group";
      chip.textContent = gt.length > 14 ? `${gt.slice(0, 12)}…` : gt;
      chip.title = gt;
    }

    li.appendChild(fav);
    li.appendChild(main);
    li.appendChild(chip);
    ul.appendChild(li);
  }

  updateExportButtonState();
  updateGroupingButtons();
}

async function init() {
  const settings = await loadSettings();
  applyScopeUI(settings[STORAGE_KEYS.SCOPE]);
  el("includePinned").checked = settings[STORAGE_KEYS.INCLUDE_PINNED] !== false;
  applyBackupModeUI(settings[STORAGE_KEYS.BACKUP_MODE] === "pick" ? "pick" : "all");

  el("btnWindow").addEventListener("click", async () => {
    await chrome.storage.sync.set({ [STORAGE_KEYS.SCOPE]: "window" });
    applyScopeUI("window");
    await refreshUnifiedTabList();
    await refreshPreview();
  });
  el("btnAll").addEventListener("click", async () => {
    await chrome.storage.sync.set({ [STORAGE_KEYS.SCOPE]: "all" });
    applyScopeUI("all");
    await refreshUnifiedTabList();
    await refreshPreview();
  });
  el("includePinned").addEventListener("change", async () => {
    await chrome.storage.sync.set({ [STORAGE_KEYS.INCLUDE_PINNED]: el("includePinned").checked });
    await refreshPreview();
  });

  el("btnBackupAll").addEventListener("click", async () => {
    await chrome.storage.sync.set({ [STORAGE_KEYS.BACKUP_MODE]: "all" });
    applyBackupModeUI("all");
    await refreshUnifiedTabList();
    await refreshPreview();
  });
  el("btnBackupPick").addEventListener("click", async () => {
    await chrome.storage.sync.set({ [STORAGE_KEYS.BACKUP_MODE]: "pick" });
    applyBackupModeUI("pick");
    await refreshUnifiedTabList();
    await refreshPreview();
  });

  el("btnListFocusBackup").addEventListener("click", async () => {
    listFocus = "backup";
    applyListFocusUI();
    await refreshUnifiedTabList();
    if (isBackupPickMode()) await refreshPreview();
  });
  el("btnListFocusGroup").addEventListener("click", async () => {
    listFocus = "group";
    applyListFocusUI();
    await refreshUnifiedTabList();
  });

  el("bulkAll").addEventListener("click", async () => {
    if (listFocus === "backup" && isBackupPickMode()) {
      lastTabsSnapshot.forEach((t) => backupSel.add(t.id));
    } else if (listFocus === "group") {
      lastTabsSnapshot
        .filter((t) => t.windowId === lastCurrentWinId)
        .forEach((t) => groupSel.add(t.id));
    }
    await refreshUnifiedTabList();
    if (listFocus === "backup" && isBackupPickMode()) await refreshPreview();
  });
  el("bulkNone").addEventListener("click", async () => {
    if (listFocus === "backup" && isBackupPickMode()) {
      lastTabsSnapshot.forEach((t) => backupSel.delete(t.id));
    } else if (listFocus === "group") {
      groupSel.clear();
    }
    await refreshUnifiedTabList();
    if (listFocus === "backup" && isBackupPickMode()) await refreshPreview();
  });

  el("createGroupBtn").addEventListener("click", async () => {
    const ids = getPickerSelectedIds();
    if (ids.length < 2) {
      setGroupingStatus("Select at least two tabs.", "error");
      return;
    }
    setGroupingStatus("");
    try {
      const groupId = await chrome.tabs.group({ tabIds: ids });
      const name = el("newGroupName").value.trim();
      if (name) await chrome.tabGroups.update(groupId, { title: name });
      el("newGroupName").value = "";
      setGroupingStatus(
        name ? `Created group “${name}”.` : "Group created.",
        "success"
      );
      await refreshUnifiedTabList();
      await refreshPreview();
    } catch (e) {
      setGroupingStatus(String(e?.message || e), "error");
    }
  });

  el("ungroupBtn").addEventListener("click", async () => {
    const ids = getPickerSelectedIds();
    if (ids.length < 1) return;
    setGroupingStatus("");
    try {
      await chrome.tabs.ungroup(ids);
      setGroupingStatus("Removed selected tabs from their groups.", "success");
      await refreshUnifiedTabList();
      await refreshPreview();
    } catch (e) {
      setGroupingStatus(String(e?.message || e), "error");
    }
  });

  el("exportBtn").addEventListener("click", async () => {
    const btn = el("exportBtn");
    if (isBackupPickMode() && getExportSelectedIds().length === 0) return;
    btn.disabled = true;
    btn.classList.add("is-loading");
    el("statusLine").textContent = "";
    el("statusLine").className = "status";
    try {
      const payload = { action: "export" };
      if (isBackupPickMode()) {
        payload.tabIds = getExportSelectedIds();
      }
      const res = await chrome.runtime.sendMessage(payload);
      if (!res?.ok) {
        el("statusLine").textContent = res?.error || "Export failed.";
        el("statusLine").classList.add("is-error");
        return;
      }
      let line = `Saved ${res.folderCount} folder${res.folderCount === 1 ? "" : "s"} · ${res.tabCount} tab${
        res.tabCount === 1 ? "" : "s"
      } · ${res.session}`;
      if (res.openedFolder) line += " · Opened in file manager";
      el("statusLine").textContent = line;
      el("statusLine").classList.add("is-success");
    } catch (e) {
      el("statusLine").textContent = String(e?.message || e);
      el("statusLine").classList.add("is-error");
    } finally {
      btn.classList.remove("is-loading");
      updateExportButtonState();
    }
  });

  await refreshUnifiedTabList();
  await refreshPreview();
  updateExportButtonState();
}

init();

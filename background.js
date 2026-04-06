const ROOT = "MyTabsBackup";
const STORAGE_KEYS = { SCOPE: "exportScope", INCLUDE_PINNED: "includePinned" };

function showDownloadInFolder(downloadId) {
  if (downloadId == null) return;
  return new Promise((resolve) => {
    try {
      chrome.downloads.show(downloadId, () => {
        if (chrome.runtime.lastError) {
          resolve();
          return;
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function sanitizeSegment(name) {
  const s = String(name || "")
    .replace(/[\/\\?*:|"<>]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  return s || "Untitled";
}

function tabUrl(tab) {
  const u = tab.pendingUrl || tab.url || "";
  return u;
}

function buildExportPayload(tabs, groupMeta) {
  const byGroup = new Map();
  for (const tab of tabs) {
    const gid = tab.groupId === -1 ? -1 : tab.groupId;
    const key = gid === -1 ? "__ungrouped__" : String(gid);
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(tab);
  }

  const usedNames = new Set();
  const uniqueFolder = (base) => {
    let n = sanitizeSegment(base);
    let i = 1;
    while (usedNames.has(n)) {
      n = `${sanitizeSegment(base)} (${i++})`;
    }
    usedNames.add(n);
    return n;
  };

  const folders = [];
  for (const [key, groupTabs] of byGroup) {
    groupTabs.sort((a, b) => a.index - b.index);
    let folderName;
    if (key === "__ungrouped__") {
      folderName = uniqueFolder("Ungrouped");
    } else {
      const meta = groupMeta.get(Number(key));
      folderName = uniqueFolder(meta?.title || `Group ${key}`);
    }
    const lines = groupTabs.map((t) => tabUrl(t)).filter(Boolean);
    folders.push({ folderName, lines });
  }

  folders.sort((a, b) => {
    if (a.folderName === "Ungrouped") return 1;
    if (b.folderName === "Ungrouped") return -1;
    return a.folderName.localeCompare(b.folderName, undefined, { sensitivity: "base" });
  });

  return folders;
}

async function getTabsForExport(scope, tabIds) {
  const q = scope === "all" ? {} : { currentWindow: true };
  let tabs = await chrome.tabs.query(q);
  if (tabIds !== undefined) {
    const byId = new Map(tabs.map((t) => [t.id, t]));
    return tabIds.map((id) => byId.get(id)).filter(Boolean);
  }
  const { includePinned } = await chrome.storage.sync.get(STORAGE_KEYS.INCLUDE_PINNED);
  if (includePinned === false) {
    tabs = tabs.filter((t) => !t.pinned);
  }
  return tabs;
}

async function collectGroupMeta(tabs) {
  const ids = new Set();
  for (const t of tabs) {
    if (t.groupId !== -1) ids.add(t.groupId);
  }
  const meta = new Map();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const g = await chrome.tabGroups.get(id);
        meta.set(id, g);
      } catch {
        meta.set(id, { title: `Group ${id}` });
      }
    })
  );
  return meta;
}

function sessionFolderName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `export-${stamp}`;
}

async function downloadTextFile(relativePath, text) {
  // MV3 service workers do not implement URL.createObjectURL for Blob; data URLs work with chrome.downloads.
  const url = `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`;
  return chrome.downloads.download({
    url,
    filename: relativePath,
    saveAs: false,
    conflictAction: "uniquify",
  });
}

async function runExport(tabIds) {
  const { [STORAGE_KEYS.SCOPE]: scope = "window" } = await chrome.storage.sync.get(
    STORAGE_KEYS.SCOPE
  );
  const scopeKey = scope === "all" ? "all" : "window";
  const tabs = await getTabsForExport(scopeKey, tabIds);
  if (tabIds !== undefined && tabIds.length === 0) {
    return { ok: false, error: "Select at least one tab to backup." };
  }
  if (!tabs.length) {
    return { ok: false, error: "No tabs to export." };
  }
  const groupMeta = await collectGroupMeta(tabs);
  const folders = buildExportPayload(tabs, groupMeta);
  const session = sessionFolderName();
  let count = 0;
  let lastDownloadId;
  for (const { folderName, lines } of folders) {
    const body = lines.join("\n") + (lines.length ? "\n" : "");
    const path = `${ROOT}/${session}/${folderName}/tabs.txt`;
    const downloadId = await downloadTextFile(path, body);
    if (downloadId !== undefined) lastDownloadId = downloadId;
    count += 1;
  }
  let openedFolder = false;
  if (lastDownloadId !== undefined) {
    await showDownloadInFolder(lastDownloadId);
    openedFolder = true;
  }
  return { ok: true, folderCount: count, session, tabCount: tabs.length, openedFolder };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.action === "export") {
    const tabIds = msg.tabIds;
    runExport(tabIds)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg?.action === "preview") {
    (async () => {
      const { [STORAGE_KEYS.SCOPE]: scope = "window" } = await chrome.storage.sync.get(
        STORAGE_KEYS.SCOPE
      );
      const scopeKey = scope === "all" ? "all" : "window";
      const tabIds = msg.tabIds;
      const tabs = await getTabsForExport(scopeKey, tabIds);
      const groupMeta = await collectGroupMeta(tabs);
      const folders = buildExportPayload(tabs, groupMeta);
      sendResponse({
        ok: true,
        folders: folders.map((f) => ({ name: f.folderName, count: f.lines.length })),
        tabCount: tabs.length,
        scope: scope === "all" ? "all" : "window",
      });
    })().catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
});

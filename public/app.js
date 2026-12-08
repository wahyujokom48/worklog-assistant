const state = {
  users: [],
  worklogs: [],
  tasks: [],
  activeTab: "daily",
  lastRefreshAt: 0,
  selectedDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }),
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(message, type = "info") {
  const el = $("toast");
  const styles = {
    success: "bg-emerald-50 border-emerald-200 text-emerald-800",
    error: "bg-red-50 border-red-200 text-red-800",
    info: "bg-blue-50 border-blue-200 text-blue-800",
  };
  el.className = `fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl shadow-lg border text-sm font-medium ${styles[type] || styles.info}`;
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 401) {
    $("login-screen").classList.remove("hidden");
    throw new Error("Unauthorized");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
  return data;
}

// ----------------- Navigation -----------------

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
  const target = $(`tab-${tabName}`);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.className = active
      ? "tab-btn px-3 py-2 rounded-lg text-sm font-medium bg-blue-50 text-blue-700 flex items-center gap-1.5"
      : "tab-btn px-3 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 flex items-center gap-1.5";
  });

  if (tabName === "tasks") loadTasks();
  if (tabName === "settings") loadSettings();
}

// ----------------- Data Loaders -----------------

async function loadStats() {
  const s = await api("/api/stats");
  $("kpi-active-tasks").textContent = s.total_active_tasks;
  $("kpi-due-today").textContent = `${s.tasks_due_today} deadline hari ini`;
  const badge = $("badge-active-tasks");
  if (s.total_active_tasks > 0) {
    badge.textContent = s.total_active_tasks;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
  if (s.auth_enabled) $("btn-logout").classList.remove("hidden");
}

async function loadUsers() {
  state.users = await api("/api/users");
  const options = ['<option value="">Semua Pegawai</option>']
    .concat(state.users.map((u) => `<option value="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)}</option>`))
    .join("");
  const curDaily = $("user-filter").value;
  const curTask = $("task-user-filter").value;
  $("user-filter").innerHTML = options;
  $("task-user-filter").innerHTML = options;
  $("user-filter").value = curDaily;
  $("task-user-filter").value = curTask;

  $("users-datalist").innerHTML = state.users
    .map((u) => `<option value="${escapeHtml(u.full_name)}">`)
    .join("");

  const listEl = $("users-list");
  if (!state.users.length) {
    listEl.innerHTML = '<p class="text-xs text-slate-500 py-3">Belum ada pegawai terdaftar. Kirim /start ke Bot Telegram untuk daftar otomatis.</p>';
  } else {
    listEl.innerHTML = state.users
      .map(
        (u) => `
      <div class="py-2.5 flex items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-slate-800">${escapeHtml(u.full_name)}</p>
          <p class="text-xs text-slate-500">ID: ${escapeHtml(u.telegram_id)} • Folder: ${escapeHtml(u.folder_name)}</p>
        </div>
        <button onclick="removeUser(${u.id})" class="text-xs text-red-600 hover:bg-red-50 px-2.5 py-1 rounded-lg">Hapus</button>
      </div>`
      )
      .join("");
  }
}

async function loadDailyLogs() {
  const dateStr = $("selected-date").value || state.selectedDate;
  state.selectedDate = dateStr;
  const userName = $("user-filter").value;
  const q = new URLSearchParams({ date: dateStr });
  if (userName) q.set("user_name", userName);

  const data = await api(`/api/worklogs?${q.toString()}`);
  state.worklogs = data.worklogs || [];
  $("label-date-formatted").textContent = data.date_formatted || dateStr;

  const totalEv = state.worklogs.reduce((acc, w) => acc + (w.evidences?.length || 0), 0);
  const inProg = state.worklogs.filter((w) => w.status === "Sedang Dikerjakan").length;
  $("kpi-total-logs").textContent = state.worklogs.length;
  $("kpi-in-progress").textContent = inProg;
  $("kpi-evidences").textContent = totalEv;

  renderWorklogs();
  loadRekap();
}

function renderWorklogs() {
  const search = ($("worklog-search").value || "").trim().toLowerCase();
  const filtered = state.worklogs.filter(
    (w) =>
      !search ||
      w.activity_name.toLowerCase().includes(search) ||
      (w.output || "").toLowerCase().includes(search) ||
      (w.assigned_by || "").toLowerCase().includes(search)
  );
  $("worklog-count-pill").textContent = `${filtered.length} item`;

  if (!filtered.length) {
    $("worklog-list").innerHTML =
      '<div class="text-center py-10 text-sm text-slate-500">Belum ada catatan kegiatan pada tanggal ini.</div>';
    return;
  }

  $("worklog-list").innerHTML = filtered
    .map((w) => {
      const isProg = w.status === "Sedang Dikerjakan";
      const badge = isProg
        ? '<span class="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-amber-100 text-amber-800">Sedang Dikerjakan</span>'
        : '<span class="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-100 text-emerald-800">Selesai</span>';
      const timeStr = [w.start_time, w.end_time].filter(Boolean).join(" - ") || "Fleksibel";
      const evLinks = (w.evidences || [])
        .map((e) =>
          e.drive_url
            ? `<a href="${escapeHtml(e.drive_url)}" target="_blank" rel="noopener" class="inline-flex items-center gap-1 text-[11px] bg-blue-50 text-blue-700 hover:underline px-2 py-0.5 rounded-md">📎 ${escapeHtml(e.original_name)}</a>`
            : `<span class="inline-flex items-center gap-1 text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">📎 ${escapeHtml(e.original_name)}</span>`
        )
        .join(" ");

      return `
        <div class="border border-slate-200 rounded-xl p-4 hover:border-slate-300 transition space-y-2">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs font-mono font-bold text-slate-400">#${w.id}</span>
                <span class="text-xs font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded">${escapeHtml(timeStr)}</span>
                <span class="text-xs font-medium text-slate-600">${escapeHtml(w.user_name || "Umum")}</span>
                ${badge}
              </div>
              <h3 class="text-sm font-bold text-slate-900">${escapeHtml(w.activity_name)}</h3>
              ${w.output ? `<p class="text-xs text-slate-600"><b>Output:</b> ${escapeHtml(w.output)}</p>` : ""}
              ${w.assigned_by ? `<p class="text-xs text-slate-500"><b>Dari:</b> ${escapeHtml(w.assigned_by)}</p>` : ""}
              ${w.obstacles ? `<p class="text-xs text-amber-700"><b>Kendala:</b> ${escapeHtml(w.obstacles)}</p>` : ""}
            </div>
            <div class="flex items-center gap-1">
              ${
                isProg
                  ? `<button onclick="toggleWorklogDone(${w.id})" class="text-xs bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold px-2.5 py-1 rounded-lg">Selesai</button>`
                  : ""
              }
              <button onclick="openEvidenceModal(${w.id}, '${escapeHtml(w.user_name || "Umum")}')" class="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-2.5 py-1 rounded-lg">+ Bukti</button>
              <button onclick="openEditWorklog(${w.id})" class="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-2.5 py-1 rounded-lg">Edit</button>
              <button onclick="removeWorklog(${w.id})" class="text-xs text-red-600 hover:bg-red-50 font-semibold px-2 py-1 rounded-lg">Hapus</button>
            </div>
          </div>
          ${evLinks ? `<div class="flex flex-wrap gap-1.5 pt-1">${evLinks}</div>` : ""}
        </div>`;
    })
    .join("");
}

async function loadRekap() {
  const q = new URLSearchParams({
    date: state.selectedDate,
    format: $("rekap-format").value,
  });
  const userName = $("user-filter").value;
  if (userName) q.set("user_name", userName);
  const data = await api(`/api/export/summary?${q.toString()}`);
  $("rekap-preview").textContent = data.summary || "";
}

async function loadTasks() {
  const q = new URLSearchParams();
  const st = $("task-status-filter").value;
  const userName = $("task-user-filter").value;
  if (st) q.set("status", st);
  if (userName) q.set("user_name", userName);

  state.tasks = await api(`/api/tasks?${q.toString()}`);
  if (!state.tasks.length) {
    $("task-list").innerHTML =
      '<div class="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">Tidak ada tugas untuk filter ini.</div>';
    return;
  }

  const nowMs = Date.now();
  $("task-list").innerHTML = state.tasks
    .map((t) => {
      let dlBadge = '<span class="text-xs text-slate-400">Tanpa deadline</span>';
      if (t.deadline) {
        const dt = new Date(t.deadline);
        const formatted = dt.toLocaleString("id-ID", {
          timeZone: "Asia/Jakarta",
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
        const isOverdue = t.status !== "Selesai" && dt.getTime() < nowMs;
        dlBadge = `<span class="text-xs font-semibold ${isOverdue ? "text-red-600" : "text-slate-600"}">⏰ ${escapeHtml(formatted)}${isOverdue ? " (Terlewat)" : ""}</span>`;
      }
      const statusPill =
        t.status === "Selesai"
          ? "bg-emerald-100 text-emerald-800"
          : t.status === "In Progress"
            ? "bg-blue-100 text-blue-800"
            : "bg-slate-100 text-slate-700";
      const prioPill =
        t.priority === "Tinggi"
          ? "bg-red-100 text-red-700"
          : t.priority === "Rendah"
            ? "bg-slate-100 text-slate-600"
            : "bg-amber-100 text-amber-800";

      return `
        <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5 flex flex-col justify-between">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-xs font-mono font-bold text-slate-400">#${t.id}</span>
              <span class="px-2 py-0.5 text-[11px] font-semibold rounded-full ${statusPill}">${escapeHtml(t.status)}</span>
              <span class="px-2 py-0.5 text-[11px] font-semibold rounded-full ${prioPill}">${escapeHtml(t.priority)}</span>
              <span class="text-xs text-slate-500 ml-auto">${escapeHtml(t.user_name || "Umum")}</span>
            </div>
            <h3 class="text-sm font-bold text-slate-900">${escapeHtml(t.title)}</h3>
            ${t.description ? `<p class="text-xs text-slate-600">${escapeHtml(t.description)}</p>` : ""}
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              ${dlBadge}
              ${t.received_from ? `<span class="text-xs text-slate-500">Dari: ${escapeHtml(t.received_from)}</span>` : ""}
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
            ${
              t.status === "Pending"
                ? `<button onclick="setTaskStatus(${t.id}, 'In Progress')" class="text-xs bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold px-2.5 py-1 rounded-lg">Mulai</button>`
                : ""
            }
            ${
              t.status !== "Selesai"
                ? `<button onclick="setTaskStatus(${t.id}, 'Selesai')" class="text-xs bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold px-2.5 py-1 rounded-lg">Selesaikan</button>`
                : ""
            }
            <button onclick="openEditTask(${t.id})" class="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-2.5 py-1 rounded-lg">Edit</button>
            <button onclick="removeTask(${t.id})" class="text-xs text-red-600 hover:bg-red-50 font-semibold px-2.5 py-1 rounded-lg ml-auto">Hapus</button>
          </div>
        </div>`;
    })
    .join("");
}

async function loadSettings() {
  const s = await api("/api/settings");
  $("info-webhook-url").textContent = s.telegram_webhook_url || "Belum aktif";
  $("info-pending-updates").textContent = String(s.telegram_pending_updates || 0);
  $("info-redirect-uri").textContent = s.oauth_redirect_uri || "-";
  $("set-chat-id").value = s.telegram_chat_id || "";
  $("set-sheet-id").value = s.google_spreadsheet_id || "";
  $("set-folder-id").value = s.google_drive_folder_id || "";

  const cards = [
    {
      label: "Telegram Webhook 24/7",
      ok: Boolean(s.telegram_bot_configured && s.telegram_webhook_url),
      detail: s.telegram_webhook_url ? "Aktif" : s.telegram_bot_configured ? "Token OK, klik Aktifkan" : "Token belum diisi",
    },
    {
      label: "Hybrid Gemini AI",
      ok: s.gemini_configured,
      detail: s.gemini_configured ? `Aktif (${s.gemini_model})` : "Mode Fallback Rule-Based",
    },
    {
      label: "Google Cloud OAuth2",
      ok: s.google_connected,
      detail: s.google_connected ? "Drive & Sheets terhubung" : "Belum dihubungkan",
    },
    {
      label: "Keamanan Dashboard",
      ok: s.auth_enabled,
      detail: s.auth_enabled ? "Login password aktif" : "Belum ada password (set DASHBOARD_PASSWORD)",
    },
  ];

  $("status-cards").innerHTML = cards
    .map(
      (c) => `
      <div class="bg-white rounded-xl border border-slate-200 p-4">
        <div class="flex items-center justify-between">
          <p class="text-xs font-semibold text-slate-600">${escapeHtml(c.label)}</p>
          <span class="w-2.5 h-2.5 rounded-full ${c.ok ? "bg-emerald-500" : "bg-amber-400"}"></span>
        </div>
        <p class="text-xs font-medium text-slate-800 mt-2">${escapeHtml(c.detail)}</p>
      </div>`
    )
    .join("");
}

// ----------------- Actions -----------------

window.toggleWorklogDone = async (id) => {
  await api(`/api/worklogs/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "Selesai" }),
  });
  showToast("Kegiatan ditandai selesai.", "success");
  loadDailyLogs();
};

window.openEditWorklog = (id) => {
  const w = state.worklogs.find((x) => x.id === id);
  if (!w) return;
  $("worklog-modal-title").textContent = `Edit Kegiatan #${w.id}`;
  $("wl-id").value = w.id;
  $("wl-date").value = w.date;
  $("wl-user").value = w.user_name || "";
  $("wl-start").value = w.start_time || "";
  $("wl-end").value = w.end_time || "";
  $("wl-status").value = w.status || "Selesai";
  $("wl-activity").value = w.activity_name || "";
  $("wl-output").value = w.output || "";
  $("wl-assigned").value = w.assigned_by || "";
  $("wl-obstacles").value = w.obstacles || "";
  $("worklog-modal").classList.remove("hidden");
};

window.removeWorklog = async (id) => {
  if (!confirm(`Hapus kegiatan #${id}?`)) return;
  await api(`/api/worklogs/${id}`, { method: "DELETE" });
  showToast("Kegiatan dihapus.", "info");
  loadDailyLogs();
};

window.openEvidenceModal = (wlId, userName) => {
  $("ev-worklog-id").value = wlId;
  $("ev-user-name").value = userName;
  $("ev-file").value = "";
  $("ev-caption").value = "";
  $("evidence-modal").classList.remove("hidden");
};

window.setTaskStatus = async (id, status) => {
  const res = await api(`/api/tasks/${id}/status`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }),
  });
  showToast(res.message || `Status tugas #${id} diperbarui.`, "success");
  loadTasks();
  loadStats();
  if (status === "Selesai") loadDailyLogs();
};

window.openEditTask = (id) => {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  $("task-modal-title").textContent = `Edit Tugas #${t.id}`;
  $("task-id").value = t.id;
  $("task-title").value = t.title || "";
  $("task-desc").value = t.description || "";
  $("task-priority").value = t.priority || "Sedang";
  $("task-user").value = t.user_name || "";
  $("task-from").value = t.received_from || "";
  if (t.deadline) {
    const dt = new Date(t.deadline);
    const localIso = new Date(dt.getTime() + 7 * 3600_000).toISOString().slice(0, 16);
    $("task-deadline").value = localIso;
  } else {
    $("task-deadline").value = "";
  }
  $("task-modal").classList.remove("hidden");
};

window.removeTask = async (id) => {
  if (!confirm(`Hapus tugas #${id}?`)) return;
  await api(`/api/tasks/${id}`, { method: "DELETE" });
  showToast("Tugas dihapus.", "info");
  loadTasks();
  loadStats();
};

window.removeUser = async (id) => {
  if (!confirm("Hapus pegawai dari daftar?")) return;
  await api(`/api/users/${id}`, { method: "DELETE" });
  loadUsers();
};

// ----------------- Event Bindings -----------------

function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab))
  );
  document.querySelectorAll("[data-close]").forEach((btn) =>
    btn.addEventListener("click", () => $(btn.dataset.close).classList.add("hidden"))
  );

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-error").classList.add("hidden");
    try {
      await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: $("login-password").value }),
      }).then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error || "Login gagal");
      });
      $("login-screen").classList.add("hidden");
      $("login-password").value = "";
      await bootstrapApp();
    } catch (err) {
      $("login-error").textContent = err.message;
      $("login-error").classList.remove("hidden");
    }
  });

  $("btn-manual-refresh").addEventListener("click", async () => {
    await refreshActiveView(true);
    showToast("Data berhasil disinkronkan.", "success");
  });

  $("btn-logout").addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    location.reload();
  });

  $("selected-date").addEventListener("change", loadDailyLogs);
  $("user-filter").addEventListener("change", loadDailyLogs);
  $("worklog-search").addEventListener("input", renderWorklogs);
  $("rekap-format").addEventListener("change", loadRekap);
  $("task-status-filter").addEventListener("change", loadTasks);
  $("task-user-filter").addEventListener("change", loadTasks);

  const shiftDate = (delta) => {
    const dt = new Date(`${state.selectedDate}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + delta);
    $("selected-date").value = dt.toISOString().slice(0, 10);
    loadDailyLogs();
  };
  $("btn-prev-date").addEventListener("click", () => shiftDate(-1));
  $("btn-next-date").addEventListener("click", () => shiftDate(1));
  $("btn-today").addEventListener("click", () => {
    $("selected-date").value = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    loadDailyLogs();
  });

  $("btn-copy-rekap").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("rekap-preview").textContent || "");
    showToast("Rekap berhasil disalin ke clipboard!", "success");
  });

  $("btn-export-excel").addEventListener("click", () => {
    const q = new URLSearchParams({ date: state.selectedDate });
    if ($("user-filter").value) q.set("user_name", $("user-filter").value);
    window.open(`/api/export/excel?${q.toString()}`, "_blank");
  });

  $("btn-export-zip").addEventListener("click", () => {
    const q = new URLSearchParams({ date: state.selectedDate });
    if ($("user-filter").value) q.set("user_name", $("user-filter").value);
    window.open(`/api/export/zip?${q.toString()}`, "_blank");
  });

  $("btn-open-worklog-modal").addEventListener("click", () => {
    $("worklog-modal-title").textContent = "Catat Kegiatan Baru";
    $("worklog-form").reset();
    $("wl-id").value = "";
    $("wl-date").value = state.selectedDate;
    $("wl-user").value = $("user-filter").value || "";
    $("worklog-modal").classList.remove("hidden");
  });

  $("worklog-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("wl-id").value;
    const payload = {
      date: $("wl-date").value,
      user_name: $("wl-user").value || "Umum",
      start_time: $("wl-start").value,
      end_time: $("wl-end").value,
      status: $("wl-status").value,
      activity_name: $("wl-activity").value,
      output: $("wl-output").value,
      assigned_by: $("wl-assigned").value,
      obstacles: $("wl-obstacles").value,
    };
    await api(id ? `/api/worklogs/${id}` : "/api/worklogs", {
      method: id ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    $("worklog-modal").classList.add("hidden");
    showToast("Kegiatan berhasil disimpan.", "success");
    loadDailyLogs();
  });

  $("btn-open-task-modal").addEventListener("click", () => {
    $("task-modal-title").textContent = "Tugas Baru";
    $("task-form").reset();
    $("task-id").value = "";
    $("task-user").value = $("task-user-filter").value || "";
    $("task-modal").classList.remove("hidden");
  });

  $("task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("task-id").value;
    const rawDl = $("task-deadline").value;
    const payload = {
      title: $("task-title").value,
      description: $("task-desc").value,
      deadline: rawDl ? `${rawDl}:00+07:00` : null,
      priority: $("task-priority").value,
      user_name: $("task-user").value || "Umum",
      received_from: $("task-from").value,
    };
    await api(id ? `/api/tasks/${id}` : "/api/tasks", {
      method: id ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    $("task-modal").classList.add("hidden");
    showToast("Tugas berhasil disimpan.", "success");
    loadTasks();
    loadStats();
  });

  $("evidence-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("ev-file").files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("date", state.selectedDate);
    fd.append("worklog_id", $("ev-worklog-id").value);
    fd.append("user_name", $("ev-user-name").value || "Umum");
    fd.append("caption", $("ev-caption").value);

    const res = await fetch("/api/upload-evidence", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "Gagal unggah bukti.", "error");
      return;
    }
    $("evidence-modal").classList.add("hidden");
    showToast(
      data.drive_url ? "Bukti diunggah ke Google Drive!" : "Bukti tercatat (Google Drive belum terhubung).",
      "success"
    );
    loadDailyLogs();
  });

  $("add-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await api("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ full_name: $("new-user-name").value }),
    });
    $("new-user-name").value = "";
    showToast("Pegawai ditambahkan.", "success");
    loadUsers();
  });

  $("btn-save-settings").addEventListener("click", async () => {
    await api("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        telegram_chat_id: $("set-chat-id").value,
        google_spreadsheet_id: $("set-sheet-id").value,
        google_drive_folder_id: $("set-folder-id").value,
      }),
    });
    showToast("Pengaturan tersimpan.", "success");
    loadSettings();
  });

  $("btn-setup-webhook").addEventListener("click", async () => {
    try {
      const res = await api("/api/telegram/setup-webhook", { method: "POST" });
      showToast(res.ok ? `Webhook aktif: ${res.webhook_url}` : res.description || "Gagal aktivasi webhook", res.ok ? "success" : "error");
      loadSettings();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-test-reminder").addEventListener("click", async () => {
    try {
      const res = await api("/api/test-reminder", { method: "POST" });
      showToast(res.message || "Terkirim!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-connect-google").addEventListener("click", async () => {
    try {
      const res = await api("/api/google/auth-url");
      window.location.href = res.auth_url;
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-test-google").addEventListener("click", async () => {
    try {
      const res = await api("/api/google/test", { method: "POST" });
      showToast(res.message, res.ok ? "success" : "error");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("btn-ai-test").addEventListener("click", async () => {
    const text = $("ai-test-input").value.trim();
    if (!text) return;
    try {
      const res = await api("/api/ai/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      $("ai-test-output").textContent = JSON.stringify(res, null, 2);
      $("ai-test-output").classList.remove("hidden");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

function isAnyModalOpen() {
  return ["worklog-modal", "task-modal", "evidence-modal", "login-screen"].some(
    (id) => !$(id).classList.contains("hidden")
  );
}

async function refreshActiveView(force = false) {
  if (!force && (document.visibilityState !== "visible" || isAnyModalOpen())) return;
  if (!force && state.activeTab === "settings") return;
  state.lastRefreshAt = Date.now();
  try {
    const jobs = [loadStats(), loadUsers()];
    if (state.activeTab === "tasks") jobs.push(loadTasks());
    else if (state.activeTab === "daily") jobs.push(loadDailyLogs());
    await Promise.all(jobs);
  } catch {
    // Silent retry on next interval
  }
}

async function bootstrapApp() {
  $("selected-date").value = state.selectedDate;
  await Promise.all([loadStats(), loadUsers(), loadDailyLogs()]);
  state.lastRefreshAt = Date.now();

  const params = new URLSearchParams(location.search);
  if (params.get("tab") === "settings") switchTab("settings");
  if (params.get("google_connected") === "1") {
    showToast("Google Drive & Sheets berhasil dihubungkan via OAuth2!", "success");
    history.replaceState({}, "", "/");
  }

  // Lightweight auto-refresh every 45s while tab is visible and no modal is open
  setInterval(() => refreshActiveView(false), 45_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - state.lastRefreshAt >= 15_000) {
      refreshActiveView(false);
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  lucide.createIcons();
  bindEvents();
  const auth = await fetch("/api/auth/status").then((r) => r.json());
  if (auth.auth_enabled && !auth.authenticated) {
    $("login-screen").classList.remove("hidden");
  } else {
    await bootstrapApp();
  }
});

const $ = function (id) { return document.getElementById(id); };

const titleInput = $("note-title");
const notesList = $("notes-list");
const folderSelect = $("note-folder");
const statusEl = $("sync-status");
const authMsg = $("auth-msg");

const KEY = "my-notes-v2";
const SETTINGS_KEY = "my-notes-settings";
const MAX_TITLE = 200, MAX_TEXT = 20000, MAX_FOLDER = 50;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const IMG_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMG = 45000; // сервер принимает до ~60 КБ на запись

/* ---------- Данные ---------- */

function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}

function loadData() {
    const d = readJSON(KEY);
    if (d && Array.isArray(d.notes) && Array.isArray(d.folders)) return d;

    // Миграция со старой версии (ключ "my-notes")
    const old = readJSON("my-notes");
    const now = Date.now();
    return {
        notes: (Array.isArray(old) ? old : [])
            .filter(function (n) { return n && ID_RE.test(String(n.id)); })
            .map(function (n) {
                return { id: n.id, title: String(n.title || ""), text: String(n.text || ""),
                         folderId: null, updatedAt: now, deleted: false, dirty: true };
            }),
        folders: [], lastPull: null, owner: null
    };
}

function ensure(d) {
    d.canvases = Array.isArray(d.canvases) ? d.canvases : [];
    d.blocks = Array.isArray(d.blocks) ? d.blocks : [];
    d.projects = Array.isArray(d.projects) ? d.projects : [];
    d.commits = Array.isArray(d.commits) ? d.commits : [];
    d.skills = Array.isArray(d.skills) ? d.skills : [];
    return d;
}

let db = ensure(loadData());

function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); }
    catch (e) { alert("Не удалось сохранить: память браузера заполнена."); }
}

function save() { persist(); scheduleSync(); }

function touch(item) { item.updatedAt = Date.now(); item.dirty = true; }

function tombstone(item) {
    item.deleted = true;
    if ("text" in item) { item.text = ""; if ("title" in item) item.title = ""; if ("src" in item) item.src = ""; } else { item.name = ""; }
    touch(item);
}

const liveFolders = function () {
    return db.folders.filter(function (f) { return !f.deleted; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
};

function folderOf(note) {
    return liveFolders().some(function (f) { return f.id === note.folderId; }) ? note.folderId : null;
}

/* ---------- Отрисовка ---------- */

const ui = readJSON("my-notes-ui") || {};
if (!Array.isArray(ui.closed)) ui.closed = [];
const layoutEl = $("layout");
const editorEl = $("note-body");
const QUADS = ["1. Срочно и важно", "2. Важно, не срочно", "3. Срочно, не важно", "4. Не срочно и не важно"];
const FACES = ["Arial", "Georgia", "Courier New", "Times New Roman", "Verdana", "Trebuchet MS"];
const DAILY_FOLDER = "Дневник";
const TAGS = ["B", "STRONG", "I", "EM", "U", "S", "BR", "DIV", "P", "SPAN", "FONT", "IMG", "UL", "OL", "LI"];
let openId = null, view = "editor", loadedId = null, loadedVer = 0;

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

function saveUI() { localStorage.setItem("my-notes-ui", JSON.stringify(ui)); }

// Оставляем только безопасное форматирование: жирный, курсив, размер и шрифт
function sanitize(html) {
    const doc = new DOMParser().parseFromString(String(html), "text/html");
    (function walk(node) {
        Array.from(node.childNodes).forEach(function (ch) {
            if (ch.nodeType === 3) return;
            if (ch.nodeType !== 1 || ["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE"].includes(ch.tagName)) {
                ch.remove();
                return;
            }
            if (ch.tagName === "IMG" && !ID_RE.test(ch.getAttribute("data-pic") || "")) { ch.remove(); return; }
            walk(ch);
            if (!TAGS.includes(ch.tagName)) { ch.replaceWith(...ch.childNodes); return; }
            Array.from(ch.attributes).forEach(function (a) {
                const ok = (ch.tagName === "FONT" &&
                    ((a.name === "size" && /^[1-7]$/.test(a.value)) || (a.name === "face" && FACES.includes(a.value)))) ||
                    (ch.tagName === "IMG" && ((a.name === "data-pic" && ID_RE.test(a.value)) || (a.name === "width" && /^\d{2,3}$/.test(a.value))));
                if (!ok) ch.removeAttribute(a.name);
            });
        });
    })(doc.body);
    return doc.body.innerHTML;
}

function plain(html) { return new DOMParser().parseFromString(html, "text/html").body.textContent; }

function toHTML(note) {
    if (note.rich) return sanitize(note.text);
    return sanitize(note.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>"));
}

// Проверка дополнительных полей заметки (из файла или с сервера)
function extras(d) {
    return { rich: !!d.rich, quad: Number.isInteger(d.quad) && d.quad >= 0 && d.quad <= 3 ? d.quad : null };
}

function folderOptions(select, selected) {
    select.replaceChildren();
    const none = el("option", "", "Без папки");
    none.value = "";
    select.append(none);
    liveFolders().forEach(function (f) {
        const o = el("option", "", "📁 " + f.name);
        o.value = f.id;
        select.append(o);
    });
    select.value = selected || "";
}

const cur = function () { return db.notes.find(function (n) { return n.id === openId && !n.deleted; }); };

function openNote(id) {
    openId = id;
    view = "editor";
    if (matchMedia("(max-width:700px)").matches) layoutEl.classList.add("collapsed");
    render();
}

function newNote(title, folderId) {
    const n = {
        id: crypto.randomUUID(), title: title || "", text: "", rich: true, folderId: folderId || null,
        quad: null, updatedAt: Date.now(), deleted: false, dirty: true
    };
    db.notes.push(n);
    save();
    openNote(n.id);
}

/* Папки и дерево заметок в боковой панели */

function folderSummary(f) {
    const s = document.createElement("summary");
    s.append(el("span", "", "📁 " + f.name));
    const btn = function (label, title, fn) {
        const b = el("button", "icon mini", label);
        b.title = title;
        b.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); fn(); });
        return b;
    };
    s.append(btn("✎", "Переименовать", function () { renameFolder(f); }),
             btn("✕", "Удалить папку", function () { deleteFolder(f); }));
    return s;
}

function renderSide() {
    notesList.replaceChildren();
    const live = db.notes.filter(function (n) { return !n.deleted; })
        .sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    const item = function (n) {
        const b = el("button", "note-item" + (n.id === openId ? " active" : ""), n.title || "Без названия");
        b.addEventListener("click", function () { openNote(n.id); });
        return b;
    };

    liveFolders().forEach(function (f) {
        const d = document.createElement("details");
        d.open = !ui.closed.includes(f.id);
        d.addEventListener("toggle", function () {
            ui.closed = ui.closed.filter(function (x) { return x !== f.id; });
            if (!d.open) ui.closed.push(f.id);
            saveUI();
        });
        d.append(folderSummary(f));
        live.filter(function (n) { return folderOf(n) === f.id; }).forEach(function (n) { d.append(item(n)); });
        notesList.append(d);
    });
    live.filter(function (n) { return !folderOf(n); }).forEach(function (n) { notesList.append(item(n)); });
    if (!live.length) notesList.append(el("p", "empty-message", "Пока заметок нет"));
}

function addFolder() {
    const name = (prompt("Название папки") || "").trim().slice(0, MAX_FOLDER);
    if (!name) return;
    db.folders.push({ id: crypto.randomUUID(), name: name, updatedAt: Date.now(), deleted: false, dirty: true });
    save();
    render();
}

function renameFolder(folder) {
    const name = (prompt("Новое название", folder.name) || "").trim().slice(0, MAX_FOLDER);
    if (!name) return;
    folder.name = name;
    touch(folder);
    save();
    render();
}

function deleteFolder(folder) {
    if (!confirm("Удалить папку «" + folder.name + "»? Заметки из неё останутся без папки.")) return;
    db.notes.forEach(function (n) {
        if (n.folderId === folder.id && !n.deleted) { n.folderId = null; touch(n); }
    });
    tombstone(folder);
    save();
    render();
}

/* Редактор заметки */

function renderEditor() {
    const n = cur();
    $("editor-empty").hidden = !!n;
    $("editor").hidden = !n;
    if (!n) return;
    const typing = $("editor").contains(document.activeElement);
    if (loadedId !== n.id) savedRange = null; // выделение прошлой заметки не должно применяться к новой
    if (loadedId !== n.id || (n.updatedAt !== loadedVer && !typing)) {
        titleInput.value = n.title;
        editorEl.innerHTML = toHTML(n);
        loadedId = n.id;
        loadedVer = n.updatedAt;
        selImg = null;
        $("img-bar").hidden = true;
    }
    hydrate();
    folderOptions(folderSelect, folderOf(n));
    $("note-quad").value = n.quad == null ? "" : String(n.quad);
}

let editTimer = null;
function edit() {
    const n = cur();
    if (!n) return;
    const html = sanitize(typeof linksRaw === "function" ? linksRaw(editorEl) : editorEl.innerHTML);
    if (html.length > MAX_TEXT) { setStatus("Заметка слишком длинная и не сохранена"); return; }
    n.title = titleInput.value.slice(0, MAX_TITLE);
    n.text = html;
    n.rich = true;
    touch(n);
    loadedVer = n.updatedAt;
    clearTimeout(editTimer);
    editTimer = setTimeout(function () { save(); renderSide(); }, 500);
}

titleInput.addEventListener("input", edit);
editorEl.addEventListener("input", edit);
editorEl.addEventListener("drop", function (e) { e.preventDefault(); });
editorEl.addEventListener("paste", function (e) {
    e.preventDefault(); // вставляем только текст, без чужого форматирования
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
});
window.addEventListener("pagehide", persist);

folderSelect.addEventListener("change", function () {
    const n = cur();
    if (!n) return;
    n.folderId = folderSelect.value || null;
    touch(n);
    save();
    render();
});

$("note-quad").addEventListener("change", function () {
    const n = cur();
    if (n) setQuad(n, $("note-quad").value);
});

$("delete-note").addEventListener("click", function () {
    const n = cur();
    if (!n || !confirm("Удалить заметку?")) return;
    db.blocks.forEach(function (b) { if (b.type === "pic" && b.ref === n.id && !b.deleted) tombstone(b); });
    tombstone(n);
    openId = null;
    save();
    render();
});

// Панель форматирования
let savedRange = null;
document.addEventListener("selectionchange", function () {
    const s = getSelection();
    if (s.rangeCount && editorEl.contains(s.anchorNode)) savedRange = s.getRangeAt(0).cloneRange();
});

function fmt(cmd, value) {
    editorEl.focus();
    if (savedRange) {
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(savedRange);
    }
    document.execCommand("styleWithCSS", false, false);
    document.execCommand(cmd, false, value);
    edit();
}

document.querySelectorAll("[data-cmd]").forEach(function (b) {
    b.addEventListener("mousedown", function (e) { e.preventDefault(); });
    b.addEventListener("click", function () { fmt(b.dataset.cmd); });
});
$("fmt-size").addEventListener("change", function (e) { if (e.target.value) fmt("fontSize", e.target.value); e.target.value = ""; });
$("fmt-font").addEventListener("change", function (e) { if (e.target.value) fmt("fontName", e.target.value); e.target.value = ""; });

// Фото в заметках: картинка хранится отдельной записью, в тексте только ссылка на неё
let selImg = null;

function hydrate() {
    editorEl.querySelectorAll("img[data-pic]").forEach(function (im) {
        if (im.getAttribute("src")) return;
        const p = db.blocks.find(function (b) { return b.id === im.getAttribute("data-pic") && b.type === "pic" && !b.deleted; });
        if (p && IMG_RE.test(p.src)) im.src = p.src; else im.alt = "Фото ещё не загружено";
    });
}

function pickImg(im) {
    if (selImg) selImg.classList.remove("sel");
    selImg = im;
    $("img-bar").hidden = !im;
    if (im) {
        im.classList.add("sel");
        $("img-w").value = im.getAttribute("width") || im.width || 300;
    }
}

editorEl.addEventListener("click", function (e) { pickImg(e.target.tagName === "IMG" ? e.target : null); });
$("img-w").addEventListener("input", function () {
    if (selImg) { selImg.setAttribute("width", $("img-w").value); edit(); }
});
$("img-del").addEventListener("click", function () {
    if (!selImg) return;
    const pic = db.blocks.find(function (b) { return b.id === selImg.getAttribute("data-pic"); });
    if (pic && !pic.deleted) tombstone(pic);
    selImg.remove();
    pickImg(null);
    edit();
});
$("note-img-btn").addEventListener("mousedown", function (e) { e.preventDefault(); });
$("note-img-btn").addEventListener("click", function () { $("note-img").click(); });
// Выбранные фото: только картинки до 15 МБ, уменьшаем по очереди и сохраняем порядок
async function readImages(input) {
    const files = Array.from(input.files).filter(function (f) { return f.type.startsWith("image/") && f.size <= 15 * 1024 * 1024; });
    input.value = "";
    const result = [];
    for (const file of files) {
        const src = await new Promise(function (ok) {
            readImage(file, ok);
            setTimeout(ok, 15000); // повреждённый файл не должен останавливать остальные
        });
        if (src) result.push(src);
    }
    return result;
}

$("note-img").addEventListener("change", async function () {
    const n = cur();
    const sources = await readImages($("note-img"));
    if (!n || cur() !== n || !sources.length) return;
    const html = sources.map(function (src) {
        const pic = { id: crypto.randomUUID(), canvasId: "", type: "pic", ref: n.id, text: "", src: src, x: 0, y: 0,
            w: null, h: null, links: [], updatedAt: Date.now(), deleted: false, dirty: true };
        db.blocks.push(pic);
        return '<img data-pic="' + pic.id + '" src="' + src + '" width="300">';
    }).join(" ");
    fmt("insertHTML", html);
    save();
});

$("new-note").addEventListener("click", function () { newNote(""); });
$("add-folder").addEventListener("click", addFolder);
$("today-note").addEventListener("click", function () {
    const title = new Date().toLocaleDateString("ru-RU");
    const exists = db.notes.find(function (n) { return !n.deleted && n.title === title; });
    if (exists) { openNote(exists.id); return; }
    let f = liveFolders().find(function (x) { return x.name === DAILY_FOLDER; });
    if (!f) {
        f = { id: crypto.randomUUID(), name: DAILY_FOLDER, updatedAt: Date.now(), deleted: false, dirty: true };
        db.folders.push(f);
    }
    newNote(title, f.id);
});

["side-toggle", "side-open"].forEach(function (id) {
    $(id).addEventListener("click", function () { layoutEl.classList.toggle("collapsed"); });
});

/* Ширину боковой панели можно менять, потянув за её правый край */
const resizer = el("div", "side-resizer");
resizer.title = "Потяните, чтобы изменить ширину. Двойной щелчок вернёт обычную";
layoutEl.append(resizer);

function setSideWidth(w) {
    // Утянули почти до края: прячем панель полностью
    ui.sideHidden = w < 35;
    layoutEl.classList.toggle("collapsed", ui.sideHidden);
    if (ui.sideHidden) return;
    ui.sideW = Math.round(Math.max(60, Math.min(500, w)));
    layoutEl.style.setProperty("--side-w", ui.sideW + "px");
    layoutEl.classList.toggle("narrow", ui.sideW < 150);
}
if (!matchMedia("(max-width:700px)").matches) {
    const hidden = ui.sideHidden;
    if (ui.sideW) setSideWidth(ui.sideW);
    if (hidden) { ui.sideHidden = true; layoutEl.classList.add("collapsed"); }
}
$("side-open").addEventListener("click", function () {
    ui.sideHidden = false;
    if (ui.sideW < 150) setSideWidth(290);
    saveUI();
});

resizer.addEventListener("pointerdown", function (e) {
    e.preventDefault(); // чтобы при перетаскивании не выделялся текст
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("drag");
});
resizer.addEventListener("pointermove", function (e) {
    if (resizer.classList.contains("drag")) setSideWidth(e.clientX - layoutEl.getBoundingClientRect().left);
});
resizer.addEventListener("lostpointercapture", function () {
    resizer.classList.remove("drag");
    saveUI();
});
resizer.addEventListener("dblclick", function () {
    delete ui.sideW;
    ui.sideHidden = false;
    layoutEl.classList.remove("collapsed", "narrow");
    layoutEl.style.removeProperty("--side-w");
    saveUI();
});

/* Квадрат Эйзенхауэра */

function setQuad(n, value) {
    n.quad = value === "" ? null : Number(value);
    touch(n);
    save();
    render();
}

function dropZone(node, value) {
    node.addEventListener("dragover", function (e) { e.preventDefault(); });
    node.addEventListener("drop", function (e) {
        e.preventDefault();
        const id = e.dataTransfer.getData("text/plain");
        const n = db.notes.concat(db.projects).find(function (x) { return x.id === id && !x.deleted; });
        if (n) setQuad(n, value);
    });
}

function quadItem(n) {
    const d = el("div", "q-item");
    d.draggable = true;
    d.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", n.id); });

    const text = el("div", "q-text");
    const isProject = "progress" in n;
    const t = el("button", "link-btn", isProject ? "🚀 " + n.name : n.title || "Без названия");
    t.addEventListener("click", function () { if (isProject) showProject(n.id); else openNote(n.id); });
    const f = liveFolders().find(function (x) { return x.id === folderOf(n); });
    if (isProject) {
        const row = el("div", "progress-row");
        const p = document.createElement("progress");
        p.max = 100;
        p.value = n.progress;
        row.append(p, el("span", "badge", n.progress + "%"));
        text.append(t, row);
    } else {
        text.append(t, el("small", "badge", f ? "📁 " + f.name : "Без папки"));
    }

    const s = document.createElement("select");
    s.setAttribute("aria-label", "Квадрат");
    [["", "Без квадрата"]].concat(QUADS.map(function (q, i) { return [String(i), q]; })).forEach(function (p) {
        const o = el("option", "", p[1]);
        o.value = p[0];
        s.append(o);
    });
    s.value = n.quad == null ? "" : String(n.quad);
    s.addEventListener("change", function () { setQuad(n, s.value); });
    d.append(text, s);
    return d;
}

// Группа нераспределённых заметок (одна папка), её можно сворачивать
function poolGroup(key, label, list) {
    if (!list.length) return null;
    const d = document.createElement("details");
    d.className = "pool-group";
    d.open = !(ui.poolClosed || []).includes(key);
    d.addEventListener("toggle", function () {
        ui.poolClosed = (ui.poolClosed || []).filter(function (x) { return x !== key; });
        if (!d.open) ui.poolClosed.push(key);
        saveUI();
    });
    d.append(el("summary", "", label + " (" + list.length + ")"));
    list.forEach(function (n) { d.append(quadItem(n)); });
    return d;
}

function renderMatrix() {
    const live = db.notes.filter(function (n) { return !n.deleted; });
    const projects = db.projects.filter(function (p) { return !p.deleted && !p.archived; });
    const grid = $("matrix-grid");
    grid.replaceChildren();
    QUADS.forEach(function (name, i) {
        const q = el("div", "quad q" + i);
        q.append(el("h3", "", name));
        live.concat(projects).filter(function (n) { return n.quad === i; }).forEach(function (n) { q.append(quadItem(n)); });
        dropZone(q, String(i));
        grid.append(q);
    });

    const free = live.filter(function (n) { return n.quad == null; })
        .sort(function (a, b) { return (a.title || "").localeCompare(b.title || ""); });
    const pool = $("matrix-pool");
    pool.replaceChildren();
    liveFolders().forEach(function (f) {
        const g = poolGroup(f.id, "📁 " + f.name, free.filter(function (n) { return folderOf(n) === f.id; }));
        if (g) pool.append(g);
    });
    const rest = poolGroup("none", "Без папки", free.filter(function (n) { return !folderOf(n); }));
    if (rest) pool.append(rest);
    const freeProjects = projects.filter(function (p) { return p.quad == null; });
    const group = poolGroup("projects", "🚀 Проекты", freeProjects);
    if (group) pool.prepend(group);
    if (!free.length && !freeProjects.length) pool.append(el("p", "empty-message", "Всё распределено"));
    $("pool-count").textContent = "(" + (free.length + freeProjects.length) + ")";
    $("pool-box").open = !ui.poolHidden;
}

// Эти обработчики добавляем один раз
dropZone($("pool-box"), "");
$("pool-box").addEventListener("toggle", function () {
    ui.poolHidden = !$("pool-box").open;
    saveUI();
});

/* ---------- Общие функции холста (сам холст находится в canvas.js) ---------- */

let canvasId = ui.canvas || null;
const liveCanvases = function () { return db.canvases.filter(function (c) { return !c.deleted; }); };
const noteOf = function (b) { return db.notes.find(function (n) { return n.id === b.ref && !n.deleted; }); };

// Карточки старого холста (положение хранилось в заметках) переносим в новый формат
function migrateCanvas() {
    const old = db.notes.filter(function (n) { return !n.deleted && n.cx != null && n.cy != null; });
    if (!old.length) return;
    const now = Date.now(), ids = new Set(old.map(function (n) { return n.id; }));
    if (!db.canvases.some(function (c) { return c.id === "canvas-main"; })) {
        db.canvases.push({ id: "canvas-main", name: "Холст 1", updatedAt: now, deleted: false, dirty: true });
    }
    old.forEach(function (n) {
        const id = "mig-" + n.id;
        if (!db.blocks.some(function (b) { return b.id === id; })) {
            db.blocks.push({
                id: id, canvasId: "canvas-main", type: "note", ref: n.id, text: "", src: "",
                x: n.cx, y: n.cy, updatedAt: now, deleted: false, dirty: true,
                links: (n.links || []).filter(function (t) { return ids.has(t); })
                    .map(function (t) { return { to: "mig-" + t, color: null }; })
            });
        }
        n.cx = null; n.cy = null; n.links = [];
    });
    persist();
}
migrateCanvas();

// Удалённые блоки хранят содержимое сутки (чтобы работала отмена), потом его стираем
function purgeDeleted() {
    const limit = Date.now() - 24 * 3600 * 1000;
    let n = 0;
    db.blocks.forEach(function (b) {
        if (b.deleted && b.updatedAt < limit && (b.text || b.src)) { b.text = ""; b.src = ""; touch(b); n++; }
    });
    if (n) persist();
}
purgeDeleted();

function curCanvas() {
    let c = liveCanvases().find(function (x) { return x.id === canvasId; }) || liveCanvases()[0];
    if (!c) {
        c = { id: crypto.randomUUID(), name: "Холст 1", updatedAt: Date.now(), deleted: false, dirty: true };
        db.canvases.push(c);
        save();
    }
    canvasId = c.id;
    return c;
}

// Фото уменьшаем в браузере, чтобы оно поместилось в синхронизацию
function readImage(file, done) {
    const reader = new FileReader();
    reader.onload = function () {
        const img = new Image();
        img.onload = function () {
            let scale = Math.min(1, 420 / Math.max(img.width, img.height)), q = 0.7, out;
            do {
                const c = document.createElement("canvas");
                c.width = Math.max(1, Math.round(img.width * scale));
                c.height = Math.max(1, Math.round(img.height * scale));
                const ctx = c.getContext("2d");
                ctx.fillStyle = "#fff"; // иначе прозрачные PNG становятся чёрными
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.drawImage(img, 0, 0, c.width, c.height);
                out = c.toDataURL("image/jpeg", q);
                q -= 0.1; scale *= 0.85;
            } while (out.length > MAX_IMG && q > 0.15);
            if (out.length > MAX_IMG) alert("Не удалось уменьшить фото до нужного размера."); else done(out);
        };
        img.onerror = function () { alert("Не удалось открыть изображение."); };
        img.src = reader.result;
    };
    reader.readAsDataURL(file);
}

/* ---------- Общая отрисовка ---------- */

document.querySelectorAll(".tab").forEach(function (b) {
    b.addEventListener("click", function () { view = b.dataset.view; render(); });
});

function render() {
    renderSide();
    document.querySelectorAll(".tab").forEach(function (b) { b.classList.toggle("active", b.dataset.view === view); });
    ["editor", "matrix", "canvas", "projects", "skills"].forEach(function (v) { $("view-" + v).hidden = v !== view; });
    if (view === "editor") renderEditor();
    else if (view === "matrix") renderMatrix();
    else if (view === "canvas") { if (typeof renderCanvas === "function") renderCanvas(); }
    else if (view === "projects") { if (typeof renderProjects === "function") renderProjects(); }
    else if (typeof renderSkills === "function") renderSkills();
}

/* ---------- Проверка данных (с сервера и из файла) ---------- */

const BLOCK_TYPES = ["note", "text", "image", "pic", "shape", "line"];
const SHAPE_KINDS = ["rect", "ellipse", "diamond", "line", "arrow"];
const idOk = function (v) { return typeof v === "string" && ID_RE.test(v); };

// Приводим типы и обрезаем длину: данные не доверенные
function cleanData(kind, d) {
    d = d && typeof d === "object" ? d : {};
    const num = function (v) { return typeof v === "number" && isFinite(v) ? Math.round(v) : 0; };
    const coord = function (v) { return Math.max(-1000000, Math.min(1000000, num(v))); };
    const size = function (v) { return typeof v === "number" && isFinite(v) ? Math.min(2000, Math.max(20, Math.round(v))) : null; };

    if (kind === "folder" || kind === "canvas") return { name: String(d.name || "").slice(0, MAX_FOLDER) };
    const percent = Math.max(0, Math.min(100, num(d.progress)));
    const rows = function (v, max) {
        return (Array.isArray(v) ? v : []).slice(0, 30).map(function (x) { return String(x || "").slice(0, max); });
    };
    if (kind === "project") return { name: String(d.name || "").slice(0, MAX_FOLDER), text: String(d.text || "").slice(0, 10000), progress: percent, quad: extras(d).quad, archived: d.archived === true,
        features: rows(d.features, 150), ideas: rows(d.ideas, 150), links: rows(d.links, 300) };
    if (kind === "commit") {
        return { projectId: idOk(d.projectId) ? d.projectId : "", message: String(d.message || "").slice(0, 200),
            text: String(d.text || "").slice(0, 10000), progress: percent,
            createdAt: typeof d.createdAt === "number" && d.createdAt > 0 && d.createdAt < 1e14 ? d.createdAt : 0 };
    }
    if (kind === "skill") {
        const str = function (v, n) { return String(v || "").slice(0, n); };
        const list = function (v, n) { return (Array.isArray(v) ? v : []).slice(0, n).filter(Boolean); };
        return { name: str(d.name, 100), notes: (Array.isArray(d.notes) ? d.notes : []).slice(0, 20).map(function (x) { return str(x, 300); }),
            sections: list(d.sections, 5).map(function (x) {
            return { title: str(x.title, 60), cards: list(x.cards, 6).map(function (c) {
                return { title: str(c.title, 100), text: str(c.text, 700), task: c.task === true };
            }) };
        }) };
    }
    if (kind === "note") {
        return Object.assign({ title: String(d.title || "").slice(0, MAX_TITLE), text: String(d.text || "").slice(0, MAX_TEXT),
            folderId: idOk(d.folderId) ? d.folderId : null }, extras(d));
    }
    const type = BLOCK_TYPES.includes(d.type) ? d.type : "text";
    return {
        canvasId: idOk(d.canvasId) ? d.canvasId : "",
        type: type,
        ref: idOk(d.ref) ? d.ref : null,
        text: String(d.text || "").slice(0, 2000),
        src: typeof d.src === "string" && d.src.length <= MAX_IMG && IMG_RE.test(d.src) ? d.src : "",
        x: coord(d.x), y: coord(d.y),
        x2: type === "line" ? coord(d.x2) : null, y2: type === "line" ? coord(d.y2) : null,
        w: size(d.w), h: size(d.h),
        kind: SHAPE_KINDS.includes(d.kind) ? d.kind : null,
        color: HEX.test(d.color || "") ? d.color : null,
        z: Number.isInteger(d.z) ? Math.max(0, Math.min(1000000, d.z)) : 0,
        group: idOk(d.group) ? d.group : null,
        links: Array.isArray(d.links)
            ? d.links.filter(function (l) { return l && idOk(l.to); }).slice(0, 50)
                .map(function (l) { return { to: l.to, color: HEX.test(l.color || "") ? l.color : null }; }) : []
    };
}

/* ---------- Экспорт / импорт ---------- */

$("export-notes").addEventListener("click", function () {
    const backup = {
        version: 5,
        skills: db.skills.filter(function (x) { return !x.deleted; }).map(function (x) { return Object.assign({ id: x.id }, cleanData("skill", x)); }),
        projects: db.projects.filter(function (x) { return !x.deleted; }).map(function (x) { return Object.assign({ id: x.id }, cleanData("project", x)); }),
        commits: db.commits.filter(function (x) { return !x.deleted; }).map(function (x) { return Object.assign({ id: x.id }, cleanData("commit", x)); }),
        folders: liveFolders().map(function (f) { return { id: f.id, name: f.name }; }),
        notes: db.notes.filter(function (n) { return !n.deleted; }).map(function (n) {
            return Object.assign({ id: n.id, title: n.title, text: n.text, folderId: folderOf(n) }, extras(n));
        }),
        canvases: liveCanvases().map(function (c) { return { id: c.id, name: c.name }; }),
        blocks: db.blocks.filter(function (b) { return !b.deleted; }).map(function (b) {
            return Object.assign({ id: b.id }, cleanData("block", b));
        })
    };
    const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "my-notes-backup.json";
    link.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
});

$("import-notes").addEventListener("click", function () { $("import-file").click(); });

// Строгая проверка: принимаем только известные поля и типы
function parseBackup(raw) {
    const notes = Array.isArray(raw) ? raw : raw && raw.notes;
    const folders = Array.isArray(raw) ? [] : (raw && raw.folders) || [];
    if (!Array.isArray(notes) || !Array.isArray(folders)) return null;
    if (notes.length > 5000 || folders.length > 500) return null;

    const hasCanvas = !Array.isArray(raw) && Array.isArray(raw.canvases) && Array.isArray(raw.blocks);
    const canvases = hasCanvas ? raw.canvases : [], blocks = hasCanvas ? raw.blocks : [];
    if (canvases.length > 200 || blocks.length > 20000) return null;

    const okId = function (x) { return x && typeof x.id === "string" && ID_RE.test(x.id); };
    if (!folders.every(function (f) { return okId(f) && typeof f.name === "string"; })) return null;
    if (!notes.every(function (n) { return okId(n) && typeof n.title === "string" && typeof n.text === "string"; })) return null;
    if (!canvases.every(function (c) { return okId(c) && typeof c.name === "string"; })) return null;
    if (!blocks.every(okId)) return null;

    const folderIds = new Set(folders.map(function (f) { return f.id; }));
    const canvasIds = new Set(canvases.map(function (c) { return c.id; }));
    return {
        folders: folders.map(function (f) { return { id: f.id, name: f.name.slice(0, MAX_FOLDER) }; }),
        notes: notes.map(function (n) {
            return { id: n.id, title: n.title.slice(0, MAX_TITLE), text: n.text.slice(0, MAX_TEXT),
                     folderId: folderIds.has(n.folderId) ? n.folderId : null, ...extras(n) };
        }),
        canvases: hasCanvas ? canvases.map(function (c) { return { id: c.id, name: c.name.slice(0, MAX_FOLDER) }; }) : null,
        blocks: hasCanvas ? blocks.map(function (b) { return Object.assign(cleanData("block", b), { id: b.id }); })
            .filter(function (b) { return b.type === "pic" || canvasIds.has(b.canvasId); }) : null
    };
}

function replaceAll(incoming, current) {
    const now = Date.now();
    const ids = new Set(incoming.map(function (x) { return x.id; }));
    current.forEach(function (x) { if (!ids.has(x.id) && !x.deleted) tombstone(x); });
    const kept = current.filter(function (x) { return !ids.has(x.id); });
    return incoming.map(function (x) {
        return Object.assign({}, x, { updatedAt: now, deleted: false, dirty: true });
    }).concat(kept);
}

$("import-file").addEventListener("change", function () {
    const input = $("import-file");
    const file = input.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
        alert("Файл слишком большой.");
        input.value = "";
        return;
    }

    const reader = new FileReader();
    reader.onload = function () {
        try {
            const data = parseBackup(JSON.parse(reader.result));
            if (!data) { alert("Файл имеет неправильный формат."); return; }
            const what = data.canvases ? "заметки и холсты" : "заметки";
            if (!confirm("Импорт заменит все текущие " + what + ". Продолжить?")) return;

            db.notes = replaceAll(data.notes, db.notes);
            db.folders = replaceAll(data.folders, db.folders);
            if (data.canvases) {
                db.canvases = replaceAll(data.canvases, db.canvases);
                db.blocks = replaceAll(data.blocks, db.blocks);
            }
            const raw = JSON.parse(reader.result);
            [["projects", "project"], ["commits", "commit"], ["skills", "skill"]].forEach(function (pair) {
                if (!Array.isArray(raw[pair[0]])) return;
                const list = raw[pair[0]].filter(function (x) { return x && idOk(x.id); })
                    .map(function (x) { return Object.assign(cleanData(pair[1], x), { id: x.id }); });
                db[pair[0]] = replaceAll(list, db[pair[0]]);
            });
            save();
            render();
            alert("Данные успешно восстановлены.");
        } catch (error) {
            alert("Не удалось прочитать файл. Проверь JSON-копию.");
        } finally {
            input.value = "";
        }
    };
    reader.readAsText(file);
});

/* ---------- Настройки внешнего вида ---------- */

const DEFAULTS = { theme: "system", accent: "#315efb", font: "16" };
const saved = readJSON(SETTINGS_KEY) || {};
const SKINS = { classic: "#315efb", minimal: "#37352f", sharp: "#d6246e", pastel: "#7c5cd6", paper: "#8a4b2a", glass: "#5b46e0", neon: "#0f8a6a" };
const settings = {
    skin: Object.keys(SKINS).includes(saved.skin) ? saved.skin : "classic",
    theme: ["system", "light", "dark"].includes(saved.theme) ? saved.theme : DEFAULTS.theme,
    accent: /^#[0-9a-f]{6}$/i.test(saved.accent) ? saved.accent : DEFAULTS.accent,
    font: ["14", "16", "18"].includes(saved.font) ? saved.font : DEFAULTS.font
};

function applySettings() {
    const root = document.documentElement;
    if (settings.theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", settings.theme);
    root.setAttribute("data-skin", settings.skin);
    // Свой цвет кнопок важнее цвета стиля
    if (settings.accent === DEFAULTS.accent) {
        root.style.removeProperty("--accent");
        if (settings.skin !== "classic") root.style.setProperty("--accent", SKINS[settings.skin]);
    } else root.style.setProperty("--accent", settings.accent);
    root.style.setProperty("--fs", settings.font + "px");

    const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && bg) meta.setAttribute("content", bg);
}

function bindSetting(id, key) {
    const input = $(id);
    input.value = settings[key];
    input.addEventListener("input", function () {
        settings[key] = input.value;
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        applySettings();
    });
}

bindSetting("set-theme", "theme");
bindSetting("set-skin", "skin");
bindSetting("set-accent", "accent");
bindSetting("set-font", "font");
applySettings();

/* ---------- Синхронизация (Supabase) ---------- */

const cfg = window.NOTES_CONFIG || {};
let sb = null, user = null, syncing = false, syncTimer = null;
let channel = null, rtLive = false;
const pendingRemote = [];

if (window.supabase && cfg.supabaseUrl && cfg.supabaseKey) {
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
        auth: { persistSession: true, autoRefreshToken: true }
    });
}

function setStatus(text) { statusEl.textContent = text; }

function allItems() {
    return [].concat(
        db.folders.map(function (x) { return ["folder", x]; }),
        db.notes.map(function (x) { return ["note", x]; }),
        db.canvases.map(function (x) { return ["canvas", x]; }),
        db.blocks.map(function (x) { return ["block", x]; }),
        db.projects.map(function (x) { return ["project", x]; }),
        db.commits.map(function (x) { return ["commit", x]; }),
        db.skills.map(function (x) { return ["skill", x]; })
    );
}

function toRow(kind, item) {
    const data = {
        folder: { name: item.name },
        canvas: { name: item.name },
        project: cleanData("project", item),
        commit: cleanData("commit", item),
        skill: cleanData("skill", item),
        note: { title: item.title, text: item.text, folderId: item.folderId, rich: !!item.rich, quad: item.quad == null ? null : item.quad },
        block: {
            canvasId: item.canvasId, type: item.type, ref: item.ref, text: item.text, src: item.src,
            x: item.x, y: item.y, x2: item.x2 == null ? null : item.x2, y2: item.y2 == null ? null : item.y2,
            w: item.w == null ? null : item.w, h: item.h == null ? null : item.h,
            kind: item.kind || null, color: item.color || null, z: item.z | 0, group: item.group || null,
            links: item.links || []
        }
    }[kind];
    return { user_id: user.id, id: item.id, kind: kind, data: data, updated_at: item.updatedAt, deleted: !!item.deleted };
}

// Применяет строку с сервера. Возвращает true, если данные на устройстве изменились
function applyRemote(row) {
    if (!row || !ID_RE.test(String(row.id))) return false;
    const lists = { folder: db.folders, note: db.notes, canvas: db.canvases, block: db.blocks, project: db.projects, commit: db.commits, skill: db.skills };
    const list = lists[row.kind];
    if (!list) return false;
    const local = list.find(function (x) { return x.id === row.id; });
    if (local && local.updatedAt >= Number(row.updated_at)) return false; // побеждает более новая версия

    const item = cleanData(row.kind, row.data);
    Object.assign(item, { id: row.id, updatedAt: Number(row.updated_at), deleted: !!row.deleted, dirty: false });
    if (local) Object.assign(local, item); else list.push(item);
    return true;
}

async function pull() {
    // Берём с запасом в 5 секунд: так не потеряем строки, записанные почти одновременно
    let since = db.lastPull ? new Date(Date.parse(db.lastPull) - 5000).toISOString() : null;
    let last = db.lastPull, changed = false;
    for (let guard = 0; guard < 200; guard++) {
        let q = sb.from("items").select("*")
            .order("synced_at", { ascending: true }).order("id", { ascending: true }).limit(1000);
        if (since) q = q.gte("synced_at", since); // gte + повторное применение безопасно: побеждает более новая версия
        const res = await q;
        if (res.error) throw res.error;
        res.data.forEach(function (r) { if (applyRemote(r)) changed = true; });
        if (!res.data.length) break;
        const newest = res.data[res.data.length - 1].synced_at;
        last = newest;
        if (res.data.length < 1000 || newest === since) break;
        since = newest;
    }
    db.lastPull = last;
    return changed;
}

let projectsFailed = false;

async function push() {
    const all = allItems().filter(function (pair) { return pair[1].dirty; });
    const isProject = function (p) { return p[0] === "project" || p[0] === "commit" || p[0] === "skill"; };
    await send(all.filter(function (p) { return !isProject(p); }));
    projectsFailed = false;
    try { await send(all.filter(isProject)); }
    catch (e) { console.error(e); projectsFailed = true; }
}

async function send(dirty) {
    // Отправляем небольшими пачками, чтобы запрос не был слишком тяжёлым
    for (let i = 0; i < dirty.length; i += 50) {
        const part = dirty.slice(i, i + 50);
        const versions = part.map(function (p) { return p[1].updatedAt; });
        const res = await sb.from("items").upsert(
            part.map(function (p) { return toRow(p[0], p[1]); }),
            { onConflict: "user_id,id" }
        );
        if (res.error) throw res.error;
        // Если запись изменили во время отправки, она останется «грязной» и уйдёт в следующий раз
        part.forEach(function (p, k) { if (p[1].updatedAt === versions[k]) p[1].dirty = false; });
    }
}

async function sync() {
    if (!sb || !user || syncing || !navigator.onLine) return;
    syncing = true;
    setStatus("Синхронизация…");
    try {
        const changed = await pull();   // сначала забираем чужие изменения, чтобы не затереть более новые
        await push();
        persist();
        if (changed) render();
        setStatus("Синхронизировано " + new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) +
            (rtLive ? " · онлайн" : "") + (projectsFailed ? " · проекты и навыки НЕ отправлены" : ""));
    } catch (e) {
        console.error(e);
        setStatus("Ошибка синхронизации");
    } finally {
        syncing = false;
    }
}

function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 800);
}

/* Изменения с других устройств приходят сразу (Supabase Realtime) */

function stopRealtime() {
    if (channel && sb) { try { sb.removeChannel(channel); } catch (e) { /* ничего страшного */ } }
    channel = null;
    rtLive = false;
}

function startRealtime() {
    stopRealtime();
    if (!sb || !user || typeof sb.channel !== "function") return;
    channel = sb.channel("items-" + user.id)
        .on("postgres_changes",
            { event: "*", schema: "public", table: "items", filter: "user_id=eq." + user.id },
            function (payload) {
                const row = payload && payload.new;
                if (!row || !row.id) return;
                if (!row.data) { scheduleSync(); return; } // в событии нет данных: забираем обычной синхронизацией
                // Пока пользователь двигает объект на холсте, чужие изменения ждут окончания жеста
                if (typeof canvasBusy === "function" && canvasBusy()) { pendingRemote.push(row); return; }
                if (applyRemote(row)) { persist(); render(); }
            })
        .subscribe(function (status) {
            rtLive = status === "SUBSCRIBED";
            if (rtLive) scheduleSync();
        });
}

function flushRemote() {
    if (!pendingRemote.length) return;
    let changed = false;
    pendingRemote.splice(0).forEach(function (r) { if (applyRemote(r)) changed = true; });
    if (changed) { persist(); render(); }
}

// Сколько изменений ещё не отправлено в облако
function unsynced() {
    return allItems().filter(function (pair) { return pair[1].dirty; }).length;
}

let rejectedId = null; // аккаунт, вход в который отменили, чтобы не потерять данные

function setUser(u) {
    if (u && u.id === rejectedId) return;
    if (u && db.owner && db.owner !== u.id && unsynced() &&
        !confirm("На устройстве есть неотправленные изменения другого аккаунта (" + unsynced() +
            "). Если продолжить, они будут удалены навсегда. Продолжить?")) {
        rejectedId = u.id;
        sb.auth.signOut({ scope: "local" });
        authMsg.textContent = "Вход отменён. Войдите в прежний аккаунт, чтобы отправить изменения.";
        u = null;
    }
    user = u;
    $("auth-out").hidden = !!u;
    $("auth-in").hidden = !u;
    $("user-email").textContent = u ? u.email : "";
    if (!u) { stopRealtime(); setStatus(sb ? "Не выполнен вход" : ""); return; }

    // Если на устройстве данные другого аккаунта, не смешиваем их
    if (db.owner && db.owner !== u.id) db = ensure({ notes: [], folders: [], lastPull: null, owner: null });
    db.owner = u.id;
    persist();
    render();
    startRealtime();
    setTimeout(sync, 0);
}

async function authenticate(signUp) {
    const email = $("auth-email").value.trim();
    const password = $("auth-pass").value;
    if (!email || password.length < 8) {
        authMsg.textContent = "Введите email и пароль не короче 8 символов.";
        return;
    }
    rejectedId = null;
    authMsg.textContent = "Подождите…";
    const res = signUp
        ? await sb.auth.signUp({ email: email, password: password })
        : await sb.auth.signInWithPassword({ email: email, password: password });
    if (res.error) { authMsg.textContent = "Ошибка: " + res.error.message; return; }
    $("auth-pass").value = "";
    authMsg.textContent = signUp && !res.data.session
        ? "Письмо отправлено. Подтвердите email и затем войдите."
        : "";
}

if (!sb) {
    $("auth-out").hidden = true;
    authMsg.textContent = window.supabase
        ? "Синхронизация выключена: заполните config.js (см. инструкцию)."
        : "Синхронизация недоступна: не загрузилась библиотека (нет интернета?).";
} else {
    $("auth-in-btn").addEventListener("click", function () { authenticate(false); });
    $("auth-up-btn").addEventListener("click", function () { authenticate(true); });
    $("auth-pass").addEventListener("keydown", function (e) { if (e.key === "Enter") authenticate(false); });
    $("sync-now").addEventListener("click", sync);
    $("logout").addEventListener("click", async function () {
        // Перед выходом пробуем отправить всё в облако
        while (syncing) await new Promise(function (done) { setTimeout(done, 100); });
        await sync();
        const left = unsynced();
        if (left && !confirm("Не отправлено в облако изменений: " + left +
            ". Выйти? Они останутся на этом устройстве.")) return;
        stopRealtime();
        await sb.auth.signOut();
        if (!unsynced() && confirm("Удалить заметки с этого устройства? В облаке они сохранятся.")) {
            db = ensure({ notes: [], folders: [], lastPull: null, owner: null });
            persist();
            render();
        }
    });

    sb.auth.getSession().then(function (r) { setUser(r.data.session ? r.data.session.user : null); });
    sb.auth.onAuthStateChange(function (event, session) {
        const next = session ? session.user : null;
        // Колбэк не должен ждать запросы к Supabase, поэтому откладываем
        if ((next && next.id) !== (user && user.id)) setTimeout(function () { setUser(next); }, 0);
    });

    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) sync(); });
    setInterval(sync, 30000);
}

/* ---------- Запуск ---------- */

render();

if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
        navigator.serviceWorker.register("./sw.js").catch(function (error) {
            console.error("Ошибка Service Worker:", error);
        });
    });
}

/* Резервная копия: дата последней и напоминание */
function showBackup() {
    const days = ui.backupDays === undefined ? 7 : ui.backupDays;
    $("set-backup").value = String(days);
    $("backup-info").textContent = "Последняя копия на этом устройстве: " +
        (ui.lastBackup ? new Date(ui.lastBackup).toLocaleString("ru-RU") : "ещё не делали");
    $("backup-remind").hidden = !days || Date.now() - (ui.lastBackup || 0) < days * 86400000;
}
$("set-backup").addEventListener("change", function () {
    ui.backupDays = Number($("set-backup").value);
    saveUI();
    showBackup();
});
$("export-notes").addEventListener("click", function () {
    ui.lastBackup = Date.now();
    saveUI();
    showBackup();
});
$("backup-remind").addEventListener("click", function () { $("export-notes").click(); });
showBackup();

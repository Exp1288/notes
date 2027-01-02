/* Холст: инструменты, выделение, история действий, слои, мини-карта, жесты.
   Подключается после script.js и пользуется его данными (db, save, touch и т. д.). */
(function () {
    "use strict";

    const NS = "http://www.w3.org/2000/svg";
    const GRID = 20;
    const MIN_ZOOM = 0.1, MAX_ZOOM = 4;
    const COLORS = ["#f5a524", "#30a46c", "#3b82f6", "#e5484d", "#8e4ec6", "#6b7280"];
    const CREATE_TOOLS = ["text", "rect", "ellipse", "diamond", "line", "arrow"];
    const TOOL_KEYS = { KeyV: "select", KeyH: "hand", KeyT: "text", KeyR: "rect", KeyO: "ellipse",
        KeyD: "diamond", KeyL: "line", KeyA: "arrow", KeyK: "link" };

    const canvasEl = $("canvas"), plane = $("plane");
    const pan = { x: 20, y: 20 };
    let zoom = 1, tool = "select", spaceDown = false;
    let sel = new Set(), selLink = null, linkFrom = null;
    let els = {}, curList = [], linksSvg = null;
    let busy = false, needRender = false;
    let g = null, pinch = null;
    const ptrs = new Map();
    const hist = []; let hpos = 0;
    let clip = [], pasteN = 0, lastTap = { id: null, t: 0 };

    /* ---------- Вспомогательные ---------- */

    const byId = function (id) { return db.blocks.find(function (b) { return b.id === id && !b.deleted; }); };
    const clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
    const snapOn = function () { return !!ui.snap; };
    const gridOn = function () { return ui.grid !== false; };
    const miniOn = function () { return ui.mini === undefined ? matchMedia("(min-width:700px)").matches : !!ui.mini; };
    const sn = function (v) { return snapOn() ? Math.round(v / GRID) * GRID : Math.round(v); };

    function live() {
        const c = curCanvas();
        return db.blocks.filter(function (b) {
            return !b.deleted && b.canvasId === c.id && (b.type !== "note" || noteOf(b));
        });
    }

    // Порядок слоёв: сначала по z, при равенстве по порядку создания
    function ordered() {
        return live().map(function (b, i) { return [b, i]; })
            .sort(function (p, q) { return ((p[0].z | 0) - (q[0].z | 0)) || (p[1] - q[1]); })
            .map(function (p) { return p[0]; });
    }

    const maxZ = function () { return live().reduce(function (m, b) { return Math.max(m, b.z | 0); }, 0); };

    function toWorld(cx, cy) {
        const r = canvasEl.getBoundingClientRect();
        return { x: (cx - r.left - pan.x) / zoom, y: (cy - r.top - pan.y) / zoom };
    }

    function viewCenter() {
        const r = canvasEl.getBoundingClientRect();
        return toWorld(r.left + r.width / 2, r.top + r.height / 2);
    }

    function bbox(b) {
        if (b.type === "line") {
            return { x: Math.min(b.x, b.x2), y: Math.min(b.y, b.y2), w: Math.abs(b.x2 - b.x), h: Math.abs(b.y2 - b.y) };
        }
        const e = els[b.id];
        return { x: b.x, y: b.y, w: e ? e.offsetWidth : (b.w || 170), h: e ? e.offsetHeight : (b.h || 90) };
    }

    function unionBox(list) {
        if (!list.length) return null;
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        list.forEach(function (b) {
            const bb = bbox(b);
            x1 = Math.min(x1, bb.x); y1 = Math.min(y1, bb.y);
            x2 = Math.max(x2, bb.x + bb.w); y2 = Math.max(y2, bb.y + bb.h);
        });
        return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }

    function newBlock(type, props) {
        const b = Object.assign({
            id: crypto.randomUUID(), canvasId: curCanvas().id, type: type, ref: null, text: "", src: "",
            x: 0, y: 0, x2: null, y2: null, w: null, h: null, kind: null, color: null,
            z: maxZ() + 1, group: null, links: [], updatedAt: Date.now(), deleted: false, dirty: true
        }, props);
        db.blocks.push(b);
        return b;
    }

    window.canvasBusy = function () { return busy; };

    /* ---------- История действий (отмена и повтор) ---------- */

    const snap = function (b) {
        return Object.assign({}, b, { links: (b.links || []).map(function (l) { return Object.assign({}, l); }) });
    };
    const strip = function (o) {
        const c = Object.assign({}, o);
        delete c.updatedAt; delete c.dirty;
        return JSON.stringify(c);
    };

    function begin() { return { before: new Map(), made: new Map() }; }
    function watch(tx, b) { if (!tx.before.has(b.id) && !tx.made.has(b.id)) tx.before.set(b.id, snap(b)); }
    function made(tx, b) { tx.made.set(b.id, b); }

    // Записывает в историю только то, что реально изменилось
    function done(tx) {
        const ch = [];
        tx.before.forEach(function (bf, id) {
            const b = db.blocks.find(function (x) { return x.id === id; });
            if (b && strip(bf) !== strip(b)) ch.push({ id: id, before: bf, after: snap(b) });
        });
        tx.made.forEach(function (b, id) { ch.push({ id: id, before: null, after: snap(b) }); });
        if (!ch.length) return;
        hist.length = hpos;
        hist.push(ch);
        if (hist.length > 100) hist.shift();
        hpos = hist.length;
        updateNav();
    }

    function restore(id, st) {
        let b = db.blocks.find(function (x) { return x.id === id; });
        if (!st) { if (b) { b.deleted = true; touch(b); } return; }
        if (!b) { b = {}; db.blocks.push(b); }
        Object.assign(b, st, { links: (st.links || []).map(function (l) { return Object.assign({}, l); }) });
        touch(b);
    }

    function stepHistory(dir) {
        if (dir < 0 ? !hpos : hpos >= hist.length) return;
        const ch = dir < 0 ? hist[--hpos] : hist[hpos++];
        ch.forEach(function (c) { restore(c.id, dir < 0 ? c.before : c.after); });
        sel = new Set(Array.from(sel).filter(function (id) { return byId(id); }));
        save();
        renderCanvas();
        updateNav();
    }
    const undo = function () { stepHistory(-1); };
    const redo = function () { stepHistory(1); };

    function resetHistory() { hist.length = 0; hpos = 0; updateNav(); }

    /* ---------- Выбор ---------- */

    function groupIds(b) {
        if (!b.group) return [b.id];
        return live().filter(function (x) { return x.group === b.group; }).map(function (x) { return x.id; });
    }

    const selected = function () { return Array.from(sel).map(byId).filter(Boolean); };

    function paintSel() {
        Object.keys(els).forEach(function (id) { els[id].classList.toggle("sel", sel.has(id)); });
        drawSel();
        updateCtx();
        drawMini();
    }

    function setSel(ids) {
        sel = new Set(ids);
        selLink = null;
        if (!$("link-bar").hidden) $("link-bar").hidden = true;
        paintSel();
    }

    function handle(name, x, y, hs) {
        const h = el("div", "hnd " + name);
        h.dataset.h = name;
        h.style.left = (x - hs / 2) + "px";
        h.style.top = (y - hs / 2) + "px";
        h.style.width = hs + "px";
        h.style.height = hs + "px";
        h.style.borderWidth = (2 / zoom) + "px";
        return h;
    }

    function drawSel() {
        plane.querySelectorAll(".selbox, .hnd").forEach(function (n) { n.remove(); });
        const items = selected();
        if (!items.length || selLink) return;
        const hs = 14 / zoom;
        if (items.length === 1 && items[0].type === "line") {
            const b = items[0];
            plane.append(handle("p1", b.x, b.y, hs), handle("p2", b.x2, b.y2, hs));
            return;
        }
        const bb = unionBox(items), pad = 4 / zoom;
        const box = el("div", "selbox");
        box.style.left = (bb.x - pad) + "px";
        box.style.top = (bb.y - pad) + "px";
        box.style.width = (bb.w + pad * 2) + "px";
        box.style.height = (bb.h + pad * 2) + "px";
        box.style.borderWidth = (1.5 / zoom) + "px";
        plane.append(box);
        if (items.every(function (b) { return b.type === "note"; })) return; // карточки заметок не масштабируются
        [["nw", bb.x - pad, bb.y - pad], ["ne", bb.x + bb.w + pad, bb.y - pad],
         ["sw", bb.x - pad, bb.y + bb.h + pad], ["se", bb.x + bb.w + pad, bb.y + bb.h + pad]]
            .forEach(function (p) { plane.append(handle(p[0], p[1], p[2], hs)); });
    }

    /* ---------- Отрисовка объектов ---------- */

    function geom(b) {
        const e = els[b.id];
        if (!e) return;
        if (b.type === "line") { layoutLine(b); return; }
        e.style.left = b.x + "px";
        e.style.top = b.y + "px";
        if (b.type !== "note" && b.w) e.style.width = b.w + "px";
        if (b.type === "shape") e.style.height = (b.h || 100) + "px";
        if (b.type === "text") {
            const ta = e.querySelector("textarea");
            if (ta && b.h) ta.style.height = b.h + "px";
        }
    }

    function svgNode(tag, cls) {
        const n = document.createElementNS(NS, tag);
        if (cls) n.setAttribute("class", cls);
        return n;
    }

    function mountLine(b) {
        const s = svgNode("svg", "lineblock");
        s.append(svgNode("line", "ln"), svgNode("polygon", "lhead"), svgNode("line", "lhit"));
        els[b.id] = s;
        layoutLine(b);
        return s;
    }

    function layoutLine(b) {
        const s = els[b.id];
        if (!s) return;
        ["ln", "lhit"].forEach(function (cls) {
            const n = s.querySelector("." + cls);
            n.setAttribute("x1", b.x); n.setAttribute("y1", b.y);
            n.setAttribute("x2", b.x2); n.setAttribute("y2", b.y2);
        });
        const head = s.querySelector(".lhead");
        if (b.kind === "arrow") {
            const a = Math.atan2(b.y2 - b.y, b.x2 - b.x), L = 16, sp = 0.42;
            head.setAttribute("points", [
                b.x2 + "," + b.y2,
                (b.x2 - L * Math.cos(a - sp)) + "," + (b.y2 - L * Math.sin(a - sp)),
                (b.x2 - L * Math.cos(a + sp)) + "," + (b.y2 - L * Math.sin(a + sp))
            ].join(" "));
            head.style.display = "";
        } else {
            head.style.display = "none";
        }
    }

    // Общий редактор текста для текстовых блоков и надписей на фигурах
    function wireEditor(ta, b) {
        let tx = null, tt = null;
        ta.addEventListener("focus", function () { tx = begin(); watch(tx, b); });
        ta.addEventListener("input", function () {
            b.text = ta.value;
            touch(b);
            if (b.type === "shape") {
                const label = ta.closest(".card").querySelector(".shape-label");
                if (label) label.textContent = ta.value;
            }
            clearTimeout(tt);
            tt = setTimeout(save, 500);
        });
        ta.addEventListener("keydown", function (e) { if (e.key === "Escape") ta.blur(); });
        ta.addEventListener("blur", function () {
            const card = ta.closest(".card");
            if (card) card.classList.remove("editing");
            clearTimeout(tt);
            if (tx) { done(tx); tx = null; }
            save();
            setTimeout(function () { if (!busy) renderCanvas(); }, 0);
        });
    }

    function enterEdit(b) {
        if (b.type === "note") { openNote(b.ref); return; }
        const e = els[b.id];
        const ta = e && e.querySelector("textarea");
        if (!ta) return;
        e.classList.add("editing");
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
    }

    function fillNote(e, b) {
        const n = noteOf(b);
        const bar = el("div", "card-bar");
        const open = el("button", "icon mini", "↗");
        open.title = "Открыть заметку";
        open.addEventListener("click", function () { openNote(b.ref); });
        bar.append(open);
        e.append(bar, el("strong", "", n.title || "Без названия"), el("p", "", plain(toHTML(n)).slice(0, 90)));
    }

    function fillText(e, b) {
        const ta = document.createElement("textarea");
        ta.maxLength = 2000;
        ta.rows = 3;
        ta.placeholder = "Текст…";
        ta.value = b.text;
        if (b.h) ta.style.height = b.h + "px";
        wireEditor(ta, b);
        e.append(ta);
    }

    function fillImage(e, b) {
        if (!IMG_RE.test(b.src)) { e.append(el("p", "", "Фото ещё не загружено")); return; }
        const im = document.createElement("img");
        im.src = b.src;
        im.alt = "";
        im.draggable = false;
        im.addEventListener("load", function () { drawLinks(); drawSel(); drawMini(); });
        e.append(im);
    }

    function fillShape(e, b) {
        const svg = svgNode("svg", "shp-svg");
        svg.setAttribute("viewBox", "0 0 100 100");
        svg.setAttribute("preserveAspectRatio", "none");
        let s;
        if (b.kind === "ellipse") {
            s = svgNode("ellipse", "shp");
            s.setAttribute("cx", 50); s.setAttribute("cy", 50); s.setAttribute("rx", 50); s.setAttribute("ry", 50);
        } else if (b.kind === "diamond") {
            s = svgNode("polygon", "shp");
            s.setAttribute("points", "50,0 100,50 50,100 0,50");
        } else {
            s = svgNode("rect", "shp");
            s.setAttribute("x", 0); s.setAttribute("y", 0); s.setAttribute("width", 100); s.setAttribute("height", 100);
        }
        svg.append(s);
        const ta = document.createElement("textarea");
        ta.maxLength = 2000;
        ta.value = b.text;
        wireEditor(ta, b);
        e.append(svg, el("div", "shape-label", b.text), ta);
    }

    function mount(b) {
        let e;
        if (b.type === "line") {
            e = mountLine(b);
        } else {
            e = el("div", "card " + b.type);
            if (b.type === "note") fillNote(e, b);
            else if (b.type === "text") fillText(e, b);
            else if (b.type === "image") fillImage(e, b);
            else if (b.type === "shape") fillShape(e, b);
            if (linkFrom === b.id) e.classList.add("picked");
        }
        e.dataset.id = b.id;
        e.style.zIndex = String((b.z | 0) + 2);
        if (HEX.test(b.color || "")) { e.style.setProperty("--c", b.color); e.classList.add("colored"); }
        els[b.id] = e;
        plane.append(e);
        geom(b);
        return e;
    }

    /* ---------- Связи между карточками ---------- */

    function drawLinks() {
        if (!linksSvg) return;
        linksSvg.replaceChildren();
        const map = new Map(curList.map(function (b) { return [b.id, b]; }));
        const center = function (b) { const bb = bbox(b); return [bb.x + bb.w / 2, bb.y + bb.h / 2]; };
        curList.forEach(function (a) {
            (a.links || []).forEach(function (lk) {
                const t = map.get(lk.to);
                if (!t || a.type === "line" || t.type === "line") return;
                const p = center(a), q = center(t);
                const make = function (cls) {
                    const l = svgNode("line", cls);
                    l.setAttribute("x1", p[0]); l.setAttribute("y1", p[1]);
                    l.setAttribute("x2", q[0]); l.setAttribute("y2", q[1]);
                    return l;
                };
                const isSel = selLink && selLink.from === a.id && selLink.to === lk.to;
                const vis = make("vis" + (isSel ? " sel" : ""));
                if (HEX.test(lk.color || "")) vis.style.stroke = lk.color;
                const hit = make("hit"); // широкая невидимая линия, чтобы удобно попадать
                hit.addEventListener("click", function () {
                    selLink = { from: a.id, to: lk.to };
                    sel = new Set();
                    renderCanvas();
                });
                linksSvg.append(vis, hit);
            });
        });
    }

    function pickLink(b) {
        if (b.type === "line") return;
        if (!linkFrom) {
            linkFrom = b.id;
        } else if (linkFrom !== b.id) {
            const a = byId(linkFrom);
            if (a && !(a.links || []).some(function (l) { return l.to === b.id; })) {
                const tx = begin();
                watch(tx, a);
                a.links = (a.links || []).concat({ to: b.id, color: null });
                touch(a);
                done(tx);
                save();
            }
            linkFrom = null;
        } else {
            linkFrom = null;
        }
        renderCanvas();
    }

    function selectedLink() {
        if (!selLink) return null;
        const a = byId(selLink.from);
        const l = a && (a.links || []).find(function (x) { return x.to === selLink.to; });
        return l ? { a: a, l: l } : null;
    }

    /* ---------- Главная отрисовка ---------- */

    function renderCanvas() {
        if (busy) { needRender = true; return; }
        const active = document.activeElement;
        if (active && active.tagName === "TEXTAREA" && plane.contains(active)) return; // не мешаем печатать
        needRender = false;

        const c = curCanvas();
        const cs = $("canvas-select");
        cs.replaceChildren();
        liveCanvases().forEach(function (x) { const o = el("option", "", x.name); o.value = x.id; cs.append(o); });
        cs.value = c.id;

        curList = ordered();
        const ids = new Set(curList.map(function (b) { return b.id; }));
        sel = new Set(Array.from(sel).filter(function (id) { return ids.has(id); }));

        const used = new Set(curList.filter(function (b) { return b.type === "note"; }).map(function (b) { return b.ref; }));
        const add = $("canvas-add");
        add.replaceChildren();
        const first = el("option", "", "Добавить заметку…");
        first.value = "";
        add.append(first);
        const free = db.notes.filter(function (n) { return !n.deleted && !used.has(n.id); })
            .sort(function (a, b) { return (a.title || "").localeCompare(b.title || ""); });
        const group = function (label, list) {
            if (!list.length) return;
            const gr = document.createElement("optgroup");
            gr.label = label;
            list.forEach(function (n) {
                const o = el("option", "", n.title || "Без названия");
                o.value = n.id;
                gr.append(o);
            });
            add.append(gr);
        };
        liveFolders().forEach(function (f) {
            group("📁 " + f.name, free.filter(function (n) { return folderOf(n) === f.id; }));
        });
        group("Без папки", free.filter(function (n) { return !folderOf(n); }));

        const s = selectedLink();
        if (!s) selLink = null;
        $("link-bar").hidden = !s;
        $("link-color").value = s && HEX.test(s.l.color || "") ? s.l.color : (settings.accent || "#315efb");

        plane.replaceChildren();
        els = {};
        linksSvg = svgNode("svg", "links");
        plane.append(linksSvg);
        curList.forEach(mount);
        drawLinks();
        setTransform();
        paintSel();
        updateNav();
    }
    window.renderCanvas = renderCanvas;

    /* ---------- Масштаб, сетка, «показать всё» ---------- */

    let miniDrag = false;

    function setTransform() {
        plane.style.transform = "translate(" + pan.x + "px," + pan.y + "px) scale(" + zoom + ")";
        $("zoom-reset").textContent = Math.round(zoom * 100) + "%";
        const step = GRID * zoom;
        canvasEl.style.backgroundSize = step + "px " + step + "px";
        const shift = ui.gridLines ? 0 : step / 2; // точка стоит в центре клетки, линии по краям
        canvasEl.style.backgroundPosition = (pan.x - shift) + "px " + (pan.y - shift) + "px";
        canvasEl.classList.toggle("lines", !!ui.gridLines);
        canvasEl.classList.toggle("no-grid", !gridOn() || step < 7);
        drawSel();
        drawMini();
    }

    function zoomAt(factor, px, py) {
        const nz = clamp(zoom * factor, MIN_ZOOM, MAX_ZOOM);
        pan.x = px - (px - pan.x) * (nz / zoom);
        pan.y = py - (py - pan.y) * (nz / zoom);
        zoom = nz;
        setTransform();
    }

    function zoomCenter(f) { zoomAt(f, canvasEl.clientWidth / 2, canvasEl.clientHeight / 2); }

    function fitAll() {
        const list = curList.length ? curList : ordered();
        const bb = unionBox(list);
        const r = canvasEl.getBoundingClientRect();
        if (!bb || !r.width) { zoom = 1; pan.x = 20; pan.y = 20; setTransform(); return; }
        const pad = 60;
        zoom = clamp(Math.min((r.width - pad * 2) / Math.max(bb.w, 1), (r.height - pad * 2) / Math.max(bb.h, 1)), MIN_ZOOM, 1.5);
        pan.x = (r.width - bb.w * zoom) / 2 - bb.x * zoom;
        pan.y = (r.height - bb.h * zoom) / 2 - bb.y * zoom;
        setTransform();
    }

    /* ---------- Мини-карта ---------- */

    const mm = $("minimap");
    const mctx = mm.getContext ? mm.getContext("2d") : null;
    let mmRaf = 0, mmMap = null;

    function drawMini() {
        mm.hidden = !miniOn();
        if (mm.hidden || !mctx || mmRaf) return;
        mmRaf = requestAnimationFrame(function () { mmRaf = 0; paintMini(); });
    }

    function paintMini() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (mm.width !== 160 * dpr) { mm.width = 160 * dpr; mm.height = 110 * dpr; }
        const W = mm.width, H = mm.height;
        const r = canvasEl.getBoundingClientRect();
        const vx = -pan.x / zoom, vy = -pan.y / zoom, vw = r.width / zoom, vh = r.height / zoom;
        if (!(miniDrag && mmMap)) {
            let x1 = vx, y1 = vy, x2 = vx + vw, y2 = vy + vh;
            curList.forEach(function (b) {
                const bb = bbox(b);
                x1 = Math.min(x1, bb.x); y1 = Math.min(y1, bb.y);
                x2 = Math.max(x2, bb.x + bb.w); y2 = Math.max(y2, bb.y + bb.h);
            });
            x1 -= 40; y1 -= 40; x2 += 40; y2 += 40;
            const s = Math.min(W / (x2 - x1), H / (y2 - y1));
            mmMap = { s: s, ox: (W - (x2 - x1) * s) / 2 - x1 * s, oy: (H - (y2 - y1) * s) / 2 - y1 * s };
        }
        const s = mmMap.s, ox = mmMap.ox, oy = mmMap.oy;
        const css = getComputedStyle(document.documentElement);
        const accent = css.getPropertyValue("--accent").trim() || "#315efb";
        const muted = css.getPropertyValue("--muted").trim() || "#888";
        mctx.clearRect(0, 0, W, H);
        curList.forEach(function (b) {
            const bb = bbox(b);
            mctx.fillStyle = HEX.test(b.color || "") ? b.color : (b.type === "note" ? muted : accent);
            mctx.globalAlpha = sel.has(b.id) ? 1 : 0.55;
            mctx.fillRect(bb.x * s + ox, bb.y * s + oy, Math.max(2, bb.w * s), Math.max(2, bb.h * s));
        });
        mctx.globalAlpha = 1;
        mctx.strokeStyle = accent;
        mctx.lineWidth = 1.5 * dpr;
        mctx.strokeRect(vx * s + ox, vy * s + oy, vw * s, vh * s);
    }

    function miniGo(e) {
        if (!mmMap) return;
        const r = mm.getBoundingClientRect(), k = mm.width / (r.width || 160);
        const wx = ((e.clientX - r.left) * k - mmMap.ox) / mmMap.s;
        const wy = ((e.clientY - r.top) * k - mmMap.oy) / mmMap.s;
        pan.x = canvasEl.clientWidth / 2 - wx * zoom;
        pan.y = canvasEl.clientHeight / 2 - wy * zoom;
        setTransform();
    }

    mm.addEventListener("pointerdown", function (e) {
        try { mm.setPointerCapture(e.pointerId); } catch (x) { /* не критично */ }
        miniDrag = true;
        miniGo(e);
    });
    mm.addEventListener("pointermove", function (e) { if (miniDrag) miniGo(e); });
    ["pointerup", "pointercancel"].forEach(function (t) {
        mm.addEventListener(t, function () { miniDrag = false; });
    });

    /* ---------- Действия над выбранными объектами ---------- */

    function mutate(list, fn) {
        if (!list.length) return;
        const tx = begin();
        list.forEach(function (b) { watch(tx, b); fn(b); touch(b); });
        done(tx);
        save();
        renderCanvas();
    }

    function delSel() {
        if (selLink) { $("link-del").click(); return; }
        const items = selected();
        if (!items.length) return;
        // Содержимое остаётся на сутки, чтобы можно было отменить удаление (потом очищается само)
        mutate(items, function (b) { b.deleted = true; });
        sel = new Set();
        paintSel();
    }

    function addClones(list, dx, dy) {
        if (!list.length) return;
        const tx = begin(), cid = curCanvas().id, top = maxZ();
        const idMap = new Map(list.map(function (b) { return [b.id, crypto.randomUUID()]; }));
        const groups = new Map();
        const out = list.map(function (b, i) {
            const c = snap(b);
            c.id = idMap.get(b.id);
            c.canvasId = cid;
            c.x += dx; c.y += dy;
            if (c.x2 != null) { c.x2 += dx; c.y2 += dy; }
            c.z = top + 1 + i;
            if (c.group) {
                if (!groups.has(c.group)) groups.set(c.group, crypto.randomUUID());
                c.group = groups.get(c.group);
            }
            c.links = (c.links || []).filter(function (l) { return idMap.has(l.to); })
                .map(function (l) { return { to: idMap.get(l.to), color: l.color }; });
            c.deleted = false; c.updatedAt = Date.now(); c.dirty = true;
            db.blocks.push(c);
            made(tx, c);
            return c;
        });
        done(tx);
        save();
        sel = new Set(out.map(function (b) { return b.id; }));
        renderCanvas();
    }

    function chosenInOrder() { return ordered().filter(function (b) { return sel.has(b.id); }); }
    function copySel() { const l = chosenInOrder(); if (l.length) { clip = l.map(snap); pasteN = 0; } }
    function pasteClip() { if (clip.length) { pasteN++; addClones(clip, 30 * pasteN, 30 * pasteN); } }
    function duplicate() { addClones(chosenInOrder(), 24, 24); }

    function groupSel() {
        const items = selected();
        if (items.length < 2) return;
        const gid = crypto.randomUUID();
        mutate(items, function (b) { b.group = gid; });
    }
    function ungroupSel() { mutate(selected().filter(function (b) { return b.group; }), function (b) { b.group = null; }); }

    function setColor(color) {
        mutate(selected().filter(function (b) { return ["shape", "line", "text"].includes(b.type); }),
            function (b) { b.color = color || null; });
    }

    // Слои: все z пересчитываются в порядок 0..n-1
    function reorder(mode) {
        const list = ordered(), s = sel;
        if (!list.length || !s.size) return;
        let out = list.slice();
        if (mode === "front") out = list.filter(function (b) { return !s.has(b.id); }).concat(list.filter(function (b) { return s.has(b.id); }));
        else if (mode === "back") out = list.filter(function (b) { return s.has(b.id); }).concat(list.filter(function (b) { return !s.has(b.id); }));
        else if (mode === "up") {
            for (let i = out.length - 2; i >= 0; i--) {
                if (s.has(out[i].id) && !s.has(out[i + 1].id)) { const t = out[i]; out[i] = out[i + 1]; out[i + 1] = t; }
            }
        } else {
            for (let i = 1; i < out.length; i++) {
                if (s.has(out[i].id) && !s.has(out[i - 1].id)) { const t = out[i]; out[i] = out[i - 1]; out[i - 1] = t; }
            }
        }
        const tx = begin();
        out.forEach(function (b, i) {
            if ((b.z | 0) !== i || b.z == null) { watch(tx, b); b.z = i; touch(b); }
        });
        done(tx);
        save();
        renderCanvas();
    }

    function nudge(dx, dy) {
        mutate(selected(), function (b) {
            b.x += dx; b.y += dy;
            if (b.x2 != null) { b.x2 += dx; b.y2 += dy; }
        });
    }

    /* ---------- Панели ---------- */

    function updateCtx() {
        const items = selected(), bar = $("cv-ctx");
        bar.hidden = !items.length;
        if (!items.length) return;
        $("cv-colors").hidden = !items.some(function (b) { return ["shape", "line", "text"].includes(b.type); });
        bar.querySelector('[data-act="group"]').hidden = items.length < 2;
        bar.querySelector('[data-act="ungroup"]').hidden = !items.some(function (b) { return b.group; });
    }

    function updateNav() {
        $("cv-undo").disabled = hpos === 0;
        $("cv-redo").disabled = hpos >= hist.length;
        $("cv-grid").classList.toggle("on", gridOn());
        $("cv-snap").classList.toggle("on", snapOn());
        $("cv-mini").classList.toggle("on", miniOn());
    }

    function setTool(t) {
        const hadLink = !!linkFrom;
        tool = t;
        linkFrom = null;
        canvasEl.dataset.tool = t;
        document.querySelectorAll("#cv-tools [data-tool]").forEach(function (b) {
            b.classList.toggle("on", b.dataset.tool === t);
        });
        if (hadLink) renderCanvas();
    }

    COLORS.forEach(function (c) {
        const b = el("button", "sw");
        b.dataset.color = c;
        b.style.background = c;
        b.title = "Цвет";
        $("cv-colors").prepend(b);
    });
    const noColor = el("button", "sw none", "⌀");
    noColor.dataset.color = "";
    noColor.title = "Цвет по умолчанию";
    $("cv-colors").prepend(noColor);

    $("cv-tools").addEventListener("click", function (e) {
        const b = e.target.closest("[data-tool]");
        if (b) setTool(b.dataset.tool);
    });

    $("cv-ctx").addEventListener("click", function (e) {
        const b = e.target.closest("button");
        if (!b) return;
        if ("color" in b.dataset) { setColor(b.dataset.color); return; }
        const acts = {
            dup: duplicate, group: groupSel, ungroup: ungroupSel, del: delSel,
            front: function () { reorder("front"); }, up: function () { reorder("up"); },
            down: function () { reorder("down"); }, back: function () { reorder("back"); }
        };
        if (acts[b.dataset.act]) acts[b.dataset.act]();
    });
    $("cv-color").addEventListener("change", function () { setColor($("cv-color").value); });

    $("cv-undo").addEventListener("click", undo);
    $("cv-redo").addEventListener("click", redo);
    $("zoom-in").addEventListener("click", function () { zoomCenter(1.2); });
    $("zoom-out").addEventListener("click", function () { zoomCenter(1 / 1.2); });
    $("zoom-reset").addEventListener("click", function () { zoom = 1; pan.x = 20; pan.y = 20; setTransform(); });
    $("zoom-fit").addEventListener("click", fitAll);
    $("cv-grid").addEventListener("click", function () {
        // По кругу: точки, линии, без сетки
        if (!gridOn()) { ui.grid = true; ui.gridLines = false; }
        else if (!ui.gridLines) ui.gridLines = true;
        else ui.grid = false;
        saveUI(); setTransform(); updateNav();
    });
    $("cv-snap").addEventListener("click", function () { ui.snap = !snapOn(); saveUI(); updateNav(); });
    $("cv-mini").addEventListener("click", function () { ui.mini = !miniOn(); saveUI(); drawMini(); updateNav(); });
    $("cv-full").addEventListener("click", function () {
        const on = $("view-canvas").classList.toggle("full");
        document.body.classList.toggle("cv-fs", on);
        setTimeout(setTransform, 0);
    });

    /* ---------- Верхняя строка: холсты и заметки ---------- */

    $("canvas-add").addEventListener("change", function () {
        const id = $("canvas-add").value;
        if (!id) return;
        const c = viewCenter(), tx = begin();
        const b = newBlock("note", { ref: id, x: sn(c.x - 85 + Math.random() * 40), y: sn(c.y - 45 + Math.random() * 40) });
        made(tx, b);
        done(tx);
        sel = new Set([b.id]);
        save();
        renderCanvas();
    });

    $("canvas-img-btn").addEventListener("click", function () { $("canvas-img").click(); });
    $("canvas-img").addEventListener("change", async function () {
        const sources = await readImages($("canvas-img"));
        if (!sources.length) return;
        const c = viewCenter(), tx = begin(), ids = [];
        sources.forEach(function (src, i) { // раскладываем рядами по три
            const b = newBlock("image", { src: src, w: 240, x: sn(c.x - 120 + (i % 3) * 260), y: sn(c.y - 80 + Math.floor(i / 3) * 260) });
            made(tx, b);
            ids.push(b.id);
        });
        done(tx);
        sel = new Set(ids);
        save();
        renderCanvas();
    });

    $("link-color").addEventListener("change", function () {
        const s = selectedLink();
        if (!s) return;
        const tx = begin();
        watch(tx, s.a);
        s.l.color = $("link-color").value;
        touch(s.a);
        done(tx);
        save();
        renderCanvas();
    });
    $("link-del").addEventListener("click", function () {
        const s = selectedLink();
        if (s) {
            const tx = begin();
            watch(tx, s.a);
            s.a.links = s.a.links.filter(function (x) { return x !== s.l; });
            touch(s.a);
            done(tx);
            save();
        }
        selLink = null;
        renderCanvas();
    });
    $("link-done").addEventListener("click", function () { selLink = null; renderCanvas(); });

    $("canvas-select").addEventListener("change", function () {
        canvasId = ui.canvas = $("canvas-select").value;
        saveUI();
        sel = new Set(); selLink = null; linkFrom = null;
        resetHistory();
        renderCanvas();
    });
    $("canvas-new").addEventListener("click", function () {
        const name = (prompt("Название холста") || "").trim().slice(0, MAX_FOLDER);
        if (!name) return;
        const c = { id: crypto.randomUUID(), name: name, updatedAt: Date.now(), deleted: false, dirty: true };
        db.canvases.push(c);
        canvasId = ui.canvas = c.id;
        saveUI();
        save();
        sel = new Set();
        resetHistory();
        renderCanvas();
    });
    $("canvas-rename").addEventListener("click", function () {
        const c = curCanvas();
        const name = (prompt("Новое название", c.name) || "").trim().slice(0, MAX_FOLDER);
        if (!name) return;
        c.name = name;
        touch(c);
        save();
        renderCanvas();
    });
    $("canvas-del").addEventListener("click", function () {
        const c = curCanvas();
        if (!confirm("Удалить холст «" + c.name + "»? Сами заметки останутся.")) return;
        db.blocks.forEach(function (b) { if (b.canvasId === c.id && !b.deleted) tombstone(b); });
        tombstone(c);
        canvasId = ui.canvas = null;
        saveUI();
        save();
        sel = new Set();
        resetHistory();
        renderCanvas();
    });

    /* ---------- Жесты: мышь, палец, перо ---------- */

    function run(gesture) { g = gesture; busy = true; }

    function endGesture(e) {
        const x = g;
        g = null;
        busy = false;
        if (x) x.end(e);
        if (needRender) renderCanvas();
        if (typeof flushRemote === "function") flushRemote();
    }

    function tap(b) {
        const now = Date.now();
        if (lastTap.id === b.id && now - lastTap.t < 380) { lastTap = { id: null, t: 0 }; enterEdit(b); }
        else lastTap = { id: b.id, t: now };
    }

    function startPan(e) {
        const ox = pan.x, oy = pan.y, sx = e.clientX, sy = e.clientY;
        let moved = false;
        canvasEl.classList.add("panning");
        run({
            move: function (ev) {
                const dx = ev.clientX - sx, dy = ev.clientY - sy;
                if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
                pan.x = ox + dx; pan.y = oy + dy;
                setTransform();
            },
            end: function () {
                canvasEl.classList.remove("panning");
                if (!moved && tool === "select" && !spaceDown) setSel([]);
            }
        });
    }

    function startBand(e, w) {
        const base = e.shiftKey ? new Set(sel) : new Set();
        const band = el("div", "band");
        plane.append(band);
        let moved = false;
        run({
            move: function (ev) {
                if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
                moved = true;
                const p = toWorld(ev.clientX, ev.clientY);
                const x1 = Math.min(w.x, p.x), y1 = Math.min(w.y, p.y), x2 = Math.max(w.x, p.x), y2 = Math.max(w.y, p.y);
                band.style.left = x1 + "px"; band.style.top = y1 + "px";
                band.style.width = (x2 - x1) + "px"; band.style.height = (y2 - y1) + "px";
                const hit = new Set(base);
                curList.forEach(function (b) {
                    const bb = bbox(b);
                    if (bb.x <= x2 && bb.x + bb.w >= x1 && bb.y <= y2 && bb.y + bb.h >= y1) {
                        groupIds(b).forEach(function (id) { hit.add(id); });
                    }
                });
                sel = hit;
                selLink = null;
                paintSel();
            },
            end: function () {
                band.remove();
                if (!moved && !e.shiftKey) setSel([]);
            }
        });
    }

    function startMove(e, b) {
        const ids = groupIds(b);
        if (e.shiftKey) {
            const all = ids.every(function (id) { return sel.has(id); });
            ids.forEach(function (id) { if (all) sel.delete(id); else sel.add(id); });
            selLink = null;
            paintSel();
        } else if (!sel.has(b.id)) {
            setSel(ids);
        }
        const items = selected();
        if (!items.length) return;
        const tx = begin();
        items.forEach(function (x) { watch(tx, x); });
        const st = items.map(function (x) { return { b: x, x: x.x, y: x.y, x2: x.x2, y2: x.y2 }; });
        const sx = e.clientX, sy = e.clientY;
        let moved = false;
        run({
            move: function (ev) {
                if (!moved) {
                    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
                    moved = true;
                }
                let dx = (ev.clientX - sx) / zoom, dy = (ev.clientY - sy) / zoom;
                if (snapOn()) { dx = sn(st[0].x + dx) - st[0].x; dy = sn(st[0].y + dy) - st[0].y; }
                st.forEach(function (s) {
                    s.b.x = Math.round(s.x + dx); s.b.y = Math.round(s.y + dy);
                    if (s.x2 != null) { s.b.x2 = Math.round(s.x2 + dx); s.b.y2 = Math.round(s.y2 + dy); }
                    geom(s.b);
                });
                drawLinks(); drawSel(); drawMini();
            },
            end: function () {
                if (moved) {
                    st.forEach(function (s) { touch(s.b); });
                    done(tx);
                    save();
                    return;
                }
                if (!e.shiftKey && sel.size > 1) setSel(ids);
                tap(b);
            }
        });
    }

    function startCreate(e, w) {
        const t = tool, tx = begin(), p0 = { x: sn(w.x), y: sn(w.y) };
        let b = null, moved = false;
        const make = function () {
            let props;
            if (t === "text") props = { x: p0.x, y: p0.y, w: 200 };
            else if (t === "line" || t === "arrow") props = { kind: t, x: p0.x, y: p0.y, x2: p0.x, y2: p0.y };
            else props = { kind: t, x: p0.x, y: p0.y, w: 20, h: 20 };
            b = newBlock(t === "text" ? "text" : (t === "line" || t === "arrow") ? "line" : "shape", props);
            made(tx, b);
            mount(b);
        };
        run({
            move: function (ev) {
                if (!moved) {
                    if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
                    moved = true;
                    make();
                }
                const p = toWorld(ev.clientX, ev.clientY), px = sn(p.x), py = sn(p.y);
                if (b.type === "line") { b.x2 = px; b.y2 = py; }
                else if (b.type === "shape") {
                    b.x = Math.min(p0.x, px); b.y = Math.min(p0.y, py);
                    b.w = Math.max(20, Math.abs(px - p0.x)); b.h = Math.max(20, Math.abs(py - p0.y));
                } else {
                    b.x = Math.min(p0.x, px); b.w = Math.max(80, Math.abs(px - p0.x));
                }
                geom(b);
            },
            end: function () {
                if (!b) { // клик без перетаскивания: берём размер по умолчанию
                    make();
                    if (b.type === "line") { b.x2 = p0.x + 160; }
                    else if (b.type === "shape") {
                        b.w = 160; b.h = t === "diamond" ? 120 : 100;
                        b.x = p0.x - b.w / 2; b.y = p0.y - b.h / 2;
                    }
                    geom(b);
                }
                touch(b);
                done(tx);
                save();
                sel = new Set([b.id]);
                setTool("select");
                renderCanvas();
                if (b.type === "text") enterEdit(b);
            }
        });
    }

    function startHandle(e, name) {
        const items = selected();
        if (!items.length) return;
        const tx = begin();
        items.forEach(function (b) { watch(tx, b); });

        if (name === "p1" || name === "p2") {
            const b = items[0];
            run({
                move: function (ev) {
                    const p = toWorld(ev.clientX, ev.clientY);
                    if (name === "p1") { b.x = sn(p.x); b.y = sn(p.y); } else { b.x2 = sn(p.x); b.y2 = sn(p.y); }
                    geom(b); drawSel(); drawMini();
                },
                end: function () { touch(b); done(tx); save(); }
            });
            return;
        }

        const bb = unionBox(items);
        const right = name.indexOf("e") >= 0, bottom = name.indexOf("s") >= 0;
        const anchor = { x: right ? bb.x : bb.x + bb.w, y: bottom ? bb.y : bb.y + bb.h };
        const corner = { x: right ? bb.x + bb.w : bb.x, y: bottom ? bb.y + bb.h : bb.y };
        const uniform = items.length > 1 || items[0].type === "image";
        const st = items.map(function (b) {
            const e2 = els[b.id], ta = e2 && e2.querySelector("textarea");
            return { b: b, x: b.x, y: b.y, x2: b.x2, y2: b.y2,
                w: e2 ? e2.offsetWidth : (b.w || 170),
                h: b.type === "text" && ta ? ta.offsetHeight : (e2 ? e2.offsetHeight : (b.h || 90)) };
        });
        run({
            move: function (ev) {
                const p = toWorld(ev.clientX, ev.clientY);
                let sx = Math.abs(corner.x - anchor.x) < 1 ? 1 : (p.x - anchor.x) / (corner.x - anchor.x);
                let sy = Math.abs(corner.y - anchor.y) < 1 ? 1 : (p.y - anchor.y) / (corner.y - anchor.y);
                sx = clamp(sx, 0.1, 20); sy = clamp(sy, 0.1, 20);
                if (uniform) { const k = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy; sx = k; sy = k; }
                st.forEach(function (s) {
                    const b = s.b;
                    b.x = Math.round(anchor.x + (s.x - anchor.x) * sx);
                    b.y = Math.round(anchor.y + (s.y - anchor.y) * sy);
                    if (b.type === "line") {
                        b.x2 = Math.round(anchor.x + (s.x2 - anchor.x) * sx);
                        b.y2 = Math.round(anchor.y + (s.y2 - anchor.y) * sy);
                    } else if (b.type !== "note") {
                        b.w = Math.round(clamp(s.w * sx, 20, 2000));
                        if (b.type === "shape" || b.type === "text") b.h = Math.round(clamp(s.h * sy, 20, 2000));
                    }
                    geom(b);
                });
                drawLinks(); drawSel(); drawMini();
            },
            end: function () { st.forEach(function (s) { touch(s.b); }); done(tx); save(); }
        });
    }

    function startGesture(e) {
        const node = e.target.closest("[data-id]");
        const b = node ? byId(node.dataset.id) : null;
        const hnd = e.target.closest(".hnd");
        if (hnd) { startHandle(e, hnd.dataset.h); return; }
        if (tool === "link") { if (b) pickLink(b); return; }
        if (CREATE_TOOLS.indexOf(tool) >= 0) { startCreate(e, toWorld(e.clientX, e.clientY)); return; }
        if (tool === "hand" || spaceDown || e.button === 1 || (!b && e.pointerType !== "mouse")) { startPan(e); return; }
        if (b) { startMove(e, b); return; }
        startBand(e, toWorld(e.clientX, e.clientY));
    }

    function beginPinch() {
        if (g) endGesture();
        const pts = Array.from(ptrs.values()), r = canvasEl.getBoundingClientRect();
        const mx = (pts[0].x + pts[1].x) / 2 - r.left, my = (pts[0].y + pts[1].y) / 2 - r.top;
        pinch = { d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, z: zoom,
            wx: (mx - pan.x) / zoom, wy: (my - pan.y) / zoom };
    }

    function doPinch() {
        const pts = Array.from(ptrs.values()), r = canvasEl.getBoundingClientRect();
        const mx = (pts[0].x + pts[1].x) / 2 - r.left, my = (pts[0].y + pts[1].y) / 2 - r.top;
        const nz = clamp(pinch.z * (Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) / pinch.d), MIN_ZOOM, MAX_ZOOM);
        zoom = nz;
        pan.x = mx - pinch.wx * nz;
        pan.y = my - pinch.wy * nz;
        setTransform();
    }

    canvasEl.addEventListener("pointerdown", function (e) {
        if (e.target.closest(".cv-ui, button, textarea, input, select, .hit")) return;
        if (e.pointerType === "mouse" && e.button > 1) return;
        const a = document.activeElement;
        if (a && a.tagName === "TEXTAREA" && plane.contains(a)) a.blur();
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { canvasEl.setPointerCapture(e.pointerId); } catch (x) { /* не критично */ }
        if (e.pointerType !== "mouse" && ptrs.size >= 2) { beginPinch(); return; }
        if (ptrs.size > 1) return;
        startGesture(e);
    });

    canvasEl.addEventListener("pointermove", function (e) {
        if (!ptrs.has(e.pointerId)) return;
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch) { if (ptrs.size >= 2) doPinch(); return; }
        if (g) g.move(e);
    });

    function onUp(e) {
        if (!ptrs.has(e.pointerId)) return;
        ptrs.delete(e.pointerId);
        try { canvasEl.releasePointerCapture(e.pointerId); } catch (x) { /* не критично */ }
        if (pinch) { if (ptrs.size < 2) pinch = null; return; }
        if (g) endGesture(e);
    }
    canvasEl.addEventListener("pointerup", onUp);
    canvasEl.addEventListener("pointercancel", onUp);
    canvasEl.addEventListener("contextmenu", function (e) { e.preventDefault(); });

    canvasEl.addEventListener("wheel", function (e) {
        if (e.target.closest(".cv-ui")) return;
        e.preventDefault();
        const r = canvasEl.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    window.addEventListener("resize", function () { if (view === "canvas") drawMini(); });

    /* ---------- Горячие клавиши ---------- */

    document.addEventListener("keydown", function (e) {
        if (view !== "canvas" || $("view-canvas").hidden) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        const mod = e.ctrlKey || e.metaKey, code = e.code;

        if (code === "Space") { spaceDown = true; canvasEl.classList.add("hand-ready"); e.preventDefault(); return; }
        if (mod) {
            const acts = {
                KeyZ: function () { if (e.shiftKey) redo(); else undo(); },
                KeyY: redo,
                KeyC: copySel,
                KeyX: function () { copySel(); delSel(); },
                KeyV: pasteClip,
                KeyD: duplicate,
                KeyA: function () { setSel(curList.map(function (b) { return b.id; })); },
                KeyG: function () { if (e.shiftKey) ungroupSel(); else groupSel(); },
                BracketRight: function () { reorder(e.shiftKey ? "front" : "up"); },
                BracketLeft: function () { reorder(e.shiftKey ? "back" : "down"); }
            };
            if (acts[code]) { e.preventDefault(); acts[code](); }
            return;
        }
        const step = (e.shiftKey ? 10 : 1) * (snapOn() ? GRID : 1);
        if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); delSel(); }
        else if (e.key === "Escape") { linkFrom = null; setTool("select"); setSel([]); renderCanvas(); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); nudge(-step, 0); }
        else if (e.key === "ArrowRight") { e.preventDefault(); nudge(step, 0); }
        else if (e.key === "ArrowUp") { e.preventDefault(); nudge(0, -step); }
        else if (e.key === "ArrowDown") { e.preventDefault(); nudge(0, step); }
        else if (e.shiftKey && code === "Digit1") fitAll();
        else if (e.key === "+" || e.key === "=") zoomCenter(1.2);
        else if (e.key === "-") zoomCenter(1 / 1.2);
        else if (TOOL_KEYS[code]) setTool(TOOL_KEYS[code]);
    });

    document.addEventListener("keyup", function (e) {
        if (e.code === "Space") { spaceDown = false; canvasEl.classList.remove("hand-ready"); }
    });

    setTool("select");
})();

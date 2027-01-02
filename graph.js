/* Граф заметок и ссылки вида [[Название]] по всему сайту */
(function () {
    "use strict";
    const root = $("view-graph");
    const LINK = /\[\[([^\[\]\n]{1,200})\]\]/g;
    const alive = function (list) { return list.filter(function (x) { return !x.deleted; }); };
    const norm = function (s) { return String(s || "").trim().toLowerCase(); };
    const findNote = function (name) { return alive(db.notes).find(function (n) { return norm(n.title) === norm(name); }); };
    const noteText = function (n) {
        return n.rich ? new DOMParser().parseFromString(n.text, "text/html").body.textContent : String(n.text || "");
    };

    const NS = "http://www.w3.org/2000/svg";
    const cam = { x: 20, y: 20, z: 1 };
    const pointers = new Map();
    let drag = null, pinch = 0;

    function make(tag, attrs, parent) {
        const node = document.createElementNS(NS, tag);
        Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
        if (parent) parent.append(node);
        return node;
    }

    window.renderGraph = function () {
        if (pointers.size) return; // пока пользователь двигает граф, не перерисовываем
        const pos = ui.graphPos || (ui.graphPos = {});
        const notes = alive(db.notes), folders = alive(db.folders);
        // Начальная расстановка: папки по три в ряд, заметки без папки ниже
        folders.forEach(function (f, i) {
            const x = (i % 3) * 360 + 80, y = Math.floor(i / 3) * 300 + 90;
            const inside = notes.filter(function (n) { return n.folderId === f.id; });
            if (!inside.length && !pos["f" + f.id]) pos["f" + f.id] = { x: x, y: y };
            inside.forEach(function (n, k) {
                if (!pos["n" + n.id]) pos["n" + n.id] = { x: x + (k % 3) * 100, y: y + Math.floor(k / 3) * 70 };
            });
        });
        const top = Math.ceil(folders.length / 3) * 300 + 90;
        let free = 0;
        notes.forEach(function (n) {
            if (!pos["n" + n.id]) { pos["n" + n.id] = { x: (free % 6) * 150 + 80, y: top + Math.floor(free / 6) * 90 }; free++; }
        });

        const hint = el("p", "hint", "Тяните точку или коробку. Пустое место двигает граф, колесо или щипок меняет масштаб.");
        const svg = make("svg", { "class": "graph-svg" });
        const world = make("g", {}, svg);
        const boxes = make("g", {}, world), lines = make("g", {}, world), dots = make("g", {}, world);
        const drawn = [];

        function camera() { world.setAttribute("transform", "translate(" + cam.x + " " + cam.y + ") scale(" + cam.z + ")"); }

        // Коробка папки растягивается вокруг своих заметок
        const folderBoxes = folders.map(function (f) {
            const g = make("g", { "class": "graph-box" }, boxes);
            const rect = make("rect", { rx: 12 }, g);
            const title = make("text", {}, g);
            title.textContent = "📁 " + f.name;
            const inside = notes.filter(function (n) { return n.folderId === f.id; });
            const keys = inside.length ? inside.map(function (n) { return "n" + n.id; }) : ["f" + f.id];
            g.dataset.keys = keys.join(" ");
            return { rect: rect, title: title, keys: keys };
        });
        const circles = notes.map(function (n) {
            const g = make("g", { "class": "graph-node" }, dots);
            make("circle", { r: 9 }, g);
            const name = n.title || "Без названия";
            make("text", { y: 26, "text-anchor": "middle" }, g).textContent = name.length > 28 ? name.slice(0, 27) + "…" : name;
            g.dataset.keys = "n" + n.id;
            g.dataset.note = n.id;
            Array.from(noteText(n).matchAll(LINK)).forEach(function (m) {
                const to = findNote(m[1]);
                if (to && to.id !== n.id) drawn.push({ from: n.id, to: to.id, line: make("line", {}, lines) });
            });
            return { g: g, key: "n" + n.id };
        });

        function place() {
            circles.forEach(function (c) { c.g.setAttribute("transform", "translate(" + pos[c.key].x + " " + pos[c.key].y + ")"); });
            folderBoxes.forEach(function (b) {
                const xs = b.keys.map(function (k) { return pos[k].x; }), ys = b.keys.map(function (k) { return pos[k].y; });
                const x = Math.min.apply(null, xs) - 70, y = Math.min.apply(null, ys) - 50;
                b.rect.setAttribute("x", x);
                b.rect.setAttribute("y", y);
                b.rect.setAttribute("width", Math.max.apply(null, xs) - x + 70);
                b.rect.setAttribute("height", Math.max.apply(null, ys) - y + 50);
                b.title.setAttribute("x", x + 12);
                b.title.setAttribute("y", y + 22);
            });
            drawn.forEach(function (l) {
                const a = pos["n" + l.from], b = pos["n" + l.to];
                l.line.setAttribute("x1", a.x); l.line.setAttribute("y1", a.y);
                l.line.setAttribute("x2", b.x); l.line.setAttribute("y2", b.y);
            });
        }

        function zoom(factor, cx, cy) {
            const r = svg.getBoundingClientRect();
            const next = Math.max(0.2, Math.min(3, cam.z * factor));
            const px = cx - r.left, py = cy - r.top;
            cam.x = px - (px - cam.x) * next / cam.z;
            cam.y = py - (py - cam.y) * next / cam.z;
            cam.z = next;
            camera();
        }
        svg.addEventListener("wheel", function (e) {
            e.preventDefault();
            zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
        }, { passive: false });

        const spread = function () {
            const p = Array.from(pointers.values());
            return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        };
        svg.addEventListener("pointerdown", function (e) {
            if (e.button > 0) return;
            svg.setPointerCapture(e.pointerId);
            pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (pointers.size === 2) { pinch = spread(); drag = null; return; }
            const item = e.target.closest("[data-keys]");
            drag = { x: e.clientX, y: e.clientY, moved: false,
                keys: item ? item.dataset.keys.split(" ") : null, note: item && item.dataset.note };
        });
        svg.addEventListener("pointermove", function (e) {
            if (!pointers.has(e.pointerId)) return;
            pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (pointers.size === 2) {
                const now = spread(), p = Array.from(pointers.values());
                if (pinch) zoom(now / pinch, (p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
                pinch = now;
                return;
            }
            if (!drag) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 5) return;
            drag.moved = true;
            drag.x = e.clientX;
            drag.y = e.clientY;
            if (drag.keys) {
                drag.keys.forEach(function (k) { pos[k].x += dx / cam.z; pos[k].y += dy / cam.z; });
                place();
            } else { cam.x += dx; cam.y += dy; camera(); }
        });
        function up(e) {
            pointers.delete(e.pointerId);
            const done = drag;
            drag = null;
            if (!done) return;
            if (done.moved) saveUI();
            else if (done.note && e.type === "pointerup") openNote(done.note);
        }
        svg.addEventListener("pointerup", up);
        svg.addEventListener("pointercancel", up);

        camera();
        place();
        root.replaceChildren(hint, svg);
    };

    /* Кнопка перехода появляется, когда нажали на ссылку в любом тексте сайта */
    const go = el("button", "link-go");
    go.hidden = true;
    document.body.append(go);
    let target = "";

    function linkAt(text, pos) {
        const found = Array.from(text.matchAll(LINK)).find(function (m) { return pos >= m.index && pos <= m.index + m[0].length; });
        return found ? found[1].trim() : "";
    }

    document.addEventListener("click", function (e) {
        if (e.target === go) return;
        go.hidden = true;
        let name = "";
        const field = e.target;
        if (field.tagName === "TEXTAREA" || field.type === "text") {
            name = linkAt(field.value, field.selectionStart);
        } else {
            const s = getSelection();
            const node = s.anchorNode;
            if (node && node.nodeType === 3 && field.contains(node)) name = linkAt(node.textContent, s.anchorOffset);
        }
        if (!name) return;
        target = name;
        const project = alive(db.projects).find(function (p) { return norm(p.name) === norm(name); });
        go.textContent = findNote(name) || project ? "Перейти: " + name + " →" : "Создать заметку «" + name + "»";
        go.style.left = Math.max(8, Math.min(e.clientX, innerWidth - 240)) + "px";
        go.style.top = Math.min(e.clientY + 14, innerHeight - 56) + "px";
        go.hidden = false;
    });

    go.addEventListener("click", function () {
        go.hidden = true;
        const note = findNote(target);
        const project = alive(db.projects).find(function (p) { return norm(p.name) === norm(target); });
        if (note) openNote(note.id);
        else if (project) showProject(project.id);
        else {
            $("new-note").click();
            $("note-title").value = target;
            $("note-title").dispatchEvent(new Event("input", { bubbles: true }));
        }
    });
    document.addEventListener("scroll", function () { go.hidden = true; }, true);

    // Выбор «Ссылка» в панели редактора вставляет [[Название]]
    const pick = $("fmt-link");
    function fill() {
        pick.replaceChildren(new Option("🔗 Ссылка", ""));
        alive(db.notes).forEach(function (n) { if (n.title) pick.add(new Option(n.title, n.title)); });
    }
    pick.addEventListener("pointerdown", fill);
    pick.addEventListener("focus", fill);
    pick.addEventListener("change", function () {
        if (pick.value) fmt("insertText", "[[" + pick.value + "]]");
        pick.value = "";
    });
    fill();
    if (view === "graph") renderGraph();
})();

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

    window.renderGraph = function () {
        root.replaceChildren(el("p", "hint", "Линии показывают ссылки [[Название]] между заметками. Нажмите на заметку, чтобы открыть."));
        const board = el("div", "graph");
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        board.append(svg);
        const notes = alive(db.notes), chips = {}, used = {};
        alive(db.folders).concat([{ id: null, name: "Без папки" }]).forEach(function (f) {
            const inside = notes.filter(function (n) { return !used[n.id] && (f.id === null || n.folderId === f.id); });
            if (f.id === null && !inside.length) return;
            const box = el("div", "graph-folder");
            box.append(el("h3", "", "📁 " + f.name));
            inside.forEach(function (n) {
                used[n.id] = true;
                const chip = el("button", "graph-note", n.title || "Без названия");
                chip.addEventListener("click", function () { openNote(n.id); });
                chips[n.id] = chip;
                box.append(chip);
            });
            board.append(box);
        });
        root.append(board);
        const base = board.getBoundingClientRect();
        const center = function (c) {
            const r = c.getBoundingClientRect();
            return [r.left - base.left + r.width / 2, r.top - base.top + r.height / 2];
        };
        notes.forEach(function (n) {
            Array.from(noteText(n).matchAll(LINK)).forEach(function (m) {
                const to = findNote(m[1]);
                if (!to || to.id === n.id || !chips[n.id] || !chips[to.id]) return;
                const a = center(chips[n.id]), b = center(chips[to.id]);
                const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
                [["x1", a[0]], ["y1", a[1]], ["x2", b[0]], ["y2", b[1]]].forEach(function (p) { line.setAttribute(p[0], p[1]); });
                svg.append(line);
            });
        });
    };
    window.addEventListener("resize", function () { if (view === "graph") renderGraph(); });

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

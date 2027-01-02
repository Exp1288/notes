/* Ссылки [[текст]]: синие и подчёркнутые, переход при наведении, двойное нажатие для правки */
(function () {
    "use strict";
    const LINK = /\[\[([^\[\]\n]{1,200})\]\]/g;
    const alive = function (list) { return list.filter(function (x) { return !x.deleted; }); };
    const norm = function (s) { return String(s || "").trim().toLowerCase(); };

    // Всё, на что можно сослаться. Порядок решает, что откроется при одинаковых названиях
    const KINDS = [
        { title: "Заметки", list: function () { return db.notes; }, name: "title",
            open: function (id) { openNote(id); } },
        { title: "Проекты", list: function () { return db.projects; }, name: "name",
            open: function (id) { showProject(id); } },
        { title: "Навыки", list: function () { return db.skills; }, name: "name",
            open: function (id) { skillNav.set(id); view = "skills"; render(); } },
        { title: "Холсты", list: function () { return db.canvases; }, name: "name",
            open: function (id) { canvasId = id; view = "canvas"; render(); } }
    ];
    function resolve(name) {
        for (const kind of KINDS) {
            const item = alive(kind.list()).find(function (x) { return norm(x[kind.name]) === norm(name); });
            if (item) return function () { kind.open(item.id); };
        }
        return null;
    }

    // Обычные адреса: https://… и www.… (точка или скобка в конце в адрес не входит)
    const URLS = /(?:https?:\/\/|www\.)[^\s<>"\[\]]*[^\s<>"\[\].,;:!?)»]/gi;
    const href = function (u) { return /^www\./i.test(u) ? "https://" + u : u; };
    function tokens(text) {
        const wiki = Array.from(text.matchAll(LINK)).map(function (m) {
            return { start: m.index, end: m.index + m[0].length, text: m[1], url: false };
        });
        const web = Array.from(text.matchAll(URLS)).map(function (m) {
            return { start: m.index, end: m.index + m[0].length, text: m[0], url: true };
        }).filter(function (u) { return !wiki.some(function (w) { return u.start < w.end && u.end > w.start; }); });
        return wiki.concat(web).sort(function (a, b) { return a.start - b.start; });
    }

    // Превращает [[текст]] в ссылку. Ту, внутри которой стоит курсор, не трогаем: её правят
    function decorate(box) {
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
            if (!walker.currentNode.parentElement.closest(".wl, textarea")) nodes.push(walker.currentNode);
        }
        const sel = getSelection();
        nodes.forEach(function (node) {
            tokens(node.textContent).reverse().forEach(function (t) {
                const start = t.start, end = t.end;
                const here = sel.anchorNode === node;
                // Адрес, который ещё печатают (курсор в конце), пока не трогаем
                if (here && sel.anchorOffset > start && (sel.anchorOffset < end || (t.url && sel.anchorOffset === end))) return;
                const typed = here && sel.anchorOffset === end;
                const rest = node.splitText(start);
                rest.splitText(end - start);
                const link = el("span", t.url ? "wl url" : "wl", t.text);
                link.contentEditable = "false";
                rest.replaceWith(link);
                if (typed) { // только что допечатали: ставим курсор после ссылки
                    let after = link.nextSibling;
                    if (!after || after.nodeType !== 3 || !after.textContent) {
                        after = document.createTextNode("\u00a0");
                        link.after(after);
                        sel.collapse(after, 1);
                    } else sel.collapse(after, 0);
                }
            });
        });
    }

    // Для сохранения возвращаем ссылкам вид [[текст]]
    window.linksRaw = function (box) {
        const copy = box.cloneNode(true);
        copy.querySelectorAll(".wl").forEach(function (a) { a.replaceWith(a.classList.contains("url") ? a.textContent : "[[" + a.textContent + "]]"); });
        return copy.innerHTML;
    };

    const boxes = [editorEl, $("view-skills")];
    let timer = 0;
    function later() {
        clearTimeout(timer);
        timer = setTimeout(function () { boxes.forEach(decorate); }, 0);
    }
    boxes.forEach(function (box) {
        new MutationObserver(later).observe(box, { childList: true, subtree: true, characterData: true });
    });
    document.addEventListener("selectionchange", later);
    later();

    const go = el("button", "link-go");
    go.hidden = true;
    document.body.append(go);
    let target = "", hideTimer = 0;

    let web = false;
    function show(name, x, y, isUrl) {
        clearTimeout(hideTimer);
        target = name;
        web = !!isUrl;
        go.textContent = web ? "Открыть " + name.replace(/^https?:\/\//i, "") + " ↗"
            : resolve(name) ? "Перейти: " + name + " →" : "Создать заметку «" + name + "»";
        go.style.left = Math.max(8, Math.min(x, innerWidth - 240)) + "px";
        go.style.top = Math.min(y, innerHeight - 56) + "px";
        go.hidden = false;
    }
    function showFor(link) {
        const r = link.getBoundingClientRect();
        show(link.textContent.trim(), r.left, r.bottom + 2, link.classList.contains("url"));
    }
    function hideSoon() { // задержка, чтобы успеть довести курсор до кнопки
        clearTimeout(hideTimer);
        hideTimer = setTimeout(function () { go.hidden = true; }, 350);
    }

    document.addEventListener("mouseover", function (e) {
        if (e.target === go) clearTimeout(hideTimer);
        else if (e.target.classList.contains("wl")) showFor(e.target);
    });
    document.addEventListener("mouseout", function (e) {
        if (e.target === go || e.target.classList.contains("wl")) hideSoon();
    });

    // Двойное нажатие снова показывает [[текст]] для правки
    document.addEventListener("dblclick", function (e) {
        const link = e.target;
        if (!link.classList.contains("wl") || !editorEl.contains(link)) return;
        const isUrl = link.classList.contains("url");
        const text = document.createTextNode(isUrl ? link.textContent : "[[" + link.textContent + "]]");
        link.replaceWith(text);
        editorEl.focus();
        getSelection().collapse(text, text.length - (isUrl ? 0 : 2));
        go.hidden = true;
    });

    // Касание на телефоне, а также ссылки в полях ввода, где цвет показать нельзя
    document.addEventListener("click", function (e) {
        const field = e.target;
        if (field === go) return;
        if (field.classList.contains("wl")) { showFor(field); return; }
        go.hidden = true;
        if (field.tagName !== "TEXTAREA" && field.type !== "text") return;
        const found = tokens(field.value).find(function (t) {
            return field.selectionStart >= t.start && field.selectionStart <= t.end;
        });
        if (found) show(found.text.trim(), e.clientX, e.clientY + 14, found.url);
    });

    go.addEventListener("click", function () {
        go.hidden = true;
        if (web) { window.open(href(target), "_blank", "noopener,noreferrer"); return; }
        const openTarget = resolve(target);
        if (openTarget) openTarget();
        else {
            $("new-note").click();
            $("note-title").value = target;
            $("note-title").dispatchEvent(new Event("input", { bubbles: true }));
        }
    });
    document.addEventListener("scroll", function () { go.hidden = true; }, true);

    // Список «Ссылка» в панели редактора вставляет [[Название]]
    const pick = $("fmt-link");
    function fill() {
        pick.replaceChildren(new Option("🔗 Ссылка", ""));
        KINDS.forEach(function (kind) {
            const group = document.createElement("optgroup");
            group.label = kind.title;
            alive(kind.list()).forEach(function (x) { if (x[kind.name]) group.append(new Option(x[kind.name], x[kind.name])); });
            if (group.childElementCount) pick.append(group);
        });
    }
    pick.addEventListener("pointerdown", fill);
    pick.addEventListener("focus", fill);
    pick.addEventListener("change", function () {
        if (pick.value) fmt("insertText", "[[" + pick.value + "]]");
        pick.value = "";
    });
    fill();
})();

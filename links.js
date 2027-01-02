/* Ссылки [[текст]]: синие и подчёркнутые, переход при наведении, двойное нажатие для правки */
(function () {
    "use strict";
    const LINK = /\[\[([^\[\]\n]{1,200})\]\]/g;
    const alive = function (list) { return list.filter(function (x) { return !x.deleted; }); };
    const norm = function (s) { return String(s || "").trim().toLowerCase(); };
    const findNote = function (name) { return alive(db.notes).find(function (n) { return norm(n.title) === norm(name); }); };
    const findProject = function (name) { return alive(db.projects).find(function (p) { return norm(p.name) === norm(name); }); };

    // Превращает [[текст]] в ссылку. Ту, внутри которой стоит курсор, не трогаем: её правят
    function decorate(box) {
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
            if (!walker.currentNode.parentElement.closest(".wl, textarea")) nodes.push(walker.currentNode);
        }
        const sel = getSelection();
        nodes.forEach(function (node) {
            const found = Array.from(node.textContent.matchAll(LINK)).reverse();
            found.forEach(function (m) {
                const start = m.index, end = start + m[0].length;
                const here = sel.anchorNode === node;
                if (here && sel.anchorOffset > start && sel.anchorOffset < end) return;
                const typed = here && sel.anchorOffset === end;
                const rest = node.splitText(start);
                rest.splitText(m[0].length);
                const link = el("span", "wl", m[1]);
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
        copy.querySelectorAll(".wl").forEach(function (a) { a.replaceWith("[[" + a.textContent + "]]"); });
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

    function show(name, x, y) {
        clearTimeout(hideTimer);
        target = name;
        go.textContent = findNote(name) || findProject(name) ? "Перейти: " + name + " →" : "Создать заметку «" + name + "»";
        go.style.left = Math.max(8, Math.min(x, innerWidth - 240)) + "px";
        go.style.top = Math.min(y, innerHeight - 56) + "px";
        go.hidden = false;
    }
    function showFor(link) {
        const r = link.getBoundingClientRect();
        show(link.textContent.trim(), r.left, r.bottom + 2);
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
        const text = document.createTextNode("[[" + link.textContent + "]]");
        link.replaceWith(text);
        editorEl.focus();
        getSelection().collapse(text, text.length - 2);
        go.hidden = true;
    });

    // Касание на телефоне, а также ссылки в полях ввода, где цвет показать нельзя
    document.addEventListener("click", function (e) {
        const field = e.target;
        if (field === go) return;
        if (field.classList.contains("wl")) { showFor(field); return; }
        go.hidden = true;
        if (field.tagName !== "TEXTAREA" && field.type !== "text") return;
        const found = Array.from(field.value.matchAll(LINK)).find(function (m) {
            return field.selectionStart >= m.index && field.selectionStart <= m.index + m[0].length;
        });
        if (found) show(found[1].trim(), e.clientX, e.clientY + 14);
    });

    go.addEventListener("click", function () {
        go.hidden = true;
        const note = findNote(target), project = findProject(target);
        if (note) openNote(note.id);
        else if (project) showProject(project.id);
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
        alive(db.notes).forEach(function (n) { if (n.title) pick.add(new Option(n.title, n.title)); });
    }
    pick.addEventListener("pointerdown", fill);
    pick.addEventListener("focus", fill);
    pick.addEventListener("change", function () {
        if (pick.value) fmt("insertText", "[[" + pick.value + "]]");
        pick.value = "";
    });
    fill();
})();

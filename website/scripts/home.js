(() => {
  const root = document.documentElement;
  const themeToggle = document.getElementById("themeToggle");
  const themeKey = "pi-studio-theme";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const precisePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

  function applyTheme(theme) {
    root.dataset.theme = theme;
    const dark = theme === "dark";
    themeToggle.textContent = dark ? "◑" : "◐";
    themeToggle.setAttribute("aria-label", dark ? "切换到浅色" : "切换到深色");
  }

  try {
    applyTheme(localStorage.getItem(themeKey) === "dark" ? "dark" : "light");
  } catch {
    applyTheme("light");
  }
  themeToggle.hidden = false;
  themeToggle.addEventListener("click", () => {
    applyTheme(root.dataset.theme === "dark" ? "light" : "dark");
    try {
      localStorage.setItem(themeKey, root.dataset.theme);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  });

  /* =========================================================
     1. PREPARE SCROLL-SCRUBBED CHARACTER SPLIT (Two26 Manifesto!)
     ========================================================= */
  const splitTarget = document.querySelector("[data-split-scrub]");
  let splitChars = [];
  if (splitTarget) {
    const raw = splitTarget.textContent || "";
    const frag = document.createDocumentFragment();
    for (const ch of [...raw]) {
      const span = document.createElement("span");
      span.className = "char";
      span.textContent = ch;
      frag.appendChild(span);
      splitChars.push(span);
    }
    splitTarget.textContent = "";
    splitTarget.appendChild(frag);
  }
  const manifestoSection = document.getElementById("manifesto");
  const manifestoPills = [...document.querySelectorAll("[data-pill-at]")];

  /* =========================================================
     2. PREPARE CONTINUOUS WINDING DRAW-SVG PATH (Two26 Services!)
     ========================================================= */
  const drawWrap = document.querySelector("[data-draw-path-wrap]");
  const drawPath = document.querySelector("[data-draw-svg]");
  const pathNodes = [...document.querySelectorAll("[data-node-at]")];
  let drawLength = 0;
  if (drawPath && typeof drawPath.getTotalLength === "function") {
    drawLength = drawPath.getTotalLength();
    drawPath.style.strokeDasharray = String(drawLength);
    drawPath.style.strokeDashoffset = String(drawLength);
  }

  /* =========================================================
     3. HORIZONTAL SHOWCASE RAIL REFERENCES
     ========================================================= */
  const railSection = document.getElementById("showcase");
  const railTrack = document.querySelector("[data-horizontal-rail]");
  const railViewport = document.querySelector(".rail-viewport");

  /* =========================================================
     4. LIGHTBOX IMAGE PREVIEW DIALOG
     ========================================================= */
  const preview = document.getElementById("preview");
  const previewImage = preview.querySelector("img");
  const previewLabel = document.getElementById("preview-label");
  const originalImage = preview.querySelector(".original-image");
  let returnFocus;
  if (typeof preview.showModal === "function") {
    document.addEventListener("click", (event) => {
      const link = event.target.closest("a.shot-link");
      if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      returnFocus = link;
      const sourceImage = link.querySelector("img") || link.closest("figure")?.querySelector("img") || link.closest(".rail-card")?.querySelector("img");
      previewLabel.textContent = sourceImage?.alt || "界面截图";
      previewImage.src = link.href;
      originalImage.href = link.href;
      preview.showModal();
    });
    preview.querySelector("button").addEventListener("click", () => preview.close());
    preview.addEventListener("click", (event) => {
      if (event.target === preview) {
        const rect = preview.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientY < rect.top || event.clientX > rect.right || event.clientY > rect.bottom) preview.close();
      }
    });
    preview.addEventListener("close", () => {
      returnFocus?.focus({ preventScroll: true });
      previewImage.removeAttribute("src");
    });
  }

  /* =========================================================
     5. FANNED CARD DECK GALLERY (#atlas)
     ========================================================= */
  for (const atlas of document.querySelectorAll("[data-gallery]")) {
    const tabs = atlas.querySelector(".atlas-tabs");
    const buttons = [...tabs.querySelectorAll("button[data-pane]")];
    const panes = buttons.map((button) => document.getElementById(button.dataset.pane));
    if (!buttons.length || !panes.every((pane) => pane && atlas.contains(pane))) continue;
    tabs.setAttribute("role", "tablist");
    buttons.forEach((button, index) => {
      const pane = panes[index];
      button.id ||= pane.id + "-tab";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", pane.id);
      pane.setAttribute("role", "tabpanel");
      pane.setAttribute("aria-labelledby", button.id);
      pane.tabIndex = 0;
      button.addEventListener("click", () => select(index));
      button.addEventListener("keydown", (event) => {
        let target;
        if (event.key === "ArrowLeft") target = (index + buttons.length - 1) % buttons.length;
        else if (event.key === "ArrowRight") target = (index + 1) % buttons.length;
        else if (event.key === "Home") target = 0;
        else if (event.key === "End") target = buttons.length - 1;
        else return;
        event.preventDefault();
        select(target);
        buttons[target].focus();
      });
    });
    function select(current) {
      buttons.forEach((button, i) => {
        const selected = i === current;
        button.tabIndex = selected ? 0 : -1;
        button.setAttribute("aria-selected", String(selected));
        panes[i].hidden = !selected;
        panes[i].classList.toggle("is-current", selected);
      });
    }
    function selectFragment() {
      const index = panes.findIndex((pane) => "#" + pane.id === location.hash);
      if (index >= 0) select(index);
    }
    select(0);
    selectFragment();
    window.addEventListener("hashchange", selectFragment);
    tabs.hidden = false;
  }

  /* =========================================================
     6. LIGHT / DARK COMPARISON SLIDER
     ========================================================= */
  for (const comparison of document.querySelectorAll(".appearance-compare[data-compare]")) {
    const slider = comparison.querySelector('input[type="range"]');
    if (!slider) continue;
    function updateSplit() {
      const percent = slider.valueAsNumber;
      comparison.style.setProperty("--split", percent + "%");
      slider.setAttribute("aria-valuetext", "浅色画面占 " + percent + "%");
    }
    slider.addEventListener("input", updateSplit);
    updateSplit();
    comparison.classList.add("is-interactive");
    slider.hidden = false;
  }

  /* =========================================================
     7. SCROLL REVEAL
     ========================================================= */
  if (typeof IntersectionObserver === "function" && typeof reduced.addEventListener === "function") {
    const targets = [...document.querySelectorAll("[data-reveal]")];
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
    }, { rootMargin: "0px 0px -3% 0px" });
    function setReveals() {
      root.classList.toggle("reveal-on", !reduced.matches);
      observer.disconnect();
      for (const element of targets) {
        if (reduced.matches) element.classList.add("is-visible");
        else if (!element.classList.contains("is-visible")) observer.observe(element);
      }
    }
    reduced.addEventListener("change", setReveals);
    setReveals();
  }

  /* =========================================================
     8. UNIFIED CROSS-SCREEN SCROLL CHOREOGRAPHY ENGINE
        - Hero 3D perspective + SVG arc rotation + sticker parallax
        - Curved marquee horizontal scrub
        - Pinned Manifesto SplitText character-by-character scrub
        - Pinned Horizontal Showcase Rail scrub
        - Continuous Winding DrawSVG path scrub + node reveals
        - Sticky Workflow Tour stage
     ========================================================= */
  const motion = window.matchMedia("(min-width: 900px) and (min-height: 580px) and (prefers-reduced-motion: no-preference)");
  const hero = document.querySelector(".hero");
  const heroScreen = hero.querySelector(".hero-screen");
  const arcLeft = hero.querySelector(".arc-left");
  const arcRight = hero.querySelector(".arc-right");
  const stickers = [...document.querySelectorAll(".sticker[data-parallax]")];
  const bridgeTrack = document.querySelector("[data-parallax-x]");
  const tour = document.querySelector(".tour-stage");
  const stack = tour.querySelector(".stage-stack");
  const indexLinks = [...tour.querySelectorAll(".scene-index a")];
  const scenes = [...document.querySelectorAll(".scene")];
  const meter = document.querySelector(".reading-meter i");

  let pageLength;
  let readingProgress = "";
  let shots = [];
  let activeScene = -1;
  let heroProgress = "";
  let sceneProgress = "";
  let geometry;
  let pointer;
  let aim = "";
  let frame = 0;

  const clamp = (n) => Math.min(1, Math.max(0, n));

  function selectScene(index) {
    if (activeScene === index) return;
    activeScene = index;
    shots.forEach((link, i) => {
      link.classList.toggle("is-revealed", i <= index);
      link.inert = i !== index;
      if (i === index) indexLinks[i].setAttribute("aria-current", "step");
      else indexLinks[i].removeAttribute("aria-current");
    });
  }

  function measure(scroll) {
    const heroRect = hero.getBoundingClientRect();
    const screenRect = heroScreen.parentElement.getBoundingClientRect();
    const manRect = manifestoSection?.getBoundingClientRect();
    const railRect = railSection?.getBoundingClientRect();
    const pathRect = drawWrap?.getBoundingClientRect();
    const maxRailShift = railTrack && railViewport
      ? Math.max(0, railTrack.scrollWidth - railViewport.clientWidth + 72)
      : 0;
    const rows = scenes.map((scene) => {
      const rect = scene.getBoundingClientRect();
      return { top: rect.top + scroll, height: rect.height };
    });
    return {
      heroTop: heroRect.top + scroll,
      heroHeight: heroRect.height,
      screenTop: screenRect.top + scroll,
      screenLeft: screenRect.left,
      screenWidth: screenRect.width,
      screenHeight: screenRect.height,
      manTop: manRect ? manRect.top + scroll : 0,
      manHeight: manRect ? manRect.height : 1,
      railTop: railRect ? railRect.top + scroll : 0,
      railHeight: railRect ? railRect.height : 1,
      maxRailShift,
      pathTop: pathRect ? pathRect.top + scroll : 0,
      pathHeight: pathRect ? pathRect.height : 1,
      threshold: window.innerHeight * 0.55,
      rows,
    };
  }

  function paintStaticFallback() {
    for (const ch of splitChars) {
      ch.classList.remove("is-hot");
      ch.classList.add("is-lit");
    }
    for (const pill of manifestoPills) pill.classList.add("is-popped");
    if (drawPath) drawPath.style.strokeDashoffset = "0";
    for (const node of pathNodes) node.classList.add("is-reached");
    if (railTrack) railTrack.style.removeProperty("transform");
    if (bridgeTrack) bridgeTrack.style.removeProperty("transform");
    if (arcLeft) arcLeft.style.removeProperty("transform");
    if (arcRight) arcRight.style.removeProperty("transform");
    for (const s of stickers) s.style.removeProperty("transform");
  }

  function draw() {
    frame = 0;
    const scroll = window.scrollY;
    pageLength ??= Math.max(1, root.scrollHeight - window.innerHeight);
    const ratio = clamp(scroll / pageLength);

    const meterVal = ratio.toFixed(4);
    if (meter && meterVal !== readingProgress) {
      readingProgress = meterVal;
      meter.style.transform = "scaleX(" + meterVal + ")";
    }

    if (!motion.matches) return;
    geometry ??= measure(scroll);
    const vh = window.innerHeight;

    // A. Hero 3D Perspective + Sweeping Arcs + Floating Stickers + Curved Marquee Scrub
    const hProg = clamp((scroll - geometry.heroTop) / Math.max(1, geometry.heroHeight));
    const hRound = hProg.toFixed(4);
    if (hRound !== heroProgress) {
      heroProgress = hRound;
      hero.style.setProperty("--shot-y", (-28 * hProg).toFixed(2) + "px");
      hero.style.setProperty("--shot-pitch", (4.5 * hProg).toFixed(2) + "deg");
      if (arcLeft) arcLeft.style.transform = `translate3d(${(-40 * hProg).toFixed(1)}px, ${(90 * hProg).toFixed(1)}px, 0) rotate(${(-14 * hProg).toFixed(2)}deg)`;
      if (arcRight) arcRight.style.transform = `translate3d(${(40 * hProg).toFixed(1)}px, ${(90 * hProg).toFixed(1)}px, 0) rotate(${(14 * hProg).toFixed(2)}deg)`;
      stickers.forEach((el, idx) => {
        const baseRot = idx === 0 ? -6 : idx === 1 ? 3 : -4;
        const dir = idx === 1 ? 1 : -1;
        el.style.transform = `translate3d(${(dir * 34 * hProg).toFixed(1)}px, ${(-48 * hProg).toFixed(1)}px, 0) rotate(${(baseRot + dir * 8 * hProg).toFixed(2)}deg)`;
      });
    }
    if (bridgeTrack) {
      bridgeTrack.style.transform = `translate3d(${(-ratio * 420).toFixed(1)}px, 0, 0)`;
    }

    let yaw = 0;
    let pitch = 0;
    if (pointer && hProg < 1) {
      yaw = (clamp((pointer.x - geometry.screenLeft) / geometry.screenWidth) * 2 - 1) * 2.2;
      pitch = (1 - clamp((pointer.y + scroll - geometry.screenTop) / geometry.screenHeight) * 2) * 1.5;
    }
    const tilt = yaw.toFixed(2) + "/" + pitch.toFixed(2);
    if (tilt !== aim) {
      aim = tilt;
      heroScreen.style.setProperty("--aim-x", pitch.toFixed(2) + "deg");
      heroScreen.style.setProperty("--aim-y", yaw.toFixed(2) + "deg");
    }

    // B. Pinned Manifesto SplitText Character-by-Character Scrub
    if (splitChars.length && manifestoSection) {
      const mSpan = Math.max(1, geometry.manHeight - vh);
      const mProg = clamp((scroll - geometry.manTop) / mSpan);
      const litCount = Math.floor(mProg * (splitChars.length + 6));
      for (let i = 0; i < splitChars.length; i += 1) {
        const ch = splitChars[i];
        const isLit = i < litCount - 4;
        const isHot = !isLit && i < litCount;
        ch.classList.toggle("is-lit", isLit);
        ch.classList.toggle("is-hot", isHot);
      }
      for (const pill of manifestoPills) {
        const at = Number(pill.getAttribute("data-pill-at")) || 0;
        pill.classList.toggle("is-popped", mProg >= at);
      }
    }

    // C. Pinned Scroll-Driven Horizontal Showcase Rail
    if (railTrack && railSection && geometry.maxRailShift > 0) {
      const rSpan = Math.max(1, geometry.railHeight - vh);
      const rProg = clamp((scroll - geometry.railTop) / rSpan);
      railTrack.style.transform = `translate3d(${(-rProg * geometry.maxRailShift).toFixed(1)}px, 0, 0)`;
    }

    // D. Continuous Winding DrawSVG Path Scrub
    if (drawPath && drawLength > 0) {
      const start = geometry.pathTop - vh * 0.62;
      const end = geometry.pathTop + geometry.pathHeight - vh * 0.35;
      const pProg = clamp((scroll - start) / Math.max(1, end - start));
      drawPath.style.strokeDashoffset = (drawLength * (1 - pProg)).toFixed(1);
      for (const node of pathNodes) {
        const at = Number(node.getAttribute("data-node-at")) || 0;
        node.classList.toggle("is-reached", pProg >= at);
      }
    }

    // E. Sticky Workflow Tour (#tour)
    const cursor = scroll + geometry.threshold;
    const next = geometry.rows.findIndex((row) => row.top > cursor);
    const index = next < 0 ? scenes.length - 1 : Math.max(0, next - 1);
    selectScene(index);
    const row = geometry.rows[index];
    const end = geometry.rows[index + 1]?.top ?? row.top + row.height;
    const sVal = clamp((cursor - row.top) / Math.max(1, end - row.top)).toFixed(4);
    if (sVal !== sceneProgress) {
      sceneProgress = sVal;
      tour.style.setProperty("--scene-progress", sVal);
    }
  }

  function schedule() {
    if ((meter || motion.matches) && !frame) frame = requestAnimationFrame(draw);
  }
  function invalidate() {
    geometry = null;
    pageLength = null;
    schedule();
  }
  function movePointer(event) {
    if (event.pointerType === "touch" || !precisePointer.matches) return;
    pointer = { x: event.clientX, y: event.clientY };
    schedule();
  }
  function resetPointer() {
    pointer = null;
    schedule();
  }

  const dimensions = typeof ResizeObserver === "function" ? new ResizeObserver(invalidate) : null;
  function setMotion() {
    root.classList.toggle("motion-on", motion.matches);
    tour.hidden = !motion.matches;
    if (motion.matches) {
      if (!shots.length) {
        shots = scenes.map((scene) => {
          const link = scene.querySelector(".scene-shot").cloneNode(true);
          link.className = "stage-shot shot-link";
          stack.append(link);
          return link;
        });
      }
      for (const element of [hero, manifestoSection, railSection, drawWrap, ...scenes].filter(Boolean)) {
        dimensions?.observe(element);
      }
      window.addEventListener("blur", resetPointer);
      heroScreen.addEventListener("pointermove", movePointer, { passive: true });
      heroScreen.addEventListener("pointerleave", resetPointer);
      heroScreen.addEventListener("pointercancel", resetPointer);
      invalidate();
    } else {
      for (const element of [hero, manifestoSection, railSection, drawWrap, ...scenes].filter(Boolean)) {
        dimensions?.unobserve(element);
      }
      window.removeEventListener("blur", resetPointer);
      heroScreen.removeEventListener("pointermove", movePointer);
      heroScreen.removeEventListener("pointerleave", resetPointer);
      heroScreen.removeEventListener("pointercancel", resetPointer);
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = null;
      aim = "";
      heroScreen.style.removeProperty("--aim-x");
      heroScreen.style.removeProperty("--aim-y");
      paintStaticFallback();
      invalidate();
    }
  }

  dimensions?.observe(document.body);
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", invalidate);
  schedule();
  if (typeof motion.addEventListener === "function") {
    motion.addEventListener("change", setMotion);
    setMotion();
  }
})();

(() => {
  "use strict";
  // 菜单随页面一起就绪；只在读者选定模式并授权后加载模型和推理模块。
  const visionBase = new URL("vision/", document.baseURI);
  const fire = (name, detail) =>
    document.dispatchEvent(new CustomEvent(name, { detail }));
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const stars = [
    [0.5, 0.48],
    [0.18, 0.22],
    [0.82, 0.74],
    [0.82, 0.22],
    [0.18, 0.74],
    [0.5, 0.22],
    [0.18, 0.48],
    [0.5, 0.74],
    [0.82, 0.48],
  ];
  let ui;
  let session = null;

  function showDialog(dialog) {
    if (dialog.open) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }
  function hideDialog(dialog) {
    if (!dialog.open) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }
  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function makeUi() {
    const pane = document.createElement("div");
    pane.innerHTML = [
      '<dialog class="lv-dialog" aria-labelledby="lv-title"><button type="button" class="lv-close" aria-label="关闭隔空互动">×</button>',
      '<h2 id="lv-title">用手，给这封信回个话</h2><p>前置摄像头只在这台设备上识别双手。</p>',
      '<button type="button" class="lv-choice" data-mode="hand"><strong>开启隔空手势</strong><span>掌心聚光 · 捏住右页角往下带，松手翻页</span></button>',
      '<dl class="lv-gestures"><div><dt>伸出食指</dt><dd>画一道玫瑰金笔迹</dd></div><div><dt>双手比心 / 单手指心</dt><dd>点亮一颗光心</dd></div><div><dt>竖起大拇指</dt><dd>放一束金色花火</dd></div><div><dt>竖起中指</dt><dd>两颗调皮星碰头</dd></div></dl>',
      '<button type="button" class="lv-choice" data-mode="gaze"><strong>目光点亮相纸</strong><span>架稳手机，依次注视九颗星完成校准，柔光随目光落到你看的那一片。</span></button>',
      '<button type="button" class="lv-touch" data-paint-by-touch>直接用手指画</button>',
      '<p class="lv-hint" role="status"></p></dialog>',
      '<dialog class="lv-cal" aria-label="九点视线校准"><button type="button">退出校准</button><span class="lv-point" aria-hidden="true"></span><p class="lv-help" role="status"></p></dialog>',
      '<div class="lv-badge" hidden><span aria-live="polite"></span><button type="button" class="lv-clear" hidden>清除笔迹</button><button type="button" class="lv-again" hidden>校准</button><button type="button" class="lv-off">关闭互动</button></div>',
    ].join("");
    document.body.append(pane);
    const get = (selector) => pane.querySelector(selector);
    const out = {
      options: get(".lv-dialog"),
      hint: get(".lv-hint"),
      controls: [...pane.querySelectorAll(".lv-choice")],
      cal: get(".lv-cal"),
      point: get(".lv-point"),
      help: get(".lv-help"),
      badge: get(".lv-badge"),
      badgeText: get(".lv-badge span"),
      again: get(".lv-again"),
    };
    get(".lv-close").onclick = closeAll;
    get(".lv-cal button").onclick = closeAll;
    get(".lv-off").onclick = closeAll;
    get(".lv-clear").onclick = () => window.letterInk?.clear();
    get("[data-paint-by-touch]").onclick = () => {
      closeAll();
      window.letterStudio?.touch(true);
    };
    out.again.onclick = () => {
      if (session?.mode === "gaze") startCalibration(session);
    };
    for (const button of out.controls)
      button.onclick = () => start(button.dataset.mode);
    [out.options, out.cal].forEach((dialog) =>
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeAll();
      }),
    );
    return out;
  }

  function closeAll() {
    const s = session;
    session = null;
    if (s) {
      clearTimeout(s.timer);
      s.controller.abort();
      s.stream?.getTracks().forEach((track) => track.stop());
      if (s.video) {
        s.video.pause();
        s.video.srcObject = null;
        s.video.remove();
      }
      s.backend?.close();
      s.predict = null;
      s.calibration = null;
      inactive(s);
      fire("letter-vision-state", { mode: null, state: "off" });
    }
    if (ui) {
      hideDialog(ui.cal);
      hideDialog(ui.options);
      ui.badge.hidden = true;
      for (const button of ui.controls) button.disabled = false;
    }
  }

  function inactive(s) {
    const name = s.mode === "hand" ? "letter-hand" : "letter-gaze";
    const p = s.point || { x: 0.5, y: 0.5 };
    fire(name, {
      ...p,
      active: false,
      open: false,
      pinch: false,
      phase: "lost",
    });
    s.point = null;
    s.lastSeen = 0;
    s.pinched = false;
    s.armed = false;
    s.debounce = 0;
  }

  function fail(s, error) {
    if (session !== s) return;
    closeAll();
    showDialog(ui.options);
    const copy = {
      NotAllowedError:
        "摄像头权限未开启。可以继续触控阅读，或在浏览器权限里允许后重试。",
      SecurityError:
        "这个浏览器暂时不能使用摄像头。可以在系统浏览器中打开礼物链接。",
      NotFoundError: "这台设备没有可用的摄像头。用手指也可以翻阅整封信。",
      NotReadableError: "摄像头正被占用。关闭其他相机应用后可以重试。",
      CalibrationError:
        "这次校准未能稳定分辨视线。请架稳设备、让双眼受光均匀，再试一次。",
      InsecureContext: "请通过 HTTPS 礼物链接，在系统浏览器中开启摄像头。",
    };
    setText(
      ui.hint,
      copy[error?.name] ||
        "设备暂时无法启动识别。可重试、换用系统浏览器，或继续触控阅读。",
    );
    fire("letter-vision-state", { mode: s.mode, state: "error" });
  }

  async function start(mode) {
    if (session) return;
    const s = {
      mode,
      controller: new AbortController(),
      point: null,
      lastSeen: 0,
      pinched: false,
      armed: false,
      debounce: 0,
      lastVideo: -1,
    };
    session = s;
    for (const button of ui.controls) button.disabled = true;
    setText(ui.hint, "请允许使用前置摄像头…");
    fire("letter-vision-state", { mode, state: "loading" });
    try {
      if (!isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw { name: "InsecureContext" };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "user" },
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 16, max: 24 },
        },
        audio: false,
      });
      // 系统授权框可能晚于关闭操作返回，迟到的流也必须立即释放。
      if (s !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      s.stream = stream;
      const track = stream.getVideoTracks()[0];
      s.mirror = track.getSettings?.().facingMode !== "environment";
      track.addEventListener(
        "ended",
        () => {
          if (s === session) fail(s, { name: "NotReadableError" });
        },
        { once: true },
      );
      const video = document.createElement("video");
      s.video = video;
      video.className = "lv-video";
      video.setAttribute("aria-hidden", "true");
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;
      document.body.append(video);
      await video.play();
      if (s !== session) return;
      setText(ui.hint, "正在准备本地识别模型…");
      const [{ openBackend }, math] = await Promise.all([
        import(new URL("backend.js?v=1.3.0", visionBase).href),
        import(new URL("tracking.js", visionBase).href),
      ]);
      if (s !== session) return;
      s.math = math;
      const backend = await openBackend(mode, s.controller.signal);
      if (s !== session) {
        backend.close();
        return;
      }
      s.backend = backend;
      hideDialog(ui.options);
      if (mode === "gaze") startCalibration(s);
      else showTracking(s);
      tick(s);
    } catch (error) {
      fail(s, error);
    }
  }

  function showTracking(s) {
    hideDialog(ui.cal);
    ui.again.hidden = s.mode !== "gaze";
    ui.badge.querySelector(".lv-clear").hidden = s.mode !== "hand";
    setText(
      ui.badgeText,
      s.mode === "hand" ? "抬手，让指尖入镜" : "目光追光中",
    );
    ui.badge.hidden = false;
    fire("letter-vision-state", { mode: s.mode, state: "tracking" });
  }

  function startCalibration(s) {
    if (s.point) inactive(s);
    s.predict = null;
    s.calibration = {
      index: 0,
      recorded: [],
      frames: [],
      lastFrame: 0,
      started: performance.now(),
    };
    ui.badge.hidden = true;
    showDialog(ui.cal);
    moveStar(s);
    fire("letter-vision-state", { mode: "gaze", state: "calibrating" });
  }
  function moveStar(s) {
    const c = s.calibration,
      [x, y] = stars[c.index];
    c.frames.length = 0;
    c.lastFrame = 0;
    c.started = performance.now();
    ui.point.style.left = x * 100 + "%";
    ui.point.style.top = y * 100 + "%";
    setText(ui.help, c.index + 1 + " / 9　注视星点，头部保持不动");
  }
  function calibrateFrame(s, sample, now) {
    const c = s.calibration;
    if (!sample) {
      if (now - c.lastFrame > 400) c.frames.length = 0;
      if (now - c.started > 1200)
        setText(ui.help, c.index + 1 + " / 9　请面向镜头，让双眼清晰入镜");
      return;
    }
    if (now - c.started < 650) return;
    if (c.lastFrame && now - c.lastFrame > 500) c.frames.length = 0;
    c.lastFrame = now;
    c.frames.push(sample);
    setText(ui.help, c.index + 1 + " / 9　看着星点，马上到下一颗");
    if (c.frames.length < 8) return;
    const rect = ui.point.getBoundingClientRect();
    c.recorded.push({
      ...s.math.summarizePoint(c.frames),
      x: (rect.x + rect.width / 2) / innerWidth,
      y: (rect.y + rect.height / 2) / innerHeight,
    });
    c.index++;
    if (c.index < stars.length) {
      moveStar(s);
      return;
    }
    s.predict = s.math.calibrate(c.recorded);
    s.calibration = null;
    if (!s.predict) {
      fail(s, { name: "CalibrationError" });
      return;
    }
    showTracking(s);
  }

  function smooth(s, x, y, gain) {
    const prev = s.point || { x, y };
    s.point = {
      x: clamp(prev.x + (x - prev.x) * gain),
      y: clamp(prev.y + (y - prev.y) * gain),
    };
    return s.point;
  }
  function handFrame(s, sample) {
    if (sample.changed) inactive(s);
    const axisX = (value) =>
      clamp(0.5 + ((s.mirror ? 1 - value : value) - 0.5) * 1.22);
    const axisY = (value) => clamp(0.5 + (value - 0.5) * 1.2);
    const pos = smooth(s, axisX(sample.x), axisY(sample.y), 0.55);
    if (sample.ratio > 0.43) s.armed = true;
    // 两个阈值和连续两帧确认，防止纸角处一次捏合被重复当成多次翻页。
    const next = s.armed && sample.ratio < (s.pinched ? 0.45 : 0.28);
    let phase = "move";
    if (next === s.pinched) s.debounce = 0;
    else if (++s.debounce >= 2) {
      s.pinched = next;
      s.debounce = 0;
      phase = next ? "pinchstart" : "pinchend";
    }
    fire("letter-hand", {
      ...pos,
      active: true,
      pinch: s.pinched,
      open: sample.open && !s.pinched,
      palmX: axisX(sample.palmX),
      palmY: axisY(sample.palmY),
      phase,
      shape: sample.shape,
      shapeX: axisX(sample.shapeX ?? sample.x),
      shapeY: axisY(sample.shapeY ?? sample.y),
    });
    if (performance.now() > (s.hintUntil || 0))
      setText(
        ui.badgeText,
        s.pinched
          ? "夹住了 · 往下带，松手翻页"
          : sample.shape === "point"
            ? "食指画画 · 收指断笔"
            : "捏住页角往下带 · 食指画画",
      );
  }

  async function tick(s) {
    if (s !== session) return;
    const video = s.video,
      now = performance.now();
    try {
      if (video.readyState >= 2 && video.currentTime !== s.lastVideo) {
        s.lastVideo = video.currentTime;
        const sample = await s.backend.detect(video, now);
        if (s !== session) return;
        const stamp = performance.now();
        if (s.calibration) calibrateFrame(s, sample, stamp);
        else {
          const point =
            s.mode === "gaze" ? sample && s.predict?.(sample) : sample;
          if (!point) {
            if (s.point && stamp - s.lastSeen > 220) inactive(s);
            setText(
              ui.badgeText,
              s.mode === "hand" ? "抬手，让指尖入镜" : "请回到校准时的位置",
            );
          } else {
            s.lastSeen = stamp;
            if (s.mode === "hand") handFrame(s, point);
            else {
              const pos = smooth(s, point.x, point.y, 0.28);
              fire("letter-gaze", { active: true, ...pos });
              setText(ui.badgeText, "目光追光中");
            }
          }
        }
      }
      if (s === session)
        s.timer = setTimeout(() => tick(s), s.mode === "hand" ? 62 : 74);
    } catch (error) {
      fail(s, error);
    }
  }

  document.addEventListener("letter-wish", (e) => {
    if (session?.mode !== "hand" || !ui) return;
    const words = {
      heart: "收到你的爱心",
      thumb: "送宝宝一束花火",
      middle: "两颗调皮星碰头了",
    };
    setText(ui.badgeText, words[e.detail.kind] || "");
    session.hintUntil = performance.now() + 1000;
  });
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest?.("[data-letter-vision]");
    if (!trigger) return;
    if (!ui) ui = makeUi();
    if (session) closeAll();
    setText(ui.hint, "");
    showDialog(ui.options);
  });
  window.addEventListener("pagehide", closeAll);
  window.addEventListener("letter-app-background", closeAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) closeAll();
  });
  const orientationChanged = () => {
    if (session?.mode === "gaze" && session.backend) startCalibration(session);
  };
  if (screen.orientation?.addEventListener)
    screen.orientation.addEventListener("change", orientationChanged);
  else window.addEventListener("orientationchange", orientationChanged);
})();

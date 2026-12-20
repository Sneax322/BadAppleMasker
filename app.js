(() => {
  "use strict";

  const DEFAULT_VIDEO_SRC = "./video_1.mp4";

  const state = {
    sourceMode: "demo", // "video" | "demo"
    playing: true,
    loop: true,
    muted: false,
    demoTime: 0,
    demoDuration: 12,
    lastFrameTs: 0,
    threshold: 0.5,
    softness: 0.04,
    invert: false,
    fitMode: "cover",
    layerA: { scale: 1, offX: 0, offY: 0 },
    layerB: { scale: 1, offX: 0, offY: 0 },
    recorder: null,
    recordedChunks: [],
    isExporting: false,
    exportCancelled: false,
    exportPrevLoop: true,
    exportPrevMuted: false,
    imgA: null,
    imgB: null,
    gl: null,
    program: null,
    textures: {},
    useWebGL: false,
  };

  // DOM refs
  const els = {
    outputCanvas: document.getElementById("outputCanvas"),
    demoCanvas: document.getElementById("demoCanvas"),
    analysisCanvas: document.getElementById("analysisCanvas"),
    sourceVideo: document.getElementById("sourceVideo"),
    renderBackend: document.getElementById("renderBackend"),
    resBadge: document.getElementById("resBadge"),
    stageOverlay: document.getElementById("stageOverlay"),
    toggleSrcBtn: document.getElementById("toggleSrcBtn"),
    resetSrcBtn: document.getElementById("resetSrcBtn"),
    customSrcDrawer: document.getElementById("customSrcDrawer"),
    statusBanner: document.getElementById("statusBanner"),
    statusText: document.getElementById("statusText"),
    dismissBannerBtn: document.getElementById("dismissBannerBtn"),
    videoFileInput: document.getElementById("videoFileInput"),
    videoUrlInput: document.getElementById("videoUrlInput"),
    loadUrlBtn: document.getElementById("loadUrlBtn"),
    validationMode: document.getElementById("validationMode"),
    playPauseBtn: document.getElementById("playPauseBtn"),
    loopBtn: document.getElementById("loopBtn"),
    muteBtn: document.getElementById("muteBtn"),
    timecode: document.getElementById("timecode"),
    scrubber: document.getElementById("scrubber"),
    swapBtn: document.getElementById("swapBtn"),
    slotA: document.getElementById("slotA"),
    slotB: document.getElementById("slotB"),
    slotAName: document.getElementById("slotAName"),
    slotBName: document.getElementById("slotBName"),
    thumbA: document.getElementById("thumbA"),
    thumbB: document.getElementById("thumbB"),
    fileA: document.getElementById("fileA"),
    fileB: document.getElementById("fileB"),
    invertBtn: document.getElementById("invertBtn"),
    threshold: document.getElementById("threshold"),
    valThreshold: document.getElementById("valThreshold"),
    softness: document.getElementById("softness"),
    valSoftness: document.getElementById("valSoftness"),
    fitMode: document.getElementById("fitMode"),
    scaleA: document.getElementById("scaleA"),
    valScaleA: document.getElementById("valScaleA"),
    offXA: document.getElementById("offXA"),
    valOffXA: document.getElementById("valOffXA"),
    offYA: document.getElementById("offYA"),
    valOffYA: document.getElementById("valOffYA"),
    resetABtn: document.getElementById("resetABtn"),
    scaleB: document.getElementById("scaleB"),
    valScaleB: document.getElementById("valScaleB"),
    offXB: document.getElementById("offXB"),
    valOffXB: document.getElementById("valOffXB"),
    offYB: document.getElementById("offYB"),
    valOffYB: document.getElementById("valOffYB"),
    resetBBtn: document.getElementById("resetBBtn"),
    exportWebmBtn: document.getElementById("exportWebmBtn"),
    exportPngBtn: document.getElementById("exportPngBtn"),
    recState: document.getElementById("recState"),
    exportModal: document.getElementById("exportModal"),
    exportPct: document.getElementById("exportPct"),
    exportProgressBar: document.getElementById("exportProgressBar"),
    exportTimeText: document.getElementById("exportTimeText"),
    exportStatusText: document.getElementById("exportStatusText"),
    cancelExportBtn: document.getElementById("cancelExportBtn"),
  };

  const demoCtx = els.demoCanvas.getContext("2d");
  const analysisCtx = els.analysisCanvas.getContext("2d", { willReadFrequently: true });

  function showError(msg) {
    els.statusText.textContent = msg;
    els.statusBanner.classList.remove("hidden");
  }

  function clearError() {
    els.statusBanner.classList.add("hidden");
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const cs = Math.floor((sec % 1) * 100);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
  }

  // Procedural starter textures so app works immediately out of the box
  function createProceduralImage(variant) {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 480;
    const ctx = c.getContext("2d");
    if (variant === "A") {
      const grad = ctx.createLinearGradient(0, 0, 640, 480);
      grad.addColorStop(0, "#0b192c");
      grad.addColorStop(0.5, "#1e3e62");
      grad.addColorStop(1, "#00d4ff");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 640, 480);
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 640; i += 32) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, 480);
        ctx.stroke();
      }
      for (let j = 0; j < 480; j += 32) {
        ctx.beginPath();
        ctx.moveTo(0, j);
        ctx.lineTo(640, j);
        ctx.stroke();
      }
    } else {
      const grad = ctx.createRadialGradient(320, 240, 20, 320, 240, 380);
      grad.addColorStop(0, "#fff1a8");
      grad.addColorStop(0.45, "#ff7b54");
      grad.addColorStop(1, "#8d1b3d");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 640, 480);
      ctx.fillStyle = "rgba(255,255,255,0.18)";
      for (let i = -480; i < 960; i += 40) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + 18, 0);
        ctx.lineTo(i - 220, 480);
        ctx.lineTo(i - 238, 480);
        ctx.closePath();
        ctx.fill();
      }
    }
    return c;
  }

  function drawThumb(canvas, imgSource) {
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (imgSource) {
      ctx.drawImage(imgSource, 0, 0, canvas.width, canvas.height);
    }
  }

  // Built-in procedural silhouette animation fallback
  function renderDemoFrame(t) {
    const w = els.demoCanvas.width;
    const h = els.demoCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.36;

    demoCtx.fillStyle = "#ffffff";
    demoCtx.fillRect(0, 0, w, h);

    demoCtx.save();
    demoCtx.translate(cx, cy);
    demoCtx.rotate(t * 1.15);

    demoCtx.beginPath();
    demoCtx.arc(0, 0, r, 0, Math.PI * 2);
    demoCtx.fillStyle = "#000000";
    demoCtx.fill();

    demoCtx.beginPath();
    demoCtx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
    demoCtx.fillStyle = "#ffffff";
    demoCtx.fill();

    demoCtx.beginPath();
    demoCtx.arc(0, -r / 2, r / 2, 0, Math.PI * 2);
    demoCtx.fillStyle = "#000000";
    demoCtx.fill();

    demoCtx.beginPath();
    demoCtx.arc(0, r / 2, r / 2, 0, Math.PI * 2);
    demoCtx.fillStyle = "#ffffff";
    demoCtx.fill();

    demoCtx.beginPath();
    demoCtx.arc(0, -r / 2, r * 0.14, 0, Math.PI * 2);
    demoCtx.fillStyle = "#ffffff";
    demoCtx.fill();

    demoCtx.beginPath();
    demoCtx.arc(0, r / 2, r * 0.14, 0, Math.PI * 2);
    demoCtx.fillStyle = "#000000";
    demoCtx.fill();

    demoCtx.restore();

    for (let i = 0; i < 6; i++) {
      const ang = t * 0.7 + (i * Math.PI) / 3;
      const dist = r * 1.28;
      const x = cx + Math.cos(ang) * dist;
      const y = cy + Math.sin(ang) * dist;
      demoCtx.save();
      demoCtx.translate(x, y);
      demoCtx.rotate(ang + Math.PI / 2);
      demoCtx.fillStyle = "#000000";
      demoCtx.fillRect(-18, -5, 36, 10);
      demoCtx.restore();
    }
  }

  // Dual-tone validation for custom uploaded videos
  function validateDualToneFrame() {
    analysisCtx.drawImage(els.sourceVideo, 0, 0, 64, 48);
    const data = analysisCtx.getImageData(0, 0, 64, 48).data;
    const total = 64 * 48;
    let extremeCount = 0;
    let chromaSum = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      chromaSum += (max - min) / 255;
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      if (lum <= 0.18 || lum >= 0.82) {
        extremeCount++;
      }
    }

    const avgChroma = chromaSum / total;
    const extremeRatio = extremeCount / total;
    return { avgChroma, extremeRatio };
  }

  async function validateDualToneVideo() {
    const mode = els.validationMode.value;
    const maxChroma = mode === "strict" ? 0.08 : 0.18;
    const minExtreme = mode === "strict" ? 0.72 : 0.50;

    const dur = els.sourceVideo.duration || 1;
    const samplePoints = [0.15, 0.45, 0.75].map((p) => Math.max(0.05, Math.min(dur - 0.05, dur * p)));
    let passed = 0;
    let lastStats = { avgChroma: 0, extremeRatio: 0 };

    const originalTime = els.sourceVideo.currentTime;
    for (const t of samplePoints) {
      await new Promise((resolve) => {
        const onSeeked = () => {
          els.sourceVideo.removeEventListener("seeked", onSeeked);
          resolve();
        };
        els.sourceVideo.addEventListener("seeked", onSeeked);
        els.sourceVideo.currentTime = t;
      });
      const stats = validateDualToneFrame();
      lastStats = stats;
      if (stats.avgChroma <= maxChroma && stats.extremeRatio >= minExtreme) {
        passed++;
      }
    }
    els.sourceVideo.currentTime = originalTime;
    return {
      ok: passed >= 2,
      avgChroma: lastStats.avgChroma,
      extremeRatio: lastStats.extremeRatio,
    };
  }

  // WebGL initialization with automatic 2D Canvas fallback
  function initWebGL() {
    const gl = els.outputCanvas.getContext("webgl", { preserveDrawingBuffer: true });
    if (!gl) {
      state.useWebGL = false;
      els.renderBackend.textContent = "2D CANVAS";
      return;
    }

    const vsSrc = `
      attribute vec2 a_pos;
      varying vec2 v_uv;
      void main() {
        v_uv = a_pos * 0.5 + 0.5;
        gl_Position = vec4(a_pos, 0.0, 1.0);
      }
    `;

    const fsSrc = `
      precision mediump float;
      varying vec2 v_uv;
      uniform sampler2D u_mask;
      uniform sampler2D u_imgA;
      uniform sampler2D u_imgB;
      uniform float u_threshold;
      uniform float u_softness;
      uniform float u_invert;
      uniform float u_fitMode;
      uniform vec2 u_res;
      uniform vec2 u_resA;
      uniform vec2 u_resB;
      uniform float u_scaleA;
      uniform vec2 u_offA;
      uniform float u_scaleB;
      uniform vec2 u_offB;

      vec2 mapUv(vec2 uv, vec2 imgRes, float scale, vec2 offset) {
        vec2 flipped = vec2(uv.x, 1.0 - uv.y);
        float cAspect = u_res.x / u_res.y;
        float iAspect = max(0.001, imgRes.x / imgRes.y);
        vec2 ratio = vec2(1.0);
        if (u_fitMode < 0.5) {
          if (cAspect > iAspect) {
            ratio.y = iAspect / cAspect;
          } else {
            ratio.x = cAspect / iAspect;
          }
        } else {
          if (cAspect > iAspect) {
            ratio.x = cAspect / iAspect;
          } else {
            ratio.y = iAspect / cAspect;
          }
        }
        return (flipped - 0.5) * ratio / max(0.01, scale) + 0.5 - offset;
      }

      void main() {
        vec2 maskUv = vec2(v_uv.x, 1.0 - v_uv.y);
        vec3 mCol = texture2D(u_mask, maskUv).rgb;
        float lum = dot(mCol, vec3(0.2126, 0.7152, 0.0722));
        float low = max(0.0, u_threshold - u_softness);
        float high = min(1.0, u_threshold + max(0.001, u_softness));
        float t = smoothstep(low, high, lum);
        if (u_invert > 0.5) t = 1.0 - t;

        vec2 uvA = mapUv(v_uv, u_resA, u_scaleA, u_offA);
        vec2 uvB = mapUv(v_uv, u_resB, u_scaleB, u_offB);

        vec4 colA = (uvA.x < 0.0 || uvA.x > 1.0 || uvA.y < 0.0 || uvA.y > 1.0)
          ? vec4(0.0, 0.0, 0.0, 1.0)
          : texture2D(u_imgA, uvA);
        vec4 colB = (uvB.x < 0.0 || uvB.x > 1.0 || uvB.y < 0.0 || uvB.y > 1.0)
          ? vec4(0.0, 0.0, 0.0, 1.0)
          : texture2D(u_imgB, uvB);

        gl_FragColor = mix(colA, colB, t);
      }
    `;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      state.useWebGL = false;
      els.renderBackend.textContent = "2D CANVAS";
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    function createTex() {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    }

    state.gl = gl;
    state.program = prog;
    state.textures = {
      mask: createTex(),
      imgA: createTex(),
      imgB: createTex(),
    };
    state.useWebGL = true;
    els.renderBackend.textContent = "WEBGL";
  }

  function uploadImageTexture(unit, img) {
    if (!state.useWebGL || !img) return;
    const gl = state.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, unit === 1 ? state.textures.imgA : state.textures.imgB);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  }

  function renderComposite() {
    const srcEl = state.sourceMode === "video" ? els.sourceVideo : els.demoCanvas;
    const w = els.outputCanvas.width;
    const h = els.outputCanvas.height;

    if (state.useWebGL) {
      const gl = state.gl;
      gl.viewport(0, 0, w, h);
      gl.useProgram(state.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.textures.mask);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcEl);

      gl.uniform1i(gl.getUniformLocation(state.program, "u_mask"), 0);
      gl.uniform1i(gl.getUniformLocation(state.program, "u_imgA"), 1);
      gl.uniform1i(gl.getUniformLocation(state.program, "u_imgB"), 2);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_threshold"), state.threshold);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_softness"), state.softness);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_invert"), state.invert ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_fitMode"), state.fitMode === "cover" ? 0 : 1);
      gl.uniform2f(gl.getUniformLocation(state.program, "u_res"), w, h);
      gl.uniform2f(gl.getUniformLocation(state.program, "u_resA"), state.imgA.width, state.imgA.height);
      gl.uniform2f(gl.getUniformLocation(state.program, "u_resB"), state.imgB.width, state.imgB.height);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_scaleA"), state.layerA.scale);
      gl.uniform2f(gl.getUniformLocation(state.program, "u_offA"), state.layerA.offX, state.layerA.offY);
      gl.uniform1f(gl.getUniformLocation(state.program, "u_scaleB"), state.layerB.scale);
      gl.uniform2f(gl.getUniformLocation(state.program, "u_offB"), state.layerB.offX, state.layerB.offY);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      const ctx = els.outputCanvas.getContext("2d");
      ctx.drawImage(srcEl, 0, 0, w, h);
    }
  }

  function updateExportUI(current, duration, statusText) {
    const safeDur = Math.max(0.01, duration);
    const pct = Math.min(100, Math.max(0, (current / safeDur) * 100));
    els.exportPct.textContent = `${Math.round(pct)}%`;
    els.exportProgressBar.style.width = `${pct.toFixed(1)}%`;
    els.exportTimeText.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
    if (statusText) els.exportStatusText.textContent = statusText;
  }

  function finishFullExport() {
    if (state.recorder && state.recorder.state === "recording") {
      els.exportStatusText.textContent = "FINALIZING FILE...";
      state.recorder.stop();
    }
  }

  function tick(ts) {
    if (!state.lastFrameTs) state.lastFrameTs = ts;
    const dt = (ts - state.lastFrameTs) / 1000;
    state.lastFrameTs = ts;

    if (state.sourceMode === "demo") {
      if (state.playing || state.isExporting) {
        state.demoTime += dt;
        if (state.demoTime >= state.demoDuration) {
          if (state.isExporting) {
            state.demoTime = state.demoDuration;
            renderDemoFrame(state.demoTime);
            renderComposite();
            updateExportUI(state.demoDuration, state.demoDuration, "FINALIZING FILE...");
            finishFullExport();
            requestAnimationFrame(tick);
            return;
          }
          state.demoTime = state.loop ? state.demoTime % state.demoDuration : state.demoDuration;
          if (!state.loop) state.playing = false;
        }
      }
      renderDemoFrame(state.demoTime);
      els.timecode.textContent = `${formatTime(state.demoTime)} / ${formatTime(state.demoDuration)}`;
      els.scrubber.value = Math.round((state.demoTime / state.demoDuration) * 1000);
      if (state.isExporting) {
        updateExportUI(state.demoTime, state.demoDuration, "RECORDING DEMO STREAM...");
      }
    } else if (els.sourceVideo.readyState >= 2) {
      const dur = els.sourceVideo.duration || 1;
      els.timecode.textContent = `${formatTime(els.sourceVideo.currentTime)} / ${formatTime(dur)}`;
      els.scrubber.value = Math.round((els.sourceVideo.currentTime / dur) * 1000);
      if (state.isExporting) {
        updateExportUI(els.sourceVideo.currentTime, dur, "RECORDING FULL VIDEO...");
      }
    }

    if (!state.isExporting) renderComposite();
    requestAnimationFrame(tick);
  }

  function syncCanvasSize(w, h) {
    els.outputCanvas.width = w;
    els.outputCanvas.height = h;
    els.resBadge.textContent = `${w}×${h}`;
  }

  async function loadVideoSource(url, isCustom = false) {
    clearError();
    els.sourceVideo.src = url;
    els.sourceVideo.loop = state.loop;
    els.sourceVideo.muted = state.muted;

    return new Promise((resolve) => {
      const onError = () => {
        cleanup();
        if (!isCustom) {
          state.sourceMode = "demo";
          els.stageOverlay.textContent = "DEMO STREAM (NO video_1.mp4)";
          syncCanvasSize(640, 480);
        } else {
          showError("FAILED TO LOAD CUSTOM VIDEO SOURCE.");
        }
        resolve(false);
      };

      const onMeta = async () => {
        cleanup();
        if (isCustom) {
          const check = await validateDualToneVideo();
          if (!check.ok) {
            showError(
              `REJECTED: VIDEO IS NOT DUAL-TONE (AVG CHROMA ${(check.avgChroma * 100).toFixed(1)}%, B/W RATIO ${(check.extremeRatio * 100).toFixed(1)}%).`
            );
            resolve(false);
            return;
          }
        }
        state.sourceMode = "video";
        els.stageOverlay.textContent = isCustom ? "CUSTOM VIDEO" : "BAD APPLE // DEFAULT";
        syncCanvasSize(els.sourceVideo.videoWidth || 640, els.sourceVideo.videoHeight || 480);
        if (state.playing) {
          els.sourceVideo.play().catch(() => {});
        }
        resolve(tru

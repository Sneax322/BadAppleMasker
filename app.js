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
    exportMode: null, // "worker" | "recorder" | null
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
      if (state.playing || (state.isExporting && state.exportMode === "recorder")) {
        state.demoTime += dt;
        if (state.demoTime >= state.demoDuration) {
          if (state.isExporting && state.exportMode === "recorder") {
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
      if (state.isExporting && state.exportMode === "recorder") {
        updateExportUI(state.demoTime, state.demoDuration, "RECORDING DEMO STREAM...");
      }
    } else if (els.sourceVideo.readyState >= 2) {
      const dur = els.sourceVideo.duration || 1;
      els.timecode.textContent = `${formatTime(els.sourceVideo.currentTime)} / ${formatTime(dur)}`;
      els.scrubber.value = Math.round((els.sourceVideo.currentTime / dur) * 1000);
      if (state.isExporting && state.exportMode === "recorder") {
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
        resolve(true);
      };

      function cleanup() {
        els.sourceVideo.removeEventListener("error", onError);
        els.sourceVideo.removeEventListener("loadedmetadata", onMeta);
      }

      els.sourceVideo.addEventListener("error", onError);
      els.sourceVideo.addEventListener("loadedmetadata", onMeta);
      els.sourceVideo.load();
    });
  }

  function loadImageFile(file, slot) {
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        if (slot === "A") {
          state.imgA = img;
          els.slotAName.textContent = file.name.slice(0, 14).toUpperCase();
          drawThumb(els.thumbA, img);
          uploadImageTexture(1, img);
        } else {
          state.imgB = img;
          els.slotBName.textContent = file.name.slice(0, 14).toUpperCase();
          drawThumb(els.thumbB, img);
          uploadImageTexture(2, img);
        }
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Dedicated Web Worker + OffscreenCanvas + Mediabunny H.264 MP4 export
  let activeExportWorker = null;

  function canUseWorkerMediabunnyExport() {
    return (
      typeof Worker !== "undefined" &&
      typeof OffscreenCanvas !== "undefined" &&
      typeof VideoEncoder !== "undefined" &&
      typeof VideoDecoder !== "undefined" &&
      typeof VideoFrame !== "undefined" &&
      typeof createImageBitmap === "function"
    );
  }

  // Export size: output canvas size, even dimensions, longest side capped at 1280.
  function computeExportSize() {
    let w = Math.max(2, els.outputCanvas.width & ~1);
    let h = Math.max(2, els.outputCanvas.height & ~1);
    const maxDim = 1280;
    if (Math.max(w, h) > maxDim) {
      const ratio = maxDim / Math.max(w, h);
      w = Math.max(2, Math.round(w * ratio) & ~1);
      h = Math.max(2, Math.round(h * ratio) & ~1);
    }
    return { w, h };
  }

  // Cheap main-thread probe so we can fall back to MediaRecorder BEFORE asking the user to pick a file.
  // (The worker re-checks with Mediabunny; this just avoids a pointless save dialog.)
  async function probeAvcEncode(w, h, bitrate = 4_000_000, framerate = 30) {
    const codecs = ["avc1.42E01F", "avc1.4D401F", "avc1.640028"];
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
      for (const codec of codecs) {
        try {
          const res = await VideoEncoder.isConfigSupported({
            codec, width: w, height: h, bitrate, framerate, hardwareAcceleration,
          });
          if (res && res.supported) return true;
        } catch {
          // try next combination
        }
      }
    }
    return false;
  }

  async function pickOutputWritableStream(suggestedName) {
    if (typeof window.showSaveFilePicker !== "function") return null;
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: "MP4 Video", accept: { "video/mp4": [".mp4"] } }],
      });
      return await handle.createWritable();
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("EXPORT_CANCELLED_BY_USER");
      }
      return null; // picker unavailable/blocked: worker will buffer in memory instead
    }
  }

  // Tells you exactly WHY a worker would fail to load, instead of a generic "crashed".
  const WORKER_URL = "./export-worker.js";
  const MEDIABUNNY_URL = "./mediabunny.min.mjs";

  async function preflightWorkerAssets() {
    if (location.protocol === "file:") {
      throw new Error("OPEN THE PAGE VIA http://localhost (A LOCAL SERVER), NOT file:// — MODULE WORKERS CAN'T LOAD FROM file://");
    }
    for (const rel of [WORKER_URL, MEDIABUNNY_URL]) {
      const url = new URL(rel, location.href).href;
      let res;
      try {
        res = await fetch(url, { cache: "no-store" });
      } catch (e) {
        throw new Error(`CANNOT FETCH ${url} (NETWORK/CSP/BLOCKER)`);
      }
      if (!res.ok) {
        throw new Error(`${rel} NOT FOUND (HTTP ${res.status}) AT ${url} — UPLOAD IT NEXT TO index.html`);
      }
      try { res.body && res.body.cancel(); } catch {}
    }
  }

  async function runWorkerMediabunnyExport(size) {
    const { w, h } = size;
    await preflightWorkerAssets();
    const suggestedName = `mask-01-export-${w}x${h}-${Date.now()}.mp4`;

    // Must be requested on the main thread during the user gesture.
    let writableStream = await pickOutputWritableStream(suggestedName);

    const [bitmapA, bitmapB] = await Promise.all([
      createImageBitmap(state.imgA),
      createImageBitmap(state.imgB),
    ]);

    const videoFile =
      state.sourceMode === "video" && els.videoFileInput.files && els.videoFileInput.files[0]
        ? els.videoFileInput.files[0]
        : null;
    const videoUrl =
      state.sourceMode === "video" && !videoFile
        ? (els.sourceVideo.currentSrc || els.sourceVideo.src || DEFAULT_VIDEO_SRC)
        : null;

    const prevPlaying = state.playing;
    state.playing = false;
    els.playPauseBtn.textContent = "PLAY";
    if (state.sourceMode === "video") els.sourceVideo.pause();

    return new Promise((resolve, reject) => {
      // NOTE: filename must match the uploaded worker file.
      const worker = new Worker(WORKER_URL, { type: "module" });
      activeExportWorker = worker;

      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        activeExportWorker = null;
        worker.terminate();
        state.playing = prevPlaying;
        els.playPauseBtn.textContent = state.playing ? "PAUSE" : "PLAY";
        if (state.playing && state.sourceMode === "video") {
          els.sourceVideo.play().catch(() => {});
        }
        fn(value);
      };

      // Used by the cancel button if the worker doesn't answer in time.
      worker.forceStop = () => finish(resolve);

      worker.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === "progress") {
          els.exportPct.textContent = `${Math.round(msg.pct)}%`;
          els.exportProgressBar.style.width = `${msg.pct.toFixed(1)}%`;
          els.exportTimeText.textContent = `${formatTime(msg.current)} / ${formatTime(msg.total)}`;
          els.exportStatusText.textContent = msg.status || "ENCODING...";
        } else if (msg.type === "done") {
          if (!msg.streamed && msg.buffer) {
            const blob = new Blob([msg.buffer], { type: "video/mp4" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = suggestedName;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
          }
          finish(resolve);
        } else if (msg.type === "cancelled") {
          finish(resolve);
        } else if (msg.type === "error") {
          const err = new Error(msg.message || "WORKER EXPORT FAILED.");
          err.unsupported = msg.code === "UNSUPPORTED";
          finish(reject, err);
        }
      };

      worker.onerror = (err) => {
        // A failed script load (404, bad import URL, CORS) fires this with an empty message.
        const where = err && err.filename ? ` (${err.filename}:${err.lineno || 0})` : "";
        const text = err && err.message ? err.message : "WORKER SCRIPT FAILED TO LOAD OR CRASHED";
        finish(reject, new Error(text + where));
      };

      const payload = {
        type: "start",
        sourceMode: state.sourceMode,
        videoFile,
        videoUrl,
        demoDuration: state.demoDuration,
        fps: 30,
        width: w,
        height: h,
        bitrate: 4_000_000,
        params: {
          threshold: state.threshold,
          softness: state.softness,
          invert: state.invert,
          fitMode: state.fitMode,
          layerA: { ...state.layerA },
          layerB: { ...state.layerB },
        },
        bitmapA,
        bitmapB,
        writable: writableStream, // transferred below; null => worker buffers in RAM
      };

      try {
        // Transfer the ImageBitmaps and the disk stream itself: after this the worker owns the
        // file and writes straight to disk, so no main-thread hop per chunk.
        worker.postMessage(payload, writableStream ? [bitmapA, bitmapB, writableStream] : [bitmapA, bitmapB]);
      } catch (cloneErr) {
        // Browser can't transfer the stream: drop disk streaming, keep the export alive in RAM mode.
        try { writableStream && writableStream.abort(); } catch {}
        writableStream = null;
        payload.writable = null;
        try {
          worker.postMessage(payload, [bitmapA, bitmapB]);
        } catch (err2) {
          finish(reject, err2);
        }
      }
    });
  }

  // Fallback real-time MediaRecorder export (used only if WebCodecs/Worker is unavailable)
  async function runMediaRecorderFallback() {
    state.exportPrevLoop = state.loop;
    state.exportPrevMuted = state.muted;

    if (state.sourceMode === "video") {
      els.sourceVideo.loop = false;
      els.sourceVideo.muted = false;
      els.sourceVideo.currentTime = 0;
      await new Promise((resolve) => {
        const onSeeked = () => {
          els.sourceVideo.removeEventListener("seeked", onSeeked);
          resolve();
        };
        els.sourceVideo.addEventListener("seeked", onSeeked);
        setTimeout(resolve, 400);
      });
    } else {
      state.demoTime = 0;
      renderDemoFrame(0);
    }

    renderComposite();

    const canvasStream = els.outputCanvas.captureStream(30);
    if (state.sourceMode === "video" && els.sourceVideo.captureStream) {
      try {
        const vidStream = els.sourceVideo.captureStream();
        vidStream.getAudioTracks().forEach((track) => canvasStream.addTrack(track));
      } catch {}
    }

    const mimeTypes = ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    const mimeType = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || "";

    state.recordedChunks = [];
    const recorder = new MediaRecorder(canvasStream, mimeType ? { mimeType } : undefined);
    state.recorder = recorder;

    await new Promise((resolve) => {
      const onVideoEnded = () => finishFullExport();
      if (state.sourceMode === "video") {
        els.sourceVideo.addEventListener("ended", onVideoEnded, { once: true });
      }
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) state.recordedChunks.push(e.data);
      };
      recorder.onstop = () => {
        if (state.sourceMode === "video") {
          els.sourceVideo.removeEventListener("ended", onVideoEnded);
          els.sourceVideo.loop = state.exportPrevLoop;
          els.sourceVideo.muted = state.exportPrevMuted;
        }
        if (!state.exportCancelled && state.recordedChunks.length > 0) {
          const isMp4 = mimeType.includes("mp4");
          const blob = new Blob(state.recordedChunks, { type: isMp4 ? "video/mp4" : "video/webm" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `mask-01-full-${Date.now()}.${isMp4 ? "mp4" : "webm"}`;
          a.click();
          URL.revokeObjectURL(url);
        }
        resolve();
      };

      recorder.start(250);
      state.playing = true;
      els.playPauseBtn.textContent = "PAUSE";
      if (state.sourceMode === "video") {
        els.sourceVideo.play().catch(() => {
          showError("PLAYBACK BLOCKED BY BROWSER. CLICK PLAY TO START, THEN EXPORT.");
          state.exportCancelled = true;
          finishFullExport();
        });
      }
    });
  }

  // Full-Video Export with Loading Screen Overlay
  async function startFullVideoExport() {
    if (state.isExporting) return;

    state.exportCancelled = false;
    state.isExporting = true;

    els.exportModal.classList.remove("hidden");
    els.recState.textContent = "EXPORTING";
    els.exportWebmBtn.disabled = true;
    els.exportPngBtn.disabled = true;
    const dur = state.sourceMode === "video" ? (els.sourceVideo.duration || 1) : state.demoDuration;
    updateExportUI(0, dur, "INITIALIZING WORKER EXPORT...");

    try {
      const size = computeExportSize();
      const workerOk = canUseWorkerMediabunnyExport() && (await probeAvcEncode(size.w, size.h));
      if (workerOk) {
        state.exportMode = "worker";
        try {
          await runWorkerMediabunnyExport(size);
        } catch (err) {
          // Worker said "this browser can't do it" (no H.264 encode, can't decode source, no WebGL): fall back.
          if (err && err.unsupported && !state.exportCancelled) {
            state.exportMode = "recorder";
            updateExportUI(0, dur, "WEBCODECS UNSUPPORTED — RECORDING REAL-TIME...");
            await runMediaRecorderFallback();
          } else {
            throw err;
          }
        }
      } else {
        state.exportMode = "recorder";
        updateExportUI(0, dur, "WEBCODECS/WORKER UNAVAILABLE — RECORDING REAL-TIME...");
        await runMediaRecorderFallback();
      }
    } catch (err) {
      if (err && err.message === "EXPORT_CANCELLED_BY_USER") {
        // User dismissed the save picker
      } else if (!state.exportCancelled) {
        showError(`EXPORT FAILED: ${err && err.message ? err.message : "UNKNOWN ERROR"}`);
      }
    } finally {
      state.isExporting = false;
      state.exportMode = null;
      state.recorder = null;
      activeExportWorker = null;
      els.exportModal.classList.add("hidden");
      els.recState.textContent = "IDLE";
      els.exportWebmBtn.disabled = false;
      els.exportPngBtn.disabled = false;
    }
  }

  // Bind UI Events
  els.dismissBannerBtn.addEventListener("click", clearError);
  els.toggleSrcBtn.addEventListener("click", () => {
    els.customSrcDrawer.classList.toggle("hidden");
  });
  els.resetSrcBtn.addEventListener("click", () => {
    loadVideoSource(DEFAULT_VIDEO_SRC, false);
  });

  els.videoFileInput.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    loadVideoSource(url, true);
  });

  els.loadUrlBtn.addEventListener("click", () => {
    const url = els.videoUrlInput.value.trim();
    if (url) loadVideoSource(url, true);
  });

  els.playPauseBtn.addEventListener("click", () => {
    state.playing = !state.playing;
    els.playPauseBtn.textContent = state.playing ? "PAUSE" : "PLAY";
    if (state.sourceMode === "video") {
      if (state.playing) els.sourceVideo.play().catch(() => {});
      else els.sourceVideo.pause();
    }
  });

  els.loopBtn.addEventListener("click", () => {
    state.loop = !state.loop;
    els.loopBtn.textContent = state.loop ? "LOOP: ON" : "LOOP: OFF";
    els.loopBtn.classList.toggle("active", state.loop);
    els.sourceVideo.loop = state.loop;
  });

  els.muteBtn.addEventListener("click", () => {
    state.muted = !state.muted;
    els.muteBtn.textContent = state.muted ? "AUDIO: OFF" : "AUDIO: ON";
    els.sourceVideo.muted = state.muted;
  });

  els.scrubber.addEventListener("input", () => {
    const frac = Number(els.scrubber.value) / 1000;
    if (state.sourceMode === "demo") {
      state.demoTime = frac * state.demoDuration;
    } else if (els.sourceVideo.duration) {
      els.sourceVideo.currentTime = frac * els.sourceVideo.duration;
    }
  });

  els.swapBtn.addEventListener("click", () => {
    const tmpImg = state.imgA;
    state.imgA = state.imgB;
    state.imgB = tmpImg;
    const tmpName = els.slotAName.textContent;
    els.slotAName.textContent = els.slotBName.textContent;
    els.slotBName.textContent = tmpName;
    drawThumb(els.thumbA, state.imgA);
    drawThumb(els.thumbB, state.imgB);
    uploadImageTexture(1, state.imgA);
    uploadImageTexture(2, state.imgB);
  });

  document.querySelectorAll("[data-upload]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = btn.dataset.upload;
      (slot === "A" ? els.fileA : els.fileB).click();
    });
  });

  els.fileA.addEventListener("change", (e) => loadImageFile(e.target.files[0], "A"));
  els.fileB.addEventListener("change", (e) => loadImageFile(e.target.files[0], "B"));

  [els.slotA, els.slotB].forEach((card) => {
    const slot = card.dataset.slot;
    card.addEventListener("dragover", (e) => {
      e.preventDefault();
      card.classList.add("dragover");
    });
    card.addEventListener("dragleave", () => card.classList.remove("dragover"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("dragover");
      loadImageFile(e.dataTransfer.files[0], slot);
    });
    card.addEventListener("paste", (e) => {
      const item = Array.from(e.clipboardData.items).find((it) => it.type.startsWith("image/"));
      if (item) loadImageFile(item.getAsFile(), slot);
    });
  });

  document.querySelectorAll("[data-paste]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const slot = btn.dataset.paste;
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            const blob = await item.getType(imgType);
            loadImageFile(new File([blob], "clipboard.png", { type: imgType }), slot);
            return;
          }
        }
      } catch {
        showError("CLIPBOARD PASTE UNAVAILABLE. FOCUS THE SLOT AND PRESS CTRL+V / CMD+V.");
      }
    });
  });

  // Mask & Transform Controls
  els.invertBtn.addEventListener("click", () => {
    state.invert = !state.invert;
    els.invertBtn.textContent = state.invert ? "INVERT: ON" : "INVERT: OFF";
  });

  els.threshold.addEventListener("input", () => {
    state.threshold = Number(els.threshold.value);
    els.valThreshold.textContent = state.threshold.toFixed(2);
  });

  els.softness.addEventListener("input", () => {
    state.softness = Number(els.softness.value);
    els.valSoftness.textContent = state.softness.toFixed(2);
  });

  els.fitMode.addEventListener("change", () => {
    state.fitMode = els.fitMode.value;
  });

  function bindTransform(prefix, layerObj) {
    const sc = els[`scale${prefix}`];
    const vSc = els[`valScale${prefix}`];
    const ox = els[`offX${prefix}`];
    const vOx = els[`valOffX${prefix}`];
    const oy = els[`offY${prefix}`];
    const vOy = els[`valOffY${prefix}`];

    sc.addEventListener("input", () => {
      layerObj.scale = Number(sc.value);
      vSc.textContent = `${layerObj.scale.toFixed(2)}×`;
    });
    ox.addEventListener("input", () => {
      layerObj.offX = Number(ox.value);
      vOx.textContent = layerObj.offX.toFixed(2);
    });
    oy.addEventListener("input", () => {
      layerObj.offY = Number(oy.value);
      vOy.textContent = layerObj.offY.toFixed(2);
    });
    els[`reset${prefix}Btn`].addEventListener("click", () => {
      layerObj.scale = 1;
      layerObj.offX = 0;
      layerObj.offY = 0;
      sc.value = 1;
      ox.value = 0;
      oy.value = 0;
      vSc.textContent = "1.00×";
      vOx.textContent = "0.00";
      vOy.textContent = "0.00";
    });
  }

  bindTransform("A", state.layerA);
  bindTransform("B", state.layerB);

  // PNG Frame Export
  els.exportPngBtn.addEventListener("click", () => {
    const a = document.createElement("a");
    a.download = `mask-01-frame-${Date.now()}.png`;
    a.href = els.outputCanvas.toDataURL("image/png");
    a.click();
  });

  // Full-Video Export Buttons
  els.exportWebmBtn.addEventListener("click", startFullVideoExport);
  els.cancelExportBtn.addEventListener("click", () => {
    state.exportCancelled = true;
    els.exportStatusText.textContent = "CANCELLING...";
    const w = activeExportWorker;
    if (w) {
      w.postMessage({ type: "cancel" });
      setTimeout(() => { if (activeExportWorker === w && w.forceStop) w.forceStop(); }, 5000);
    }
    finishFullExport();
  });

  // Boot
  initWebGL();
  state.imgA = createProceduralImage("A");
  state.imgB = createProceduralImage("B");
  drawThumb(els.thumbA, state.imgA);
  drawThumb(els.thumbB, state.imgB);
  uploadImageTexture(1, state.imgA);
  uploadImageTexture(2, state.imgB);
  loadVideoSource(DEFAULT_VIDEO_SRC, false);
  requestAnimationFrame(tick);
})();

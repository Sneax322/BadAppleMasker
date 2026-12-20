// MASK // 01 — Dedicated Export Web Worker (OffscreenCanvas + WebCodecs + Mediabunny)
import {
  Input,
  ALL_FORMATS,
  BlobSource,
  UrlSource,
  Output,
  Mp4OutputFormat,
  StreamTarget,
  BufferTarget,
  CanvasSource,
  EncodedPacketSink,
  EncodedAudioPacketSource,
  VideoSampleSink,
} from "https://cdn.jsdelivr.net/npm/mediabunny@1.17.1/dist/modules/mediabunny.mjs";

const MAX_ENCODE_QUEUE = 12;
const AVC_PROFILES = ["avc1.42E01E", "avc1.4D401F", "avc1.640028"];

let cancelled = false;

function postProgress(current, total, status) {
  const safeTotal = Math.max(0.01, total);
  const pct = Math.min(100, Math.max(0, (current / safeTotal) * 100));
  self.postMessage({
    type: "progress",
    current,
    total: safeTotal,
    pct,
    status,
  });
}

function initOffscreenWebGL(canvas) {
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: false }) ||
    canvas.getContext("webgl", { preserveDrawingBuffer: false });
  if (!gl) return null;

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
        if (cAspect > iAspect) ratio.y = iAspect / cAspect;
        else ratio.x = cAspect / iAspect;
      } else {
        if (cAspect > iAspect) ratio.x = cAspect / iAspect;
        else ratio.y = iAspect / cAspect;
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

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const loc = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  function makeTex() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  return {
    gl,
    program,
    textures: {
      mask: makeTex(),
      imgA: makeTex(),
      imgB: makeTex(),
    },
  };
}

function uploadTexture(gl, unit, tex, source) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
}

function renderCompositeWorker(ctxBundle, maskSource, bitmapA, bitmapB, params, w, h) {
  const { gl, program, textures } = ctxBundle;
  gl.viewport(0, 0, w, h);
  gl.useProgram(program);

  uploadTexture(gl, 0, textures.mask, maskSource);
  uploadTexture(gl, 1, textures.imgA, bitmapA);
  uploadTexture(gl, 2, textures.imgB, bitmapB);

  gl.uniform1i(gl.getUniformLocation(program, "u_mask"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "u_imgA"), 1);
  gl.uniform1i(gl.getUniformLocation(program, "u_imgB"), 2);
  gl.uniform1f(gl.getUniformLocation(program, "u_threshold"), params.threshold);
  gl.uniform1f(gl.getUniformLocation(program, "u_softness"), params.softness);
  gl.uniform1f(gl.getUniformLocation(program, "u_invert"), params.invert ? 1 : 0);
  gl.uniform1f(gl.getUniformLocation(program, "u_fitMode"), params.fitMode === "cover" ? 0 : 1);
  gl.uniform2f(gl.getUniformLocation(program, "u_res"), w, h);
  gl.uniform2f(gl.getUniformLocation(program, "u_resA"), bitmapA.width, bitmapA.height);
  gl.uniform2f(gl.getUniformLocation(program, "u_resB"), bitmapB.width, bitmapB.height);
  gl.uniform1f(gl.getUniformLocation(program, "u_scaleA"), params.layerA.scale);
  gl.uniform2f(gl.getUniformLocation(program, "u_offA"), params.layerA.offX, params.layerA.offY);
  gl.uniform1f(gl.getUniformLocation(program, "u_scaleB"), params.layerB.scale);
  gl.uniform2f(gl.getUniformLocation(program, "u_offB"), params.layerB.offX, params.layerB.offY);

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function renderDemoFrameWorker(ctx, t, w, h) {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.36;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(t * 1.15);

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = "#000000";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, -r / 2, r / 2, 0, Math.PI * 2);
  ctx.fillStyle = "#000000";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, r / 2, r / 2, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, -r / 2, r * 0.14, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, r / 2, r * 0.14, 0, Math.PI * 2);
  ctx.fillStyle = "#000000";
  ctx.fill();

  ctx.restore();
}

async function pickAvcCodec(width, height, fps, bitrate) {
  for (const codec of AVC_PROFILES) {
    const cfg = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      hardwareAcceleration: "prefer-hardware",
    };
    try {
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res.supported) return codec;
    } catch {
      // try next profile
    }
  }
  return "avc";
}

const pendingAcks = new Map();
let nextWriteId = 1;

function createMainThreadStreamTarget() {
  return new StreamTarget({
    write: (chunk) => {
      const id = nextWriteId++;
      let payload;
      let transfer = [];

      if (chunk && chunk.data !== undefined) {
        // Mediabunny chunk object ({ data, position?, type? })
        const raw = chunk.data;
        const copy = raw instanceof Uint8Array
          ? raw.slice()
          : new Uint8Array(raw).slice();
        payload = {
          type: "stream-write",
          id,
          data: copy.buffer,
          position: chunk.position,
          chunkType: chunk.type,
        };
        transfer = [copy.buffer];
      } else if (chunk instanceof ArrayBuffer) {
        const copy = chunk.slice(0);
        payload = { type: "stream-write", id, data: copy };
        transfer = [copy];
      } else if (ArrayBuffer.isView(chunk)) {
        const copy = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
        payload = { type: "stream-write", id, data: copy.buffer };
        transfer = [copy.buffer];
      } else {
        payload = { type: "stream-write", id, data: chunk };
      }

      return new Promise((resolve, reject) => {
        pendingAcks.set(id, { resolve, reject });
        self.postMessage(payload, transfer);
      });
    },
    close: () => {
      const id = nextWriteId++;
      return new Promise((resolve, reject) => {
        pendingAcks.set(id, { resolve, reject });
        self.postMessage({ type: "stream-close", id });
      });
    },
  });
}

async function waitForBackpressure(canvasSource) {
  const internalEncoder = canvasSource?._encoder ?? canvasSource?.encoder;
  while (!cancelled && internalEncoder && internalEncoder.encodeQueueSize > MAX_ENCODE_QUEUE) {
    await new Promise((r) => setTimeout(r, 4));
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "stream-ack") {
    const entry = pendingAcks.get(msg.id);
    if (entry) {
      pendingAcks.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error));
      else entry.resolve();
    }
    return;
  }

  if (msg.type === "cancel") {
    cancelled = true;
    return;
  }

  if (msg.type !== "start") return;
  cancelled = false;

  const {
    sourceMode,
    videoFile,
    videoUrl,
    demoDuration,
    fps = 30,
    width,
    height,
    bitrate = 4_000_000,
    params,
    bitmapA,
    bitmapB,
    streamToDisk = false,
  } = msg;

  const w = Math.max(2, width & ~1);
  const h = Math.max(2, height & ~1);

  const offscreen = new OffscreenCanvas(w, h);
  const glBundle = initOffscreenWebGL(offscreen);
  if (!glBundle) {
    self.postMessage({ type: "error", message: "OFFSCREEN WEBGL COMPOSITOR UNAVAILABLE." });
    bitmapA?.close?.();
    bitmapB?.close?.();
    return;
  }

  const target = streamToDisk
    ? createMainThreadStreamTarget()
    : new BufferTarget();

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: streamToDisk ? undefined : "in-memory" }),
    target,
  });

  const codec = await pickAvcCodec(w, h, fps, bitrate);
  const videoSource = new CanvasSource(offscreen, {
    codec,
    bitrate,
    hardwareAcceleration: "prefer-hardware",
  });
  output.addVideoTrack(videoSource, { frameRate: fps });

  let input = null;
  let audioPacketSink = null;
  let audioOutputSource = null;

  try {
    if (sourceMode === "video" && (videoFile || videoUrl)) {
      const source = videoFile ? new BlobSource(videoFile) : new UrlSource(videoUrl);
      input = new Input({ source, formats: ALL_FORMATS });
      const audioTrack = await input.getPrimaryAudioTrack();
      if (audioTrack && audioTrack.codec && ["aac", "mp3", "opus"].includes(audioTrack.codec)) {
        audioPacketSink = new EncodedAudioPacketSink(audioTrack);
        audioOutputSource = new EncodedAudioPacketSource(audioTrack.codec);
        output.addAudioTrack(audioOutputSource, {
          sampleRate: audioTrack.sampleRate,
          numberOfChannels: audioTrack.numberOfChannels,
        });
      }
    }

    await output.start();

    if (sourceMode === "demo") {
      const totalFrames = Math.max(1, Math.ceil(demoDuration * fps));
      const frameDur = 1 / fps;
      const demoCanvas = new OffscreenCanvas(w, h);
      const demoCtx = demoCanvas.getContext("2d");

      for (let i = 0; i < totalFrames; i++) {
        if (cancelled) break;
        const t = Math.min(demoDuration, i * frameDur);
        renderDemoFrameWorker(demoCtx, t, w, h);
        renderCompositeWorker(glBundle, demoCanvas, bitmapA, bitmapB, params, w, h);

        await waitForBackpressure(videoSource);
        await videoSource.add(t, frameDur);

        if (i % 6 === 0 || i === totalFrames - 1) {
          postProgress(t, demoDuration, `ENCODING ${i + 1} / ${totalFrames}`);
        }
      }
    } else {
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) {
        throw new Error("NO PRIMARY VIDEO TRACK FOUND IN SOURCE.");
      }
      const duration = (await videoTrack.computeDuration()) || 1;
      const sampleSink = new VideoSampleSink(videoTrack);

      // Sequential decode/composite loop (no GOP re-seeking)
      for await (const sample of sampleSink.samples()) {
        if (cancelled) {
          sample.close();
          break;
        }
        try {
          const tsSec = sample.timestamp;
          const durSec = sample.duration || 1 / fps;
          renderCompositeWorker(glBundle, sample, bitmapA, bitmapB, params, w, h);
          await waitForBackpressure(videoSource);
          await videoSource.add(tsSec, durSec);
          postProgress(tsSec, duration, `ENCODING @ ${tsSec.toFixed(1)}s`);
        } finally {
          // Strict memory management: release decoded VideoSample / underlying VideoFrame immediately
          sample.close();
        }
      }

      // Pass through / remux source audio packets without re-encoding
      if (!cancelled && audioPacketSink && audioOutputSource) {
        for await (const packet of audioPacketSink.packets()) {
          if (cancelled) break;
          await audioOutputSource.add(packet);
        }
      }
    }

    if (cancelled) {
      await output.cancel?.();
      self.postMessage({ type: "cancelled" });
      return;
    }

    postProgress(1, 1, "FINALIZING MP4...");
    await output.finalize();

    if (streamToDisk) {
      self.postMessage({ type: "done", streamed: true });
    } else {
      const buffer = target.buffer;
      self.postMessage({ type: "done", streamed: false, buffer }, [buffer]);
    }
  } catch (err) {
    try {
      await output.cancel?.();
    } catch {}
    self.postMessage({
      type: "error",
      message: err && err.message ? err.message : "WORKER EXPORT FAILED.",
    });
  } finally {
    bitmapA?.close?.();
    bitmapB?.close?.();
    input?.dispose?.();
  }
};

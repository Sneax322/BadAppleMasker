// MASK // 01 — Export Worker
// Everything heavy happens here, off the main thread:
//   demux → decode → WebGL composite (OffscreenCanvas) → H.264 encode → MP4 mux → disk
// Audio is remuxed as-is (no re-encode). Video is always re-encoded because every
// frame goes through the mask shader.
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
  VideoSampleSink,
  EncodedPacketSink,
  EncodedAudioPacketSource,
  canEncodeVideo,
} from "./mediabunny.min.mjs";

const PASSTHROUGH_AUDIO = ["aac", "mp3", "opus"];
const AUDIO_LEAD_SECONDS = 1; // audio may run at most this far ahead of video (keeps mux interleaved, RAM bounded)
const PROGRESS_INTERVAL_MS = 100;
const STREAM_CHUNK_BYTES = 8 * 1024 * 1024;

let running = false;
let cancelled = false;
let lastProgressAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function postProgress(current, total, status, force = false) {
  const now = performance.now();
  if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
  lastProgressAt = now;
  const safeTotal = Math.max(0.01, total);
  const pct = Math.min(100, Math.max(0, (current / safeTotal) * 100));
  self.postMessage({ type: "progress", current, total: safeTotal, pct, status });
}

function fail(err, code) {
  self.postMessage({
    type: "error",
    code: code || err?.code,
    message: err && err.message ? err.message : "WORKER EXPORT FAILED.",
  });
}

class UnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.code = "UNSUPPORTED";
  }
}

// ---------------------------------------------------------------------------
// WebGL compositor. Static state (shader uniforms, image textures) is uploaded
// once; only the mask texture is re-uploaded per frame.
// ---------------------------------------------------------------------------
const VS_SRC = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FS_SRC = `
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

class Compositor {
  constructor(canvas, w, h, params, bitmapA, bitmapB) {
    // preserveDrawingBuffer: the canvas is captured by the encoder right after drawing.
    const opts = { preserveDrawingBuffer: true, antialias: false };
    const gl = canvas.getContext("webgl2", opts) || canvas.getContext("webgl", opts);
    if (!gl) throw new UnsupportedError("OFFSCREEN WEBGL COMPOSITOR UNAVAILABLE.");
    this.gl = gl;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error("SHADER COMPILE FAILED: " + gl.getShaderInfoLog(sh));
      }
      return sh;
    };

    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VS_SRC));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FS_SRC));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("SHADER LINK FAILED: " + gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);
    gl.viewport(0, 0, w, h);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const makeTex = () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    };

    const u = (name) => gl.getUniformLocation(program, name);

    // Layer images: uploaded once, then the bitmaps are released.
    this.maskTex = makeTex();
    const texA = makeTex();
    const texB = makeTex();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmapA);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmapB);

    gl.uniform1i(u("u_mask"), 0);
    gl.uniform1i(u("u_imgA"), 1);
    gl.uniform1i(u("u_imgB"), 2);
    gl.uniform1f(u("u_threshold"), params.threshold);
    gl.uniform1f(u("u_softness"), params.softness);
    gl.uniform1f(u("u_invert"), params.invert ? 1 : 0);
    gl.uniform1f(u("u_fitMode"), params.fitMode === "cover" ? 0 : 1);
    gl.uniform2f(u("u_res"), w, h);
    gl.uniform2f(u("u_resA"), bitmapA.width, bitmapA.height);
    gl.uniform2f(u("u_resB"), bitmapB.width, bitmapB.height);
    gl.uniform1f(u("u_scaleA"), params.layerA.scale);
    gl.uniform2f(u("u_offA"), params.layerA.offX, params.layerA.offY);
    gl.uniform1f(u("u_scaleB"), params.layerB.scale);
    gl.uniform2f(u("u_offB"), params.layerB.offX, params.layerB.offY);

    bitmapA.close();
    bitmapB.close();
  }

  /** maskSource: VideoFrame or OffscreenCanvas. Draws synchronously. */
  render(maskSource) {
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error("GPU CONTEXT LOST DURING EXPORT.");
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, maskSource);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

// ---------------------------------------------------------------------------
// Demo source
// ---------------------------------------------------------------------------
function renderDemoFrameWorker(ctx, t, w, h) {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.36;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(t * 1.15);

  const disc = (x, y, rad, color, a0 = 0, a1 = Math.PI * 2) => {
    ctx.beginPath();
    ctx.arc(x, y, rad, a0, a1);
    ctx.fillStyle = color;
    ctx.fill();
  };

  disc(0, 0, r, "#000000");
  disc(0, 0, r, "#ffffff", -Math.PI / 2, Math.PI / 2);
  disc(0, -r / 2, r / 2, "#000000");
  disc(0, r / 2, r / 2, "#ffffff");
  disc(0, -r / 2, r * 0.14, "#ffffff");
  disc(0, r / 2, r * 0.14, "#000000");

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Encoder capability check. Mediabunny codec names are "avc"/"hevc"/... — NOT
// WebCodecs strings like "avc1.42E01E" (those throw). Mediabunny builds the
// right profile/level string itself from the resolution and bitrate.
// ---------------------------------------------------------------------------
async function pickHardwareAcceleration(width, height, bitrate) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw new UnsupportedError("WEBCODECS VIDEOENCODER IS UNAVAILABLE IN THIS BROWSER.");
  }
  for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
    try {
      if (await canEncodeVideo("avc", { width, height, bitrate, hardwareAcceleration })) {
        return hardwareAcceleration;
      }
    } catch {
      // try the next preference
    }
  }
  throw new UnsupportedError(`H.264 ENCODING AT ${width}x${height} IS NOT SUPPORTED BY THIS BROWSER/GPU.`);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
async function runExport(msg) {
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
    writable,
  } = msg;
  let { bitmapA, bitmapB } = msg;

  const w = Math.max(2, width & ~1);
  const h = Math.max(2, height & ~1);

  let sinkWriter = null; // our own handle on the disk stream, so we can abort (not commit) on cancel/error
  let output = null;
  let input = null;
  let streamed = false;

  try {
    // 1. Preflight ----------------------------------------------------------
    const hardwareAcceleration = await pickHardwareAcceleration(w, h, bitrate);

    const offscreen = new OffscreenCanvas(w, h);
    const compositor = new Compositor(offscreen, w, h, params, bitmapA, bitmapB);
    bitmapA = bitmapB = null; // closed inside Compositor

    // 2. Output target: disk stream if we were given one, else RAM ----------
    let target;
    let format;
    if (writable) {
      sinkWriter = writable.getWriter();
      const passthrough = new WritableStream({
        write: (chunk) => sinkWriter.write(chunk),
        close: () => sinkWriter.close(),
        abort: (reason) => sinkWriter.abort(reason),
      });
      target = new StreamTarget(passthrough, { chunked: true, chunkSize: STREAM_CHUNK_BYTES });
      // fastStart:false = lowest memory (moov atom written at the end).
      format = new Mp4OutputFormat({ fastStart: false });
      streamed = true;
    } else {
      target = new BufferTarget();
      format = new Mp4OutputFormat({ fastStart: "in-memory" });
      postProgress(0, 1, "NO DISK STREAMING IN THIS BROWSER — BUFFERING IN MEMORY", true);
    }

    output = new Output({ format, target });

    const isDemo = sourceMode === "demo";
    const videoSource = new CanvasSource(offscreen, {
      codec: "avc",
      bitrate,
      hardwareAcceleration,
      keyFrameInterval: 2,
    });
    // Only pin the frame rate for the synthetic source. For real video we keep the
    // source's own timestamps (snapping to a fixed grid would collide frames at 24/60fps).
    output.addVideoTrack(videoSource, isDemo ? { frameRate: fps } : {});

    // 3. Input (real video only) -------------------------------------------
    let videoTrack = null;
    let audioSink = null;
    let audioSource = null;
    let audioDecoderConfig = null;
    let duration = demoDuration;

    if (!isDemo) {
      if (!videoFile && !videoUrl) throw new Error("NO VIDEO SOURCE PROVIDED.");
      input = new Input({
        source: videoFile ? new BlobSource(videoFile) : new UrlSource(videoUrl),
        formats: ALL_FORMATS,
      });

      videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) throw new Error("NO PRIMARY VIDEO TRACK FOUND IN SOURCE.");
      if (!(await videoTrack.canDecode())) {
        throw new UnsupportedError("THIS BROWSER CANNOT DECODE THE SOURCE VIDEO CODEC.");
      }
      duration = (await input.computeDuration()) || (await videoTrack.computeDuration()) || 1;

      // Audio: pass compressed packets straight through when the MP4 can hold them.
      const audioTrack = await input.getPrimaryAudioTrack();
      if (
        audioTrack &&
        audioTrack.codec &&
        PASSTHROUGH_AUDIO.includes(audioTrack.codec) &&
        format.getSupportedCodecs().includes(audioTrack.codec)
      ) {
        audioDecoderConfig = await audioTrack.getDecoderConfig();
        if (audioDecoderConfig) {
          audioSink = new EncodedPacketSink(audioTrack);
          audioSource = new EncodedAudioPacketSource(audioTrack.codec);
          output.addAudioTrack(audioSource);
        }
      }
    }

    await output.start();

    // 4. Pipelines ----------------------------------------------------------
    let videoTs = 0;
    let videoDone = false;
    let halted = false;

    const videoLoop = async () => {
      try {
        if (isDemo) {
          const totalFrames = Math.max(1, Math.ceil(demoDuration * fps));
          const frameDur = 1 / fps;
          const demoCanvas = new OffscreenCanvas(w, h);
          const demoCtx = demoCanvas.getContext("2d");

          for (let i = 0; i < totalFrames && !cancelled && !halted; i++) {
            const t = Math.min(demoDuration, i * frameDur);
            renderDemoFrameWorker(demoCtx, t, w, h);
            compositor.render(demoCanvas);
            // add() captures the canvas synchronously, then we await encoder/disk backpressure.
            await videoSource.add(t, frameDur);
            videoTs = t;
            postProgress(t, demoDuration, `ENCODING ${i + 1} / ${totalFrames}`, i === totalFrames - 1);
          }
        } else {
          const sampleSink = new VideoSampleSink(videoTrack);
          const fallbackDur = 1 / fps;

          // Sequential decode (no GOP re-seeking). The generator pre-decodes a few
          // frames ahead and stalls when we stop pulling, so decode can't outrun encode.
          for await (const sample of sampleSink.samples()) {
            let frame = null;
            try {
              if (cancelled || halted) break;
              // Frames before t=0 (edit-list pre-roll) are never shown; the muxer rejects negative times.
              if (!(sample.timestamp >= 0)) continue; // finally{} below still closes the sample
              const ts = sample.timestamp;
              const dur = sample.duration > 0 ? sample.duration : fallbackDur;

              frame = sample.toVideoFrame();
              compositor.render(frame);
              frame.close(); // release the GPU-backed frame as soon as it's uploaded
              frame = null;

              const pending = videoSource.add(ts, dur); // captures canvas synchronously
              sample.close(); // release the decoded sample before we wait on backpressure
              await pending; // resolves when encoder queue AND disk writer have room

              videoTs = ts;
              postProgress(ts, duration, `ENCODING @ ${ts.toFixed(1)}s`);
            } finally {
              if (frame) frame.close();
              sample.close(); // idempotent; guarantees release on every path
            }
          }
        }
      } finally {
        videoDone = true;
      }
    };

    const audioLoop = async () => {
      if (!audioSink || !audioSource) return;
      let first = true;
      for await (const packet of audioSink.packets()) {
        if (cancelled || halted) break;
        // AAC/MP4 audio usually starts with a priming packet at a slightly negative time (~-0.02s).
        // It's pre-roll that players discard anyway, and the muxer throws on negative timestamps.
        if (!(packet.timestamp >= 0)) continue;
        // Keep audio from racing far ahead of video so the muxer stays interleaved.
        while (!cancelled && !halted && !videoDone && packet.timestamp > videoTs + AUDIO_LEAD_SECONDS) {
          await sleep(10);
        }
        await audioSource.add(packet, first ? { decoderConfig: audioDecoderConfig } : undefined);
        first = false;
      }
    };

    // Run together; if either side fails, tell the other to stop.
    await Promise.all([
      videoLoop().catch((e) => { halted = true; throw e; }),
      audioLoop().catch((e) => { halted = true; throw e; }),
    ]);

    // 5. Finish -------------------------------------------------------------
    if (cancelled) {
      await abortOutput(sinkWriter, output);
      self.postMessage({ type: "cancelled" });
      return;
    }

    postProgress(1, 1, "FINALIZING MP4...", true);
    await output.finalize(); // for StreamTarget this also closes (commits) the file

    if (streamed) {
      self.postMessage({ type: "done", streamed: true });
    } else {
      const buffer = target.buffer;
      self.postMessage({ type: "done", streamed: false, buffer }, [buffer]);
    }
  } catch (err) {
    // Abort (not close) the disk stream so a failed export never leaves a corrupt "finished" file.
    await abortOutput(sinkWriter, output);
    if (cancelled) self.postMessage({ type: "cancelled" });
    else fail(err);
  } finally {
    bitmapA?.close?.();
    bitmapB?.close?.();
    try { input?.dispose?.(); } catch {}
  }
}

async function abortOutput(sinkWriter, output) {
  try { await sinkWriter?.abort(new Error("export aborted")); } catch {}
  try { await output?.cancel(); } catch {} // frees the VideoEncoder; its close() on the aborted stream is expected to reject
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "cancel") {
    cancelled = true;
    return;
  }

  if (msg.type === "start") {
    if (running) return;
    running = true;
    cancelled = false;
    lastProgressAt = 0;
    runExport(msg)
      .catch((err) => fail(err))
      .finally(() => { running = false; });
  }
};

// Anything that slips past try/catch must still reach the UI instead of hanging it.
self.addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  fail(e.reason);
});
self.addEventListener("error", (e) => {
  fail(new Error(e.message || "WORKER ERROR."));
});

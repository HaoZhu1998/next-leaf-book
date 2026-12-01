import { createDetector, observe } from "./engine.js?v=1.3.0";

const abortError = () => new DOMException("Camera session ended", "AbortError");
function ensureActive(signal) {
  if (signal.aborted) throw abortError();
}

async function workerDetector(mode, signal) {
  const worker = new Worker(new URL("./worker.js?v=1.3.0", import.meta.url));
  let pending = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    worker.terminate();
    pending?.reject(abortError());
    signal.removeEventListener("abort", close);
  };
  signal.addEventListener("abort", close, { once: true });
  const send = (data, transfers = []) =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(abortError());
        return;
      }
      // 同时只投递一帧，慢设备不会积压摄像头画面。
      const timer = setTimeout(
        () => pending?.reject(new Error("timeout")),
        data.type === "init" ? 90000 : 14000,
      );
      const finish = (fn) => (value) => {
        clearTimeout(timer);
        pending = null;
        fn(value);
      };
      pending = { resolve: finish(resolve), reject: finish(reject) };
      try {
        worker.postMessage(data, transfers);
      } catch (e) {
        pending.reject(e);
      }
    });
  worker.onmessage = ({ data }) => {
    if (!pending) return;
    if (data.type === "error") pending.reject(new Error("vision"));
    else pending.resolve(data);
  };
  worker.onerror = () => pending?.reject(new Error("worker"));
  try {
    ensureActive(signal);
    await send({ type: "init", mode });
    return {
      async detect(video, at) {
        const bitmap = await createImageBitmap(video);
        if (closed) {
          bitmap.close();
          throw abortError();
        }
        try {
          return (await send({ type: "frame", at, bitmap }, [bitmap])).sample;
        } finally {
          bitmap.close();
        }
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

export async function openBackend(mode, signal) {
  ensureActive(signal);
  if (
    globalThis.Worker &&
    globalThis.OffscreenCanvas &&
    globalThis.createImageBitmap
  ) {
    try {
      return await workerDetector(mode, signal);
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  // 不支持离屏图形上下文的 WebView 改在主线程限频识别。
  const detector = await createDetector(mode);
  if (signal.aborted) {
    detector.close();
    throw abortError();
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    detector.close();
    signal.removeEventListener("abort", close);
  };
  signal.addEventListener("abort", close, { once: true });
  return {
    async detect(video, at) {
      return observe(detector, mode, video, at);
    },
    close,
  };
}

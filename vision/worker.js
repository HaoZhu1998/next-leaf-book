let engine;
let detector;
let mode;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      mode = data.mode;
      engine = await import("./engine.js?v=1.3.0");
      detector = await engine.createDetector(mode);
      self.postMessage({ type: "ready" });
    } else if (data.type === "frame") {
      const sample = engine.observe(detector, mode, data.bitmap, data.at);
      self.postMessage({ type: "sample", sample });
    }
  } catch (_) {
    self.postMessage({ type: "error" });
  } finally {
    data.bitmap?.close();
  }
};

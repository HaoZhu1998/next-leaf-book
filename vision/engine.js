import { observeEyes, observeHand } from "./tracking.js";
import { classifyHands, heartCenter } from "./hand-shapes.js";
const lastHand = new WeakMap();

let loading;
function loadRuntime() {
  if (globalThis.Vision) return Promise.resolve(globalThis.Vision);
  if (loading) return loading;
  const url = new URL("vendor/vision_bundle.js", import.meta.url).href;
  loading = Promise.resolve()
    .then(() => {
      if (typeof importScripts === "function") {
        importScripts(url);
        return;
      }
      return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = url;
        script.onload = resolve;
        script.onerror = () => {
          script.remove();
          reject(new Error("runtime"));
        };
        document.head.append(script);
      });
    })
    .then(() => globalThis.Vision)
    .catch((error) => {
      loading = undefined;
      throw error;
    });
  return loading;
}

export async function createDetector(mode) {
  const vision = await loadRuntime();
  const files = await vision.FilesetResolver.forVisionTasks(
    new URL("vendor/wasm", import.meta.url).href,
  );
  const model = new URL(
    mode === "hand" ? "models/hand.task" : "models/face.task",
    import.meta.url,
  ).href;
  const runtime = {
    baseOptions: { modelAssetPath: model, delegate: "CPU" },
    runningMode: "VIDEO",
  };
  if (mode === "hand")
    return vision.HandLandmarker.createFromOptions(files, {
      ...runtime,
      numHands: 2,
      minHandDetectionConfidence: 0.58,
      minHandPresenceConfidence: 0.55,
    });
  return vision.FaceLandmarker.createFromOptions(files, {
    ...runtime,
    numFaces: 1,
    minFaceDetectionConfidence: 0.6,
    minFacePresenceConfidence: 0.6,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
}

export function observe(detector, mode, image, timestamp) {
  const result = detector.detectForVideo(image, timestamp);
  const aspect =
    (image.videoHeight || image.height) / (image.videoWidth || image.width);
  if (mode !== "hand") return observeEyes(result.faceLandmarks[0], aspect);
  const hands = result.landmarks || [],
    previous = lastHand.get(detector);
  if (!hands.length) return null;
  // 双手进入视野时模型可能交换输出顺序。用上一帧手腕守住执笔的手，换手时先抬笔。
  let index = 0;
  const distance = (p) =>
    Math.hypot(p.x - previous.x, (p.y - previous.y) * aspect);
  const recent = previous && timestamp - previous.time < 390;
  if (recent && hands[1] && distance(hands[1][0]) < distance(hands[0][0]))
    index = 1;
  const hand = hands[index],
    other = hands[1 - index],
    wrist = hand[0];
  const sample = observeHand(hand, aspect);
  if (!sample) return null;
  const shape = classifyHands(
    hand,
    aspect,
    other,
    result.worldLandmarks?.[index],
    result.worldLandmarks?.[1 - index],
  );
  const tip =
    shape === "heart"
      ? heartCenter(hand, other)
      : shape === "thumb"
        ? hand[4]
        : shape === "middle"
          ? hand[12]
          : hand[8];
  const changed = !!(recent && distance(wrist) > 0.24);
  lastHand.set(detector, { x: wrist.x, y: wrist.y, time: timestamp });
  return {
    ...sample,
    shape,
    changed,
    shapeX: tip?.x ?? sample.x,
    shapeY: tip?.y ?? sample.y,
  };
}

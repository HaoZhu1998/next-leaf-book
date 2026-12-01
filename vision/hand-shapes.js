// 官方 npm 0.1.0 的 UMD 原件在页面与 Worker 写入 self.fp；Node 回归测试使用 CommonJS 导出。
import * as distribution from "./vendor/fingerpose-0.1.0.js";

const fp = distribution.default || globalThis.fp;
const estimator = new fp.GestureEstimator([]);
const straightCurl = fp.FingerCurl.getName(fp.FingerCurl.NoCurl);
const distance2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const distance3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function validXY(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function imagePoints(hand, aspect) {
  if (
    !Array.isArray(hand) ||
    hand.length !== 21 ||
    !Number.isFinite(aspect) ||
    aspect < 0.2 ||
    aspect > 4
  )
    return null;
  const points = [];
  for (const p of hand) {
    if (
      !validXY(p) ||
      Math.abs(p.x - 0.5) > 0.85 ||
      Math.abs(p.y - 0.5) > 0.85 ||
      (p.z !== undefined && !Number.isFinite(p.z))
    )
      return null;
    // MediaPipe 的 x 和 z 以图宽为单位，y 以图高为单位。这里的 aspect 始终是高/宽。
    points.push([p.x, p.y * aspect, p.z ?? 0]);
  }
  const palm = palmSize(points, distance2);
  return palm >= 0.025 && palm < 1.4 ? points : null;
}

function palmSize(points, distance) {
  return Math.max(
    distance(points[0], points[9]),
    distance(points[5], points[17]),
  );
}

function usableSkeleton(points) {
  const palm = palmSize(points, distance3);
  if (!Number.isFinite(palm) || palm < 0.002 || palm > 1.6) return false;
  for (const base of [1, 5, 9, 13, 17]) {
    for (let i = base; i < base + 3; i++) {
      const length = distance3(points[i], points[i + 1]) / palm;
      if (length < 0.012 || length > 1.4) return false;
    }
  }
  return true;
}

function worldPoints(hand) {
  if (
    !Array.isArray(hand) ||
    hand.length !== 21 ||
    !hand.every((p) => validXY(p) && Number.isFinite(p.z))
  )
    return null;
  const points = hand.map((p) => [p.x, p.y, p.z]);
  return usableSkeleton(points) ? points : null;
}

function fingerStates(points) {
  const pose = estimator.estimate(points, 10).poseData;
  const palm = palmSize(points, distance3);
  return [1, 5, 9, 13, 17].map((base, f) => {
    const [mcp, pip, dip, tip] = points.slice(base, base + 4);
    const end = distance3(mcp, tip);
    const path =
      distance3(mcp, pip) + distance3(pip, dip) + distance3(dip, tip);
    const linearity = end / path;
    const noCurl = pose[f][1] === straightCurl;
    const outward =
      distance3(points[0], tip) > distance3(points[0], mcp) * 1.04;
    return {
      extended:
        outward &&
        end > 0.43 * palm &&
        linearity > 0.85 &&
        (noCurl || linearity > 0.93),
      folded: linearity < 0.69 || (!noCurl && linearity < 0.85),
      linearity,
    };
  });
}

const cross = (x1, y1, x2, y2) => x1 * y2 - y1 * x2;

// 韩式指心的两节指骨在画面上交叉，且两只指尖都伸过了交点。普通指腹捏合只有一个端点接触。
function crossedSegments(a, b, c, d, thumbTip, indexTip, palm) {
  const ux = b[0] - a[0],
    uy = b[1] - a[1];
  const vx = d[0] - c[0],
    vy = d[1] - c[1];
  const det = cross(ux, uy, vx, vy);
  const lengths = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (lengths < 1e-9 || Math.abs(det) < 0.34 * lengths) return false;
  const dx = c[0] - a[0],
    dy = c[1] - a[1];
  const t = cross(dx, dy, vx, vy) / det,
    s = cross(dx, dy, ux, uy) / det;
  if (t < 0 || t > 1 || s < 0 || s > 1) return false;
  const intersection = [a[0] + ux * t, a[1] + uy * t];
  const thumbBeyond = distance2(thumbTip, intersection) / palm;
  const indexBeyond = distance2(indexTip, intersection) / palm;
  const depthGap = Math.abs(
    a[2] + (b[2] - a[2]) * t - (c[2] + (d[2] - c[2]) * s),
  );
  return (
    thumbBeyond > 0.063 &&
    thumbBeyond < 0.6 &&
    indexBeyond > 0.063 &&
    indexBeyond < 0.62 &&
    depthGap < palm * 0.36
  );
}

function fingerHeart(p, palm, gap) {
  if (gap < 0.075 || gap > 0.62) return false;
  const dx = p[9][0] - p[0][0],
    dy = p[9][1] - p[0][1];
  const length = Math.hypot(dx, dy);
  if (length < palm * 0.3) return false;
  const pastKnuckle = (point) =>
    ((point[0] - p[5][0]) * dx + (point[1] - p[5][1]) * dy) / length;
  if (pastKnuckle(p[4]) < palm * 0.18 || pastKnuckle(p[8]) < palm * 0.18)
    return false;
  for (const th of [3, 2]) {
    for (const ix of [7, 6]) {
      if (crossedSegments(p[th], p[th + 1], p[ix], p[ix + 1], p[4], p[8], palm))
        return true;
    }
  }
  return false;
}

// 两手世界坐标分别以各自手心为原点，不能比较。胸前双手心通过图像中的上下两个接点和两侧拱顶确定。
function doubleHeart(a, b) {
  const pa = palmSize(a, distance2),
    pb = palmSize(b, distance2);
  const palm = (pa + pb) / 2;
  if (
    Math.min(pa, pb) / Math.max(pa, pb) < 0.56 ||
    distance2(a[8], b[8]) > palm * 0.49 ||
    distance2(a[4], b[4]) > palm * 0.49
  )
    return false;
  const [left, right] = a[0][0] < b[0][0] ? [a, b] : [b, a];
  const width = right[0][0] - left[0][0];
  if (
    width < palm * 1.05 ||
    width > palm * 4.8 ||
    Math.abs(left[0][1] - right[0][1]) > palm * 1.35
  )
    return false;
  const height = (a[4][1] + b[4][1] - a[8][1] - b[8][1]) / 2;
  const drift = Math.abs(a[4][0] + b[4][0] - a[8][0] - b[8][0]) / 2;
  if (height < palm * 0.29 || height > palm * 2.2 || drift > height * 0.75)
    return false;
  for (const [hand, sign] of [
    [left, 1],
    [right, -1],
  ]) {
    const own = palmSize(hand, distance2);
    if (
      sign * (hand[8][0] - hand[5][0]) < own * 0.26 ||
      sign * (hand[4][0] - hand[1][0]) < own * 0.26 ||
      hand[8][1] - Math.min(hand[6][1], hand[7][1]) < own * 0.055
    )
      return false;
  }
  return true;
}

function openThumbArc(hand) {
  const path =
    distance3(hand[1], hand[2]) +
    distance3(hand[2], hand[3]) +
    distance3(hand[3], hand[4]);
  return (
    distance3(hand[1], hand[4]) > 0.67 * path &&
    distance3(hand[4], hand[8]) > 0.25 * palmSize(hand, distance3)
  );
}

/** 原摄像坐标，沿用阅读器既有的 x 镜像；先确认 classifyHands 返回 heart 再取中心。 */
export function heartCenter(first, second) {
  const tips = [first?.[4], first?.[8], second?.[4], second?.[8]];
  if (!tips.every(validXY)) return null;
  return {
    x: tips.reduce((sum, p) => sum + p.x, 0) / 4,
    y: tips.reduce((sum, p) => sum + p.y, 0) / 4,
  };
}

/** 单手结果只属于第一只手，避免两手换序时把另一只手的动作发到第一只手的坐标。 */
export function classifyHands(
  landmarks,
  aspect,
  otherLandmarks,
  worldLandmarks,
  otherWorldLandmarks,
) {
  const p = imagePoints(landmarks, aspect);
  if (!p || !usableSkeleton(p)) return "";
  const skeleton = worldPoints(worldLandmarks) || p;
  const other = imagePoints(otherLandmarks, aspect);
  // 两个拱顶和上下接点符合后，再分别校验各自的拇指张开，排除两个拳头恰好重叠的投影。
  if (
    other &&
    usableSkeleton(other) &&
    doubleHeart(p, other) &&
    openThumbArc(skeleton) &&
    openThumbArc(worldPoints(otherWorldLandmarks) || other)
  )
    return "heart";
  const states = fingerStates(skeleton);
  const [thumb, index, middle, ring, pinky] = states;
  if (!ring.folded || !pinky.folded) return "";
  const palm = palmSize(p, distance2);
  const gap = distance2(p[4], p[8]) / palm;
  if (middle.folded && fingerHeart(p, palm, gap)) return "fingerheart";
  const tuckedThumb =
    thumb.linearity < 0.9 || distance2(p[4], p[5]) < palm * 0.83;
  if (middle.extended && index.folded) return "middle";
  if (index.extended && middle.folded && gap > 0.42 && tuckedThumb)
    return "point";
  if (middle.folded && index.folded && thumb.linearity > 0.85) {
    const rise = p[2][1] - p[4][1];
    const knuckles = Math.min(p[6][1], p[10][1], p[14][1], p[18][1]);
    if (
      rise > palm * 0.39 &&
      rise > distance2(p[2], p[4]) * 0.61 &&
      p[4][1] < knuckles + 0.018 * palm &&
      distance2(p[4], p[5]) > 0.44 * palm
    )
      return "thumb";
  }
  return "";
}

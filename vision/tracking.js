/* 只处理当帧坐标与会话内的校准样本，输入画面永远不写入存储。 */
export const clamp = value => Math.max(0, Math.min(1, value));

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

export function observeHand(landmarks, aspect) {
  if (!landmarks || landmarks.length < 21) return null;
  const distance = (a, b) => Math.hypot(a.x - b.x, (a.y - b.y) * aspect);
  const palm = Math.max(distance(landmarks[5], landmarks[17]), distance(landmarks[0], landmarks[9]));
  if (palm < 0.035) return null;
  const extended = [8, 12, 16, 20].filter(tip =>
    distance(landmarks[tip], landmarks[0]) > distance(landmarks[tip - 2], landmarks[0]) * 1.16
  ).length;
  return {
    x: landmarks[8].x,
    y: landmarks[8].y,
    palmX: (landmarks[0].x + landmarks[5].x + landmarks[17].x) / 3,
    palmY: (landmarks[0].y + landmarks[5].y + landmarks[17].y) / 3,
    ratio: distance(landmarks[4], landmarks[8]) / palm,
    open: extended >= 3
  };
}

function observeEye(points, ids, aspect) {
  const [a, b, upper, lower, iris] = ids.map(i => points[i]);
  if (!iris) return null;
  const dx = b.x - a.x, dy = (b.y - a.y) * aspect;
  const width = Math.hypot(dx, dy);
  if (width < 0.02 || dx < width * 0.68) return null;
  const ux = dx / width, uy = dy / width;
  const aperture = (-(lower.x - upper.x) * uy + (lower.y - upper.y) * aspect * ux) / width;
  if (aperture < 0.105 || aperture > 0.78) return null;
  const h = ((iris.x - (a.x + b.x) / 2) * ux + (iris.y - (a.y + b.y) / 2) * aspect * uy) / width;
  const v = (-(iris.x - (upper.x + lower.x) / 2) * uy + (iris.y - (upper.y + lower.y) / 2) * aspect * ux) / width;
  if (!Number.isFinite(h + v) || Math.abs(h) > 0.59 || Math.abs(v) > 0.27) return null;
  return { h, v };
}

export function observeEyes(points, aspect) {
  if (!points || points.length < 478) return null;
  // 先在各自眼角连线上建立坐标，避免把脸在画面里的平移误认成注视方向。
  const right = observeEye(points, [33, 133, 159, 145, 468], aspect);
  const left = observeEye(points, [362, 263, 386, 374, 473], aspect);
  if (!right || !left) return null;
  const a = points[33], b = points[263];
  const scale = Math.hypot(b.x - a.x, (b.y - a.y) * aspect);
  if (scale < 0.115 || Math.abs(right.h - left.h) > 0.26) return null;
  return {
    h: (right.h + left.h) / 2, v: (right.v + left.v) / 2,
    headX: (a.x + b.x) / 2, headY: (a.y + b.y) / 2, scale,
    turn: (points[1].x - (a.x + b.x) / 2) / scale
  };
}

export function summarizePoint(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key => [key, median(samples.map(sample => sample[key]))]));
}

function fit(samples) {
  const mean = key => samples.reduce((sum, item) => sum + item[key], 0) / samples.length;
  const mh = mean('h'), mv = mean('v'), mx = mean('x'), my = mean('y');
  const sh = Math.sqrt(samples.reduce((s, p) => s + (p.h - mh) ** 2, 0) / samples.length);
  const sv = Math.sqrt(samples.reduce((s, p) => s + (p.v - mv) ** 2, 0) / samples.length);
  if (sh < 0.006 || sv < 0.003) return null;
  // 正则化的二维仿射拟合。横纵特征分别标准化，避免眼睑的细小纵向位移被忽略。
  let hh = 0.04 * samples.length, vv = hh, hv = 0, hx = 0, vx = 0, hy = 0, vy = 0;
  for (const p of samples) {
    const h = (p.h - mh) / sh, v = (p.v - mv) / sv;
    hh += h*h; vv += v*v; hv += h*v;
    hx += h*(p.x-mx); vx += v*(p.x-mx); hy += h*(p.y-my); vy += v*(p.y-my);
  }
  const det = hh*vv - hv*hv;
  if (det < 0.07 * hh * vv) return null;
  const a = (vv*hx - hv*vx) / det, b = (hh*vx - hv*hx) / det;
  const c = (vv*hy - hv*vy) / det, d = (hh*vy - hv*hy) / det;
  return point => {
    const h = (point.h-mh)/sh, v = (point.v-mv)/sv;
    return { x: mx+a*h+b*v, y: my+c*h+d*v };
  };
}

export function calibrate(samples) {
  if (samples.length < 9) return null;
  const predict = fit(samples);
  if (!predict) return null;
  // 每次留出一个从未参与本轮拟合的星点，拒绝常量、乱看或高度不稳定的校准。
  const errors = [];
  for (const [i, p] of samples.entries()) {
    const model = fit(samples.filter((_, j) => i !== j));
    if (!model) return null;
    const guess = model(p);
    errors.push(Math.hypot(p.x - guess.x, p.y - guess.y));
  }
  if (median(errors) > 0.235 || Math.max(...errors) > 0.53) return null;
  const base = summarizePoint(samples);
  return point => {
    const scaleRatio = point.scale / base.scale;
    if (scaleRatio < 0.76 || scaleRatio > 1.3 || Math.abs(point.turn - base.turn) > 0.18 ||
        Math.abs(point.headX - base.headX) > base.scale * 0.65 || Math.abs(point.headY - base.headY) > 0.19) return null;
    const guess = predict(point);
    if (guess.x < -0.5 || guess.x > 1.5 || guess.y < -0.5 || guess.y > 1.5) return null;
    return { x: clamp(guess.x), y: clamp(guess.y) };
  };
}

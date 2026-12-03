"use strict";

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const stages = ["features", "matching", "poses", "triangulation"];
let runtimePromise;

function loadRuntime() {
  runtimePromise ??= new Promise((resolve, reject) => {
    try {
      importScripts("./vendor/opencv-4.12.js");
      const runtime = self.cv;
      const ready = (cv) => resolve({ cv });
      if (runtime.Mat) ready(runtime);
      else runtime.then(ready, reject);
    } catch (error) {
      reject(error);
    }
  });
  return runtimePromise;
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function unit(a) {
  const length = Math.hypot(...a);
  return a.map((value) => value / length);
}

function transpose(matrix) {
  return [matrix[0], matrix[3], matrix[6], matrix[1], matrix[4], matrix[7], matrix[2], matrix[5], matrix[8]];
}

function transform(matrix, vector) {
  return [
    matrix[0] * vector[0] + matrix[1] * vector[1] + matrix[2] * vector[2],
    matrix[3] * vector[0] + matrix[4] * vector[1] + matrix[5] * vector[2],
    matrix[6] * vector[0] + matrix[7] * vector[1] + matrix[8] * vector[2],
  ];
}

function multiply(a, b) {
  const columns = transpose(b);
  return a.map((_, index) => {
    const row = 3 * Math.floor(index / 3);
    const col = 3 * (index % 3);
    return a[row] * columns[col] + a[row + 1] * columns[col + 1] + a[row + 2] * columns[col + 2];
  });
}

function quantile(values, fraction) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(fraction * (sorted.length - 1))];
}

function extractFeatures(cv, image, detector) {
  const rgba = cv.matFromArray(image.height, image.width, cv.CV_8UC4, image.data);
  const gray = new cv.Mat();
  const mask = new cv.Mat();
  const keypoints = new cv.KeyPointVector();
  const descriptors = new cv.Mat();
  try {
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    detector.detectAndCompute(gray, mask, keypoints, descriptors);
    const points = [];
    const size = Math.max(image.width, image.height);
    for (let index = 0; index < keypoints.size(); index += 1) {
      const { pt: { x, y }, response } = keypoints.get(index);
      const offset = (Math.round(y) * image.width + Math.round(x)) * 4;
      points.push({
        x,
        y,
        u: (x - (image.width - 1) / 2) / size,
        v: (y - (image.height - 1) / 2) / size,
        response,
        color: [image.data[offset], image.data[offset + 1], image.data[offset + 2]],
      });
    }
    return { width: image.width, height: image.height, size, points, descriptors, landmarks: new Map() };
  } catch (error) {
    descriptors.delete();
    throw error;
  } finally {
    rgba.delete();
    gray.delete();
    mask.delete();
    keypoints.delete();
  }
}

function summarizeFeatures(frame) {
  const limit = 120;
  const { width, height, points } = frame;
  const columns = Math.max(2, Math.min(24, Math.round(Math.sqrt(limit * width / height))));
  const rows = Math.max(2, Math.ceil(limit / columns));
  const bins = Array.from({ length: columns * rows }, () => []);
  for (const point of points) {
    if (!(point.x >= 0 && point.x < width && point.y >= 0 && point.y < height)) continue;
    const column = Math.floor(point.x / width * columns);
    const row = Math.floor(point.y / height * rows);
    bins[row * columns + column].push(point);
  }
  for (const bin of bins) bin.sort((a, b) => b.response - a.response);
  const keypoints = [];
  for (let depth = 0; keypoints.length < limit; depth += 1) {
    const layer = bins.flatMap((bin) => bin[depth] ?? []);
    if (!layer.length) break;
    layer.sort((a, b) => b.response - a.response);
    for (const { x, y } of layer.slice(0, limit - keypoints.length)) keypoints.push([x, y]);
  }
  return { width, height, count: points.length, keypoints };
}

function nearestNeighbors(cv, matcher, from, to) {
  const matches = new cv.DMatchVectorVector();
  try {
    matcher.knnMatch(from.descriptors, to.descriptors, matches, 2);
    const nearest = new Map();
    for (let index = 0; index < matches.size(); index += 1) {
      const neighbors = matches.get(index);
      if (neighbors.size() >= 2) {
        const first = neighbors.get(0);
        const second = neighbors.get(1);
        if (first.distance < 0.84 * second.distance && first.distance <= 175) {
          nearest.set(first.queryIdx, { index: first.trainIdx, distance: first.distance });
        }
      }
      neighbors.delete();
    }
    return nearest;
  } finally {
    matches.delete();
  }
}

function matchPair(cv, matcher, first, second) {
  if (first.points.length < 12 || second.points.length < 12) return [];
  const forward = nearestNeighbors(cv, matcher, first, second);
  const reverse = nearestNeighbors(cv, matcher, second, first);
  return Array.from(forward, ([a, { index: b, distance }]) => ({ a, b, distance }))
    .filter(({ a, b }) => reverse.get(b)?.index === a)
    .sort((left, right) => left.distance - right.distance);
}

function pairsFor(count) {
  const pairs = [];
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const separation = Math.min(j - i, i + count - j);
      if (count <= 10 || separation <= 4) pairs.push({ i, j, separation });
    }
  }
  return pairs;
}

function normalizer(rows, indices, offset) {
  let x = 0;
  let y = 0;
  for (const index of indices) {
    x += rows[index][offset];
    y += rows[index][offset + 1];
  }
  x /= indices.length;
  y /= indices.length;
  let distance = 0;
  for (const index of indices) {
    distance += Math.hypot(rows[index][offset] - x, rows[index][offset + 1] - y);
  }
  const scale = Math.SQRT2 * indices.length / Math.max(distance, 1e-9);
  return { x, y, scale, matrix: [scale, 0, -scale * x, 0, scale, -scale * y, 0, 0, 1] };
}

// Hartley-normalized eight-point fit. The symmetric eigensolver supplies
// the right singular vector for the smallest singular value of the design matrix.
function fitFundamental(cv, workspace, rows, indices) {
  const first = normalizer(rows, indices, 0);
  const second = normalizer(rows, indices, 2);
  const covariance = workspace.matrix.data64F;
  covariance.fill(0);
  for (const index of indices) {
    const coordinates = rows[index];
    const x = (coordinates[0] - first.x) * first.scale;
    const y = (coordinates[1] - first.y) * first.scale;
    const u = (coordinates[2] - second.x) * second.scale;
    const v = (coordinates[3] - second.y) * second.scale;
    const row = [u * x, u * y, u, v * x, v * y, v, x, y, 1];
    for (let j = 0; j < 9; j += 1) {
      for (let k = j; k < 9; k += 1) covariance[j * 9 + k] += row[j] * row[k];
    }
  }
  for (let j = 1; j < 9; j += 1) {
    for (let k = 0; k < j; k += 1) covariance[j * 9 + k] = covariance[k * 9 + j];
  }
  if (!cv.eigen(workspace.matrix, workspace.values, workspace.vectors)) return null;
  const fit = Array.from(workspace.vectors.data64F.subarray(72, 81));
  return multiply(multiply(transpose(second.matrix), fit), first.matrix);
}

function epipolarInliers(matrix, rows, thresholdSquared) {
  const inliers = [];
  for (let index = 0; index < rows.length; index += 1) {
    const [x, y, u, v] = rows[index];
    const l = matrix[0] * x + matrix[1] * y + matrix[2];
    const m = matrix[3] * x + matrix[4] * y + matrix[5];
    const n = matrix[6] * x + matrix[7] * y + matrix[8];
    const l2 = matrix[0] * u + matrix[3] * v + matrix[6];
    const m2 = matrix[1] * u + matrix[4] * v + matrix[7];
    const numerator = u * l + v * m + n;
    if (numerator * numerator < thresholdSquared * (l * l + m * m + l2 * l2 + m2 * m2)) {
      inliers.push(index);
    }
  }
  return inliers;
}

function estimateEpipolar(cv, first, second, pair) {
  const rows = pair.matches.map(({ a, b }) => {
    const p = first.points[a];
    const q = second.points[b];
    return [p.u, p.v, q.u, q.v];
  });
  const thresholdSquared = (2.2 / Math.min(first.size, second.size)) ** 2;
  const workspace = {
    matrix: new cv.Mat(9, 9, cv.CV_64F),
    values: new cv.Mat(),
    vectors: new cv.Mat(),
  };
  let best = [];
  let bestMatrix;
  let random = 0x75ab8d31 ^ (pair.i * 31 + pair.j);
  try {
    let maxIterations = 750;
    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
      const sample = new Set();
      while (sample.size < 8) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        sample.add(Math.floor(random / 4294967296 * rows.length));
      }
      const matrix = fitFundamental(cv, workspace, rows, Array.from(sample));
      if (!matrix) continue;
      const inliers = epipolarInliers(matrix, rows, thresholdSquared);
      if (inliers.length > best.length) {
        best = inliers;
        bestMatrix = matrix;
        const chance = (best.length / rows.length) ** 8;
        const needed = Math.log(0.002) / Math.log(1 - chance);
        maxIterations = Math.min(maxIterations, Math.max(52, Math.ceil(needed)));
      }
    }
    if (best.length < 16 || best.length < rows.length * 0.29) return null;
    for (let pass = 0; pass < 3; pass += 1) {
      const matrix = fitFundamental(cv, workspace, rows, best);
      if (!matrix) break;
      const inliers = epipolarInliers(matrix, rows, thresholdSquared);
      if (inliers.length < best.length) break;
      best = inliers;
      bestMatrix = matrix;
    }
    return { matrix: bestMatrix, matches: best.map((index) => pair.matches[index]) };
  } finally {
    workspace.matrix.delete();
    workspace.values.delete();
    workspace.vectors.delete();
  }
}

function camera(rotation, translation, focal, frame) {
  const inverseRotation = transpose(rotation);
  return {
    rotation,
    translation,
    inverseRotation,
    center: transform(inverseRotation, translation).map((value) => -value),
    focal,
    size: frame.size,
  };
}

function decomposeEssential(cv, fundamental, focal) {
  const matrix = fundamental.map((value, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return value * (row < 2 ? focal : 1) * (column < 2 ? focal : 1);
  });
  const symmetric = cv.matFromArray(3, 3, cv.CV_64F, multiply(transpose(matrix), matrix));
  const values = new cv.Mat();
  const vectors = new cv.Mat();
  try {
    if (!cv.eigen(symmetric, values, vectors)) return null;
    const singularRatio = Math.sqrt(values.data64F[1] / values.data64F[0]);
    if (!(singularRatio >= 0.55)) return null;
    const v1 = Array.from(vectors.data64F.subarray(0, 3));
    const v2 = Array.from(vectors.data64F.subarray(3, 6));
    const v3 = cross(v1, v2);
    const u1 = unit(transform(matrix, v1));
    const u2 = unit(transform(matrix, v2));
    const u3 = cross(u1, u2);
    const u = transpose([...u1, ...u2, ...u3]);
    const vTranspose = [...v1, ...v2, ...v3];
    const w = [0, -1, 0, 1, 0, 0, 0, 0, 1];
    const rotations = [w, transpose(w)].map((turn) => multiply(multiply(u, turn), vTranspose));
    return { rotations, translation: u3, singularRatio };
  } finally {
    symmetric.delete();
    values.delete();
    vectors.delete();
  }
}

function skew([x, y, z]) {
  return [0, -z, y, z, 0, -x, -y, x, 0];
}

function updateRotation(rotation, delta) {
  const angle = Math.hypot(...delta);
  if (angle < 1e-9) return rotation;
  const axisCross = skew(delta.map((value) => value / angle));
  const squared = multiply(axisCross, axisCross);
  const sine = Math.sin(angle);
  const versine = 1 - Math.cos(angle);
  const rotationDelta = identity.map((value, index) => value + sine * axisCross[index] + versine * squared[index]);
  return multiply(rotationDelta, rotation);
}

// Optimize the calibrated, five-parameter relative pose against Sampson error.
// A free eight-point fit alone need not correspond to rigid camera motion.
function refineRelativePose(cv, rotation, translation, focal, first, second, matches) {
  const coordinates = matches.map(({ a, b }) => [first.points[a], second.points[b]]);
  const size = Math.min(first.size, second.size);
  const residuals = (r, t) => {
    const fundamental = multiply(skew(t), r).map((value, index) =>
      value / (Math.floor(index / 3) < 2 ? focal : 1) / (index % 3 < 2 ? focal : 1));
    const inverse = transpose(fundamental);
    return coordinates.map(([a, b]) => {
      const line = transform(fundamental, [a.u, a.v, 1]);
      const counterpart = transform(inverse, [b.u, b.v, 1]);
      const numerator = b.u * line[0] + b.v * line[1] + line[2];
      return size * numerator / Math.max(1e-9, Math.hypot(line[0], line[1], counterpart[0], counterpart[1]));
    });
  };
  const score = (errors) => errors.reduce((sum, error) =>
    sum + 16 * (Math.sqrt(1 + (error / 4) ** 2) - 1), 0);
  const normal = new cv.Mat(5, 5, cv.CV_64F);
  const target = new cv.Mat(5, 1, cv.CV_64F);
  const update = new cv.Mat();
  try {
    let current = residuals(rotation, translation);
    for (let iteration = 0; iteration < 8; iteration += 1) {
      const axis = Math.abs(translation[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
      const u = unit(cross(translation, axis));
      const v = cross(translation, u);
      const translate = (a, b) => unit(translation.map((value, index) => value + a * u[index] + b * v[index]));
      const step = 1e-5;
      const columns = [
        residuals(updateRotation(rotation, [step, 0, 0]), translation),
        residuals(updateRotation(rotation, [0, step, 0]), translation),
        residuals(updateRotation(rotation, [0, 0, step]), translation),
        residuals(rotation, translate(step, 0)),
        residuals(rotation, translate(0, step)),
      ];
      const a = normal.data64F;
      const b = target.data64F;
      a.fill(0);
      b.fill(0);
      for (let row = 0; row < current.length; row += 1) {
        const error = current[row];
        const weight = 1 / Math.hypot(1, error / 4);
        const gradient = columns.map((column) => (column[row] - error) / step);
        for (let j = 0; j < 5; j += 1) {
          b[j] -= weight * gradient[j] * error;
          for (let k = 0; k < 5; k += 1) a[5 * j + k] += weight * gradient[j] * gradient[k];
        }
      }
      for (let index = 0; index < 5; index += 1) a[index * 6] += 0.1;
      if (!cv.solve(normal, target, update, cv.DECOMP_CHOLESKY)) break;
      const delta = Array.from(update.data64F);
      const magnitude = Math.hypot(...delta);
      if (!(magnitude > 1e-6)) break;
      let rate = Math.min(1, 0.28 / magnitude);
      let accepted = false;
      const currentError = score(current);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const changes = delta.map((value) => rate * value);
        const nextRotation = updateRotation(rotation, changes.slice(0, 3));
        const nextTranslation = translate(changes[3], changes[4]);
        const next = residuals(nextRotation, nextTranslation);
        if (score(next) < currentError) {
          rotation = nextRotation;
          translation = nextTranslation;
          current = next;
          accepted = true;
          break;
        }
        rate *= 0.5;
      }
      if (!accepted) break;
    }
    return { rotation, translation };
  } finally {
    normal.delete();
    target.delete();
    update.delete();
  }
}

function bearing(pose, point) {
  return transform(pose.inverseRotation, unit([point.u / pose.focal, point.v / pose.focal, 1]));
}

function reprojectionError(pose, point, xyz) {
  const [x, y, z] = transform(pose.rotation, xyz).map((value, axis) => value + pose.translation[axis]);
  if (z <= 1e-5) return Infinity;
  return pose.size * Math.hypot(x * pose.focal / z - point.u, y * pose.focal / z - point.v);
}

function intersect(first, second, point, other, maxError) {
  const rayA = bearing(first, point);
  const rayB = bearing(second, other);
  const cosine = dot(rayA, rayB);
  const denominator = 1 - cosine * cosine;
  if (denominator < 0.00015 || cosine < 0.25) return null;
  const delta = second.center.map((value, axis) => value - first.center[axis]);
  const projA = dot(delta, rayA);
  const projB = dot(delta, rayB);
  const depthA = (projA - cosine * projB) / denominator;
  const depthB = (cosine * projA - projB) / denominator;
  if (depthA <= 0 || depthB <= 0) return null;
  const xyz = first.center.map((value, axis) =>
    (value + depthA * rayA[axis] + second.center[axis] + depthB * rayB[axis]) / 2);
  const error = Math.max(reprojectionError(first, point, xyz), reprojectionError(second, other, xyz));
  return error <= maxError ? { xyz, error, parallax: Math.acos(Math.min(1, cosine)) } : null;
}

function chooseSeed(cv, frames, pairs, focalHint, progress) {
  const candidates = pairs
    .filter((pair) => pair.matches.length >= 20)
    .sort((a, b) => {
      const rank = (pair) => pair.matches.length * (pair.separation === 1 ? 0.90 : 1);
      return rank(b) - rank(a);
    })
    .slice(0, 14);
  let best;
  const focalLengths = focalHint ? [focalHint] : [0.78, 0.68, 0.90, 1.05, 0.58, 1.25];
  for (let index = 0; index < candidates.length; index += 1) {
    const pair = candidates[index];
    const first = frames[pair.i];
    const second = frames[pair.j];
    const epipolar = estimateEpipolar(cv, first, second, pair);
    progress("poses", 0.50 + (index + 1) / Math.max(1, candidates.length) * 0.14, "正在估计初始相机位置");
    if (!epipolar) continue;
    for (const focal of focalLengths) {
      const essential = decomposeEssential(cv, epipolar.matrix, focal);
      if (!essential) continue;
      const pose1 = camera(identity, [0, 0, 0], focal, first);
      const hypotheses = essential.rotations.flatMap((rotation) => {
        const signedPoses = [1, -1].map((sign) =>
          camera(rotation, essential.translation.map((value) => sign * value), focal, second));
        const plausible = epipolar.matches.some(({ a, b }) => signedPoses.some((pose) =>
          intersect(pose1, pose, first.points[a], second.points[b], 15)));
        if (!plausible) return [];
        const fit = refineRelativePose(cv, rotation, essential.translation, focal, first, second, epipolar.matches);
        return [1, -1].map((sign) => camera(fit.rotation, fit.translation.map((value) => sign * value), focal, second));
      });
      for (const pose2 of hypotheses) {
        const points = [];
        for (const match of epipolar.matches) {
          const candidate = intersect(pose1, pose2, first.points[match.a], second.points[match.b], 4.2);
          if (candidate) points.push({ ...candidate, match });
        }
        if (points.length < 16 || points.length / epipolar.matches.length < 0.28) continue;
        const parallax = quantile(points.map((p) => p.parallax), 0.5);
        if (parallax < 0.023) continue;
        const error = quantile(points.map((p) => p.error), 0.5);
        const focalPrior = Math.exp(-0.4 * Math.abs(Math.log(focal / 0.78)));
        const score = points.length * Math.min(1, parallax / 0.055) *
          essential.singularRatio * focalPrior / (1 + 0.08 * error);
        if (!best || score > best.score) {
          best = { pair, pose1, pose2, points, focal, score, epipolarInliers: epipolar.matches.length };
        }
      }
    }
  }
  return best;
}

function addObservation(landmark, frames, frameIndex, featureIndex) {
  landmark.observations.set(frameIndex, featureIndex);
  frames[frameIndex].landmarks.set(featureIndex, landmark);
}

function addLandmark(landmarks, frames, xyz, first, second, a, b) {
  const landmark = { xyz, observations: new Map(), id: landmarks.length };
  addObservation(landmark, frames, first, a);
  addObservation(landmark, frames, second, b);
  landmarks.push(landmark);
}

function collectCorrespondences(frames, poses, pairs, index) {
  const proposals = [];
  for (const pair of pairs) {
    const forward = pair.i === index;
    if (!forward && pair.j !== index) continue;
    const anchor = forward ? pair.j : pair.i;
    if (!poses[anchor]) continue;
    for (const { a, b, distance } of pair.matches) {
      const landmark = frames[anchor].landmarks.get(forward ? b : a);
      if (landmark) proposals.push({ landmark, feature: forward ? a : b, distance });
    }
  }
  proposals.sort((a, b) => a.distance - b.distance);
  const features = new Set();
  const landmarks = new Set();
  return proposals.filter(({ landmark, feature }) => {
    if (features.has(feature) || landmarks.has(landmark.id)) return false;
    features.add(feature);
    landmarks.add(landmark.id);
    return true;
  });
}

function solveCamera(cv, frame, correspondences, focal) {
  const points = correspondences.flatMap(({ feature }) => {
    const { x, y } = frame.points[feature];
    return [x, y];
  });
  const world = correspondences.flatMap(({ landmark }) => landmark.xyz);
  const f = focal * frame.size;
  const intrinsics = cv.matFromArray(3, 3, cv.CV_64F, [
    f, 0, (frame.width - 1) / 2, 0, f, (frame.height - 1) / 2, 0, 0, 1,
  ]);
  const imagePoints = cv.matFromArray(points.length / 2, 1, cv.CV_32FC2, points);
  const objectPoints = cv.matFromArray(world.length / 3, 1, cv.CV_32FC3, world);
  const distortion = new cv.Mat();
  const rvec = new cv.Mat();
  const tvec = new cv.Mat();
  const inliers = new cv.Mat();
  const rotation = new cv.Mat();
  try {
    const found = cv.solvePnPRansac(
      objectPoints, imagePoints, intrinsics, distortion, rvec, tvec,
      false, 450, 4.8, 0.996, inliers, cv.SOLVEPNP_EPNP,
    );
    if (!found || inliers.rows < Math.max(12, correspondences.length * 0.28)) return null;
    cv.Rodrigues(rvec, rotation);
    const pose = camera(Array.from(rotation.data64F), Array.from(tvec.data64F), focal, frame);
    const consistent = correspondences.filter(({ landmark, feature }) =>
      reprojectionError(pose, frame.points[feature], landmark.xyz) < 5.4);
    return consistent.length >= 12 ? { pose, consistent, ransacInliers: inliers.rows } : null;
  } finally {
    intrinsics.delete();
    imagePoints.delete();
    objectPoints.delete();
    distortion.delete();
    rvec.delete();
    tvec.delete();
    inliers.delete();
    rotation.delete();
  }
}

function densifyFromFrame(pairs, frames, poses, landmarks, index) {
  const pendingPairs = pairs
    .filter((pair) => (pair.i === index && poses[pair.j]) || (pair.j === index && poses[pair.i]))
    .sort((a, b) => b.matches.length - a.matches.length);
  for (const { i, j, matches } of pendingPairs) {
    const first = frames[i];
    const second = frames[j];
    for (const { a, b } of matches) {
      const from = first.landmarks.get(a);
      const to = second.landmarks.get(b);
      if (from && !to && !from.observations.has(j) &&
          reprojectionError(poses[j], second.points[b], from.xyz) < 3.8) {
        addObservation(from, frames, j, b);
      } else if (to && !from && !to.observations.has(i) &&
          reprojectionError(poses[i], first.points[a], to.xyz) < 3.8) {
        addObservation(to, frames, i, a);
      } else if (!from && !to) {
        const point = intersect(poses[i], poses[j], first.points[a], second.points[b], 3.5);
        if (point) addLandmark(landmarks, frames, point.xyz, i, j, a, b);
      }
    }
  }
}

function refineLandmark(cv, landmark, frames, poses) {
  if (landmark.observations.size < 3) return landmark.xyz;
  const observations = Array.from(landmark.observations, ([index, feature]) =>
    ({ pose: poses[index], point: frames[index].points[feature] }));
  const system = Array(9).fill(0);
  const target = Array(3).fill(0);
  for (const { pose, point } of observations) {
    const direction = bearing(pose, point);
    const projection = identity.map((value, index) =>
      value - direction[Math.floor(index / 3)] * direction[index % 3]);
    const projectedCenter = transform(projection, pose.center);
    projection.forEach((value, index) => { system[index] += value; });
    projectedCenter.forEach((value, index) => { target[index] += value; });
  }
  const a = cv.matFromArray(3, 3, cv.CV_64F, system);
  const b = cv.matFromArray(3, 1, cv.CV_64F, target);
  const x = new cv.Mat();
  try {
    if (!cv.solve(a, b, x, cv.DECOMP_SVD)) return landmark.xyz;
    const refined = Array.from(x.data64F);
    const error = (xyz) => observations.reduce((sum, { pose, point }) =>
      sum + Math.min(10, reprojectionError(pose, point, xyz)) ** 2, 0);
    return error(refined) < error(landmark.xyz) ? refined : landmark.xyz;
  } finally {
    a.delete();
    b.delete();
    x.delete();
  }
}

function buildResult(cv, frames, poses, landmarks, seed, diagnostics) {
  let multiViewTracks = 0;
  let refinedTracks = 0;
  const candidates = landmarks.map((landmark) => {
    const xyz = refineLandmark(cv, landmark, frames, poses);
    if (landmark.observations.size >= 3) multiViewTracks += 1;
    if (xyz !== landmark.xyz) refinedTracks += 1;
    const [frame, feature] = landmark.observations.entries().next().value;
    const [r, g, b] = frames[frame].points[feature].color;
    return { x: xyz[0], y: xyz[1], z: xyz[2], r, g, b };
  }).filter(({ x, y, z }) => Number.isFinite(x + y + z));
  const center = ["x", "y", "z"].map((axis) => quantile(candidates.map((point) => point[axis]), 0.5));
  const distances = candidates.map(({ x, y, z }) => Math.hypot(x - center[0], y - center[1], z - center[2]));
  const limit = Math.max(0.2, quantile(distances, 0.90) * 2.8);
  const points = candidates.filter((_, index) => distances[index] <= limit);
  const cameras = poses.flatMap((pose, index) => pose ? [{
    index, x: pose.center[0], y: pose.center[1], z: pose.center[2], rotation: pose.rotation,
  }] : []);
  const { i, j } = seed.pair;
  const step = Math.max(1, Math.ceil(seed.points.length / 36));
  const previewMatches = seed.points.filter((_, index) => index % step === 0).map(({ match }) => {
    const a = frames[i].points[match.a];
    const b = frames[j].points[match.b];
    return [a.x, a.y, b.x, b.y];
  });
  return {
    type: "result",
    points,
    cameras,
    stats: {
      images: frames.length,
      registered: cameras.length,
      points: points.length,
      features: frames.reduce((sum, frame) => sum + frame.points.length, 0),
      matches: seed.points.length,
      focalFactor: seed.focal,
    },
    matchPreview: { indices: [i, j], matches: previewMatches },
    diagnostics: {
      ...diagnostics,
      triangulation: {
        initial: seed.points.length,
        candidates: landmarks.length,
        points: points.length,
        rejected: landmarks.length - points.length,
        registered: cameras.length,
        multiViewTracks,
        refinedTracks,
      },
    },
  };
}

function reconstruct(cv, images, options, progress, trace = () => {}) {
  if (images.length < 2) throw new Error("请先添加两张从不同位置拍摄的照片。");
  const frames = [];
  const diagnostics = { features: [], matching: [], poses: [] };
  const record = (stage, entry) => {
    diagnostics[stage].push(entry);
    trace(stage, entry);
  };
  const detector = new cv.AKAZE();
  detector.setThreshold(0.00045);
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  try {
    images.forEach((image, index) => {
      const frame = extractFeatures(cv, image, detector);
      frames.push(frame);
      record("features", { imageIndex: index, ...summarizeFeatures(frame) });
      progress("features", (index + 1) / images.length * 0.24, `正在提取照片特征 ${index + 1} / ${images.length}`);
    });
    const pairs = pairsFor(frames.length);
    pairs.forEach((pair, index) => {
      pair.matches = matchPair(cv, matcher, frames[pair.i], frames[pair.j]);
      record("matching", { leftIndex: pair.i, rightIndex: pair.j, count: pair.matches.length });
      progress("matching", 0.24 + (index + 1) / pairs.length * 0.26, `正在匹配照片 ${index + 1} / ${pairs.length}`);
    });
    const usefulPairs = pairs.filter((pair) => pair.matches.length >= 12);
    const focal = Number(options.focal);
    const seed = chooseSeed(cv, frames, usefulPairs, focal > 0 && Number.isFinite(focal) ? focal : 0, progress);
    if (!seed) throw new Error("有效匹配或拍摄视差不足。请选有纹理的静止物体，沿弧线平移手机，并补拍几张重叠的清晰照片。");
    const poses = frames.map(() => null);
    poses[seed.pair.i] = seed.pose1;
    poses[seed.pair.j] = seed.pose2;
    record("poses", {
      kind: "seed",
      indices: [seed.pair.i, seed.pair.j],
      matches: seed.pair.matches.length,
      epipolarInliers: seed.epipolarInliers,
      inliers: seed.points.length,
      focalFactor: seed.focal,
    });
    const landmarks = [];
    for (const { xyz, match } of seed.points) {
      addLandmark(landmarks, frames, xyz, seed.pair.i, seed.pair.j, match.a, match.b);
    }
    for (let registered = 2; registered < frames.length; registered += 1) {
      const candidates = poses.flatMap((pose, index) =>
        pose ? [] : [{ index, observations: collectCorrespondences(frames, poses, usefulPairs, index) }]);
      candidates.sort((a, b) => b.observations.length - a.observations.length);
      let added = false;
      for (const { index, observations } of candidates) {
        if (observations.length < 12) break;
        const solved = solveCamera(cv, frames[index], observations, seed.focal);
        if (!solved) continue;
        poses[index] = solved.pose;
        for (const { landmark, feature } of solved.consistent) addObservation(landmark, frames, index, feature);
        densifyFromFrame(usefulPairs, frames, poses, landmarks, index);
        record("poses", {
          kind: "registered",
          imageIndex: index,
          order: registered + 1,
          correspondences: observations.length,
          ransacInliers: solved.ransacInliers,
          inliers: solved.consistent.length,
        });
        progress("poses", 0.64 + (registered + 1) / frames.length * 0.22,
          `已定位 ${registered + 1} / ${frames.length} 张照片`);
        added = true;
        break;
      }
      if (!added) break;
    }
    progress("triangulation", 0.91, "正在生成彩色三维点云");
    const result = buildResult(cv, frames, poses, landmarks, seed, diagnostics);
    trace("triangulation", result.diagnostics.triangulation);
    progress("triangulation", 1, "三维点云已生成");
    return result;
  } finally {
    frames.forEach((frame) => frame.descriptors.delete());
    detector.delete();
    matcher.delete();
  }
}

self.addEventListener("message", async ({ data }) => {
  if (data?.type !== "reconstruct") return;
  const progress = (stage, ratio, message) => {
    if (stages.includes(stage)) self.postMessage({ type: "progress", stage, ratio, message });
  };
  const trace = (stage, entry) => self.postMessage({ type: "trace", stage, entry });
  try {
    progress("features", 0, "正在加载浏览器计算引擎");
    const { cv } = await loadRuntime();
    self.postMessage(reconstruct(cv, data.images, data.options ?? {}, progress, trace));
  } catch (error) {
    console.error(error);
    const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
      ? error.message
      : "重建计算中断。请尝试减少照片数量，或刷新页面后重新运行。";
    self.postMessage({ type: "error", message });
  }
});

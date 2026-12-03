'use strict';

const minimumPhotos = 3;
const maximumPhotos = 16;
const workingEdge = 900;
const photos = [];
const get = (id) => document.getElementById(id);
const captureZone = get('capture-zone');
const fileInput = get('photo-files');
const nativeCamera = get('native-camera');
const cameraDialog = get('camera-dialog');
const video = get('camera-video');
const takePhoto = get('take-photo');
const runButton = get('reconstruct');
const sampleButton = get('load-sample');
const caseButton = get('run-sample-case');
const resultPanel = get('result-panel');
const viewer = new CloudViewer(get('point-canvas'));

let loadingPhotos = false;
let cameraStream = null;
let cameraRequest = 0;
let takingPhoto = false;
let sample = null;
let nextPhotoId = 1;
let currentRun = null;
let currentResult = null;

function setMessage(message, kind = '') {
  const element = get('capture-message');
  element.textContent = message;
  element.dataset.kind = kind;
}

function setScene(label, state = '') {
  get('scene-state').dataset.state = state;
  get('scene-state-label').textContent = label;
}

function resetScene() {
  currentResult = null;
  viewer.clear();
  get('viewer-empty').hidden = false;
  get('viewer-controls').hidden = true;
  get('progress-overlay').hidden = true;
  get('result-detail').hidden = true;
  get('point-count').textContent = '—';
  get('camera-count').textContent = '—';
  get('show-cameras').disabled = true;
  get('download-ply').disabled = true;
  get('empty-title').textContent = '等待重建';
  get('empty-copy').textContent = '添加照片后开始实验，点云将在这里显示';
  setScene(photos.length >= minimumPhotos ? '可以重建' : '等待照片');
}

function refreshControls() {
  const busy = Boolean(currentRun) || loadingPhotos;
  const full = photos.length >= maximumPhotos;
  get('photo-count').textContent = `${photos.length} 张`;
  get('open-camera').disabled = busy || full;
  get('open-files').disabled = busy || full;
  get('clear-photos').disabled = busy;
  get('cancel-run').hidden = !currentRun;
  runButton.hidden = Boolean(currentRun);
  runButton.disabled = busy || photos.length < minimumPhotos;
  sampleButton.disabled = busy || !sample;
  caseButton.disabled = busy || !sample;
  for (const button of get('photo-list').querySelectorAll('button')) button.disabled = busy;
  takePhoto.disabled = !video.videoWidth || !cameraStream || takingPhoto || full;
}

function refreshPhotos() {
  const list = get('photo-list');
  list.replaceChildren();
  get('image-section').hidden = photos.length === 0;
  get('sample-attribution').hidden = !photos.some((photo) => photo.sample);
  photos.forEach((photo, index) => {
    const item = document.createElement('li');
    const image = new Image();
    image.src = photo.thumbnail;
    image.alt = `视角 ${index + 1}`;
    image.title = photo.name;
    const number = document.createElement('span');
    number.className = 'photo-number';
    number.textContent = String(index + 1).padStart(2, '0');
    number.setAttribute('aria-hidden', 'true');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-photo';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `移除视角 ${index + 1}`);
    remove.addEventListener('click', () => {
      if (currentRun || loadingPhotos) return;
      const position = photos.findIndex(({ id }) => id === photo.id);
      if (position < 0) return;
      URL.revokeObjectURL(photos[position].thumbnail);
      photos.splice(position, 1);
      photosChanged();
      const buttons = list.querySelectorAll('button');
      (buttons[Math.min(position, buttons.length - 1)] ?? get('open-camera')).focus();
    });
    item.append(image, number, remove);
    list.append(item);
  });
  refreshControls();
}

function readyMessage() {
  if (!photos.length) return `至少添加 ${minimumPhotos} 张照片。照片仅在当前设备处理。`;
  if (photos.length < minimumPhotos) return `再拍 ${minimumPhotos - photos.length} 张相邻视角即可开始。`;
  if (photos.length >= maximumPhotos) return `已达 ${maximumPhotos} 张上限，可以开始重建。`;
  return `已添加 ${photos.length} 张，可以开始重建。`;
}

function photosChanged(message) {
  resetScene();
  refreshPhotos();
  setMessage(message ?? readyMessage());
}

async function withDecodedImage(blob, callback) {
  let image;
  if ('createImageBitmap' in window) {
    try {
      image = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      // Some browser decoders support more formats through an image element.
    }
  }
  if (image) {
    try {
      return await callback(image, image.width, image.height);
    } finally {
      image.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    return await callback(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function resizeImage(image, width, height, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!context) throw new Error('无法读取照片像素。');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法保存照片。')), 'image/jpeg', quality);
  });
}

async function makePhoto(blob, name, isSample = false) {
  const { thumbnail, working } = await withDecodedImage(blob, async (image, width, height) => {
    if (Math.min(width, height) < 96) throw new Error('照片尺寸太小。');
    const small = resizeImage(image, width, height, 260);
    const scaled = resizeImage(image, width, height, workingEdge);
    const thumbnail = await toJpeg(small.canvas, .85);
    return { thumbnail, working: await toJpeg(scaled.canvas, .95) };
  });
  return { id: nextPhotoId++, name, thumbnail: URL.createObjectURL(thumbnail), blob: working, sample: isSample };
}

async function addFiles(files) {
  if (currentRun || loadingPhotos || !files.length) return;
  const remaining = maximumPhotos - photos.length;
  if (!remaining) return;
  loadingPhotos = true;
  refreshControls();
  setMessage('正在读取照片…');
  let failed = 0;
  let added = 0;
  for (const file of files.slice(0, remaining)) {
    try {
      photos.push(await makePhoto(file, file.name || `照片 ${photos.length + 1}`));
      added++;
    } catch {
      failed++;
    }
  }
  loadingPhotos = false;
  if (added) photosChanged();
  else refreshControls();
  if (failed) setMessage(`${failed} 张照片无法读取。请使用清晰的 JPG、PNG 或手机相机重新拍摄。`, 'error');
  else if (files.length > remaining) setMessage(`本次仅添加前 ${remaining} 张。每次实验最多 ${maximumPhotos} 张。`);
}

async function prepareSample() {
  try {
    const response = await fetch('./sample/manifest.json');
    if (!response.ok) throw new Error();
    const manifest = await response.json();
    if (!Array.isArray(manifest.images) || manifest.images.length < minimumPhotos) throw new Error();
    sample = manifest;
    const cover = get('sample-cover');
    cover.src = sample.images[0].src;
    cover.onload = () => { cover.hidden = false; };
    get('sample-description').textContent = `${sample.title} · ${sample.images.length} 张`;
    get('sample-source').textContent = sample.source || sample.title;
    get('sample-source').href = sample.sourceUrl;
    get('sample-credit').textContent = sample.credit ? ` · ${sample.credit}` : '';
  } catch {
    get('sample-description').textContent = '示例暂不可用';
    setCaseStatus('示例照片暂时无法加载，刷新页面后可重试。');
  }
  refreshControls();
}

async function loadSample() {
  if (!sample || loadingPhotos || currentRun) return false;
  if (photos.length) {
    const isSample = photos.every((photo) => photo.sample);
    setMessage(isSample ? '已加载实拍示例，可以开始重建。' : '请先清空当前照片，再加载实拍示例。');
    return isSample;
  }
  loadingPhotos = true;
  refreshControls();
  setMessage('正在加载实拍示例…');
  const loaded = [];
  try {
    for (const item of sample.images.slice(0, maximumPhotos)) {
      const response = await fetch(item.src);
      if (!response.ok) throw new Error();
      loaded.push(await makePhoto(await response.blob(), item.name || `示例 ${loaded.length + 1}`, true));
    }
    photos.push(...loaded);
    photosChanged(`已加载 ${photos.length} 张实拍示例，点击开始重建。`);
    return true;
  } catch {
    loaded.forEach((item) => URL.revokeObjectURL(item.thumbnail));
    setMessage('示例下载失败，请重试，或用自己的照片开始。', 'error');
    return false;
  } finally {
    loadingPhotos = false;
    refreshControls();
  }
}

function setCaseStatus(message) {
  const status = get('case-status');
  status.textContent = message;
  status.hidden = !message;
}

async function runSampleCase() {
  if (photos.length && (photos.length !== sample.images.length || photos.some((photo) => !photo.sample))) {
    setCaseStatus('实验区已有一组照片。请完成当前实验，或清空后再次运行示例。');
    return;
  }
  setCaseStatus('正在准备示例照片…');
  if (!await loadSample()) {
    setCaseStatus('示例下载失败，请重试。');
    return;
  }
  setCaseStatus('');
  if (!matchMedia('(max-width: 690px)').matches) resultPanel.scrollIntoView({ block: 'start' });
  await reconstruct();
}

function stopCamera() {
  cameraRequest++;
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  video.srcObject = null;
  refreshControls();
}

async function openCamera() {
  if (cameraDialog.open || currentRun || loadingPhotos || photos.length >= maximumPhotos) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof cameraDialog.showModal !== 'function') {
    nativeCamera.click();
    return;
  }
  const request = ++cameraRequest;
  get('camera-status').textContent = '正在启动相机…';
  cameraDialog.showModal();
  refreshControls();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } },
    });
    if (request !== cameraRequest || !cameraDialog.open) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    cameraStream = stream;
    video.srcObject = stream;
    await video.play();
    if (request !== cameraRequest || !cameraDialog.open) return;
    get('camera-status').textContent = `已添加 ${photos.length} 张。每拍一张就横移一小步。`;
    refreshControls();
  } catch {
    if (request !== cameraRequest || !cameraDialog.open) return;
    stopCamera();
    get('camera-status').textContent = '浏览器相机未开启。可点「系统相机」，或关闭后导入照片。';
  }
}

async function capturePhoto() {
  if (takePhoto.disabled) return;
  const request = cameraRequest;
  takingPhoto = true;
  refreshControls();
  try {
    const { canvas } = resizeImage(video, video.videoWidth, video.videoHeight, workingEdge);
    const photo = await makePhoto(await toJpeg(canvas, .96), `实拍 ${photos.length + 1}`);
    if (request !== cameraRequest || !cameraDialog.open) {
      URL.revokeObjectURL(photo.thumbnail);
      return;
    }
    photos.push(photo);
    photosChanged();
    get('camera-status').textContent = photos.length >= maximumPhotos
      ? `已添加 ${photos.length} 张。点「完成」开始重建。`
      : `已添加 ${photos.length} 张。横移一小步再拍，保持画面重叠。`;
  } catch {
    get('camera-status').textContent = '照片未保存，请重新拍摄。';
  } finally {
    takingPhoto = false;
    refreshControls();
  }
}

function setProgress(label, percent, detail) {
  get('progress-stage').textContent = label;
  get('progress-number').textContent = `${percent}%`;
  get('progress-meter').value = percent;
  const progressDetail = get('progress-detail');
  if (progressDetail.textContent !== detail) progressDetail.textContent = detail;
}

function finishRun(run) {
  if (currentRun !== run) return false;
  run.worker?.terminate();
  currentRun = null;
  get('progress-overlay').hidden = true;
  refreshControls();
  return true;
}

function showError(run, message) {
  if (!finishRun(run)) return;
  setScene('需要调整', 'error');
  get('viewer-empty').hidden = false;
  get('empty-title').textContent = '暂时无法重建';
  get('empty-copy').textContent = '补拍重叠更多、清晰且有位移的照片后重试';
  setMessage(message, 'error');
}

function showResult(run, result) {
  if (!result.points?.length || result.cameras?.length < 2) {
    showError(run, '匹配点不足，试着在相邻位置补拍几张清晰照片。');
    return;
  }
  if (!finishRun(run)) return;
  currentResult = result;
  viewer.setResult(result);
  viewer.setCamerasVisible(get('show-cameras').checked);
  get('viewer-empty').hidden = true;
  get('viewer-controls').hidden = false;
  get('show-cameras').disabled = false;
  get('download-ply').disabled = false;
  get('point-count').textContent = result.points.length.toLocaleString('zh-CN');
  get('camera-count').textContent = `${result.cameras.length}/${photos.length}`;
  const detail = get('result-detail');
  detail.hidden = false;
  const partial = result.cameras.length < photos.length;
  detail.textContent = partial
    ? '部分照片未定位。可补拍相邻视角后重试。拖动旋转，双指缩放。'
    : '拖动旋转，滚轮或双指缩放。蓝色标记为相机位置。';
  setScene(partial ? '部分完成' : '重建完成', 'done');
  setMessage(`重建完成，已定位 ${result.cameras.length} 张照片。`);
  if (matchMedia('(max-width: 690px)').matches) resultPanel.scrollIntoView({ block: 'start' });
}

function onWorkerMessage(run, { data }) {
  if (currentRun !== run) return;
  if (data.type === 'result') {
    showResult(run, data);
    return;
  }
  if (data.type === 'error') {
    showError(run, data.message || '重建失败，请调整照片后重试。');
    return;
  }
  if (data.type !== 'progress') return;
  const stages = {
    features: ['提取特征', 9, 36, '在每张照片中寻找可重复识别的角点与纹理'],
    matching: ['匹配照片', 36, 68, '建立不同视角之间的二维对应关系'],
    poses: ['估计相机位置', 68, 91, '根据匹配点推断拍摄视角'],
    triangulation: ['三角测量', 91, 99, '计算稀疏点的三维坐标'],
  };
  const [label, start, end, description] = stages[data.stage] ?? stages.poses;
  const ratio = Math.max(0, Math.min(1, Number(data.ratio) || 0));
  const percent = Math.max(get('progress-meter').value, Math.round(start + (end - start) * ratio));
  setProgress(label, percent, description);
}

async function reconstruct() {
  if (currentRun || loadingPhotos || photos.length < minimumPhotos) return;
  resetScene();
  const run = { worker: null };
  currentRun = run;
  refreshControls();
  get('viewer-empty').hidden = true;
  get('progress-overlay').hidden = false;
  setScene('重建中', 'busy');
  setProgress('准备照片', 0, '正在读取照片');
  setMessage('照片正在当前设备处理。请保持此页面打开。');
  if (matchMedia('(max-width: 690px)').matches) resultPanel.scrollIntoView({ block: 'start' });
  try {
    const images = [];
    for (const photo of photos) {
      const image = await withDecodedImage(photo.blob, (source, width, height) => {
        const { context } = resizeImage(source, width, height, workingEdge);
        return { width, height, name: photo.name, data: context.getImageData(0, 0, width, height).data };
      });
      if (currentRun !== run) return;
      images.push(image);
      setProgress('准备照片', Math.round(8 * images.length / photos.length), `已读取 ${images.length}/${photos.length} 张`);
    }
    const worker = new Worker('./sfm-worker.js');
    run.worker = worker;
    worker.addEventListener('message', (event) => onWorkerMessage(run, event));
    worker.addEventListener('error', () => showError(run, '浏览器未能运行重建模块。请刷新页面后重试。'));
    worker.addEventListener('messageerror', () => showError(run, '重建结果无法读取，请重试。'));
    const options = photos.every((photo) => photo.sample) ? { focal: sample.focalRatio } : {};
    worker.postMessage({ type: 'reconstruct', images, options }, images.map((image) => image.data.buffer));
  } catch {
    showError(run, '无法读取照片或启动重建。请重试，或减少照片数量。');
  }
}

function exportPly() {
  if (!currentResult) return;
  const { points } = currentResult;
  const header = ['ply', 'format ascii 1.0', 'comment SfM classroom reconstruction (relative scale)',
    `element vertex ${points.length}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue', 'end_header'];
  const vertices = points.map(({ x, y, z, r, g, b }) => `${x} ${y} ${z} ${Math.round(r)} ${Math.round(g)} ${Math.round(b)}`);
  const url = URL.createObjectURL(new Blob([[...header, ...vertices, ''].join('\n')], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sfm-point-cloud.ply';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

get('open-camera').addEventListener('click', openCamera);
get('open-files').addEventListener('click', () => fileInput.click());
for (const input of [fileInput, nativeCamera]) {
  input.addEventListener('change', () => {
    const files = Array.from(input.files);
    input.value = '';
    addFiles(files);
  });
}
captureZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (!currentRun && !loadingPhotos) captureZone.classList.add('is-dragging');
});
captureZone.addEventListener('dragleave', (event) => {
  if (!captureZone.contains(event.relatedTarget)) captureZone.classList.remove('is-dragging');
});
captureZone.addEventListener('drop', (event) => {
  event.preventDefault();
  captureZone.classList.remove('is-dragging');
  addFiles(Array.from(event.dataTransfer.files));
});
get('clear-photos').addEventListener('click', () => {
  photos.splice(0).forEach((photo) => URL.revokeObjectURL(photo.thumbnail));
  photosChanged();
  get('open-camera').focus();
});
sampleButton.addEventListener('click', loadSample);
caseButton.addEventListener('click', runSampleCase);
for (const id of ['close-camera', 'done-camera']) get(id).addEventListener('click', () => cameraDialog.close());
get('use-native-camera').addEventListener('click', () => {
  cameraDialog.close();
  if (photos.length < maximumPhotos) nativeCamera.click();
});
cameraDialog.addEventListener('close', stopCamera);
window.addEventListener('pagehide', () => {
  if (cameraDialog.open) cameraDialog.close();
  stopCamera();
});
takePhoto.addEventListener('click', capturePhoto);
video.addEventListener('loadeddata', refreshControls);
runButton.addEventListener('click', reconstruct);
get('cancel-run').addEventListener('click', () => {
  if (!currentRun) return;
  finishRun(currentRun);
  resetScene();
  setMessage('已停止重建。照片仍可用于再次运行。');
  runButton.focus();
});
get('zoom-in').addEventListener('click', () => viewer.zoom(1.25));
get('zoom-out').addEventListener('click', () => viewer.zoom(.8));
get('reset-view').addEventListener('click', () => viewer.reset());
get('show-cameras').addEventListener('change', (event) => viewer.setCamerasVisible(event.target.checked));
get('download-ply').addEventListener('click', exportPly);

resetScene();
refreshControls();
prepareSample();

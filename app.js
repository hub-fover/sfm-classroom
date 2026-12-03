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
const matchDialog = get('match-dialog');
const featureDialog = get('feature-dialog');
const viewer = new CloudViewer(get('point-canvas'));
const processReport = new SfMProcessReport(get('process'), {
  onFeature: inspectFeatures,
  onMatches: inspectMatches,
  onDownload: (data) => {
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'sfm-processing-report.json');
  },
});
const capturePlan = new CapturePlan(get('capture-plan-canvas'));
const caseTabs = Array.from(document.querySelectorAll('.case-tabs [role="tab"]'));
const caseSources = {
  bowl: './sample/manifest.json?v=5',
  rock: './sample/second/manifest.json?v=5',
};
const caseCatalog = new Map();
const numberFormat = new Intl.NumberFormat('zh-CN');
const captureModeNotes = {
  orbit: '手机沿弧线横移，同时一直对准物体。近处和远处的纹理在照片里的相对位置会变化，产生可用于估计深度的视差。',
  turn: '手机大致停在同一个位置，只改变镜头朝向。画面虽然变了，观测位置几乎相同，缺少稳定推算深度所需的视差。',
};

let loadingPhotos = false;
let cameraStream = null;
let cameraRequest = 0;
let takingPhoto = false;
const requestedCase = new URLSearchParams(location.search).get('case');
let selectedCase = Object.hasOwn(caseSources, requestedCase) ? requestedCase : 'bowl';
let nextPhotoId = 1;
let currentRun = null;
let currentResult = null;
let surfaceResult = null;
let matchRequest = 0;
let featureRequest = 0;

function setMessage(message, kind = '') {
  const element = get('capture-message');
  element.textContent = message;
  element.dataset.kind = kind;
}

function setScene(label, state = '') {
  get('scene-state').dataset.state = state;
  get('scene-state-label').textContent = label;
}

function resetScene(keepProcess = false) {
  currentResult = null;
  surfaceResult = null;
  viewer.clear();
  if (!keepProcess) processReport.reset();
  updateViewSwitch('points');
  setRenderStatus('');
  get('view-surface').disabled = true;
  get('viewer-empty').hidden = false;
  get('viewer-controls').hidden = true;
  get('progress-overlay').hidden = true;
  get('result-detail').hidden = true;
  get('result-analysis').hidden = true;
  get('point-count').textContent = '—';
  get('camera-count').textContent = '—';
  get('show-cameras').disabled = true;
  get('download-ply').disabled = true;
  get('empty-title').textContent = '等待重建';
  get('empty-copy').textContent = '添加照片后开始重建，查看点云和纹理渲染';
  setScene(photos.length >= minimumPhotos ? '可以重建' : '等待照片');
}

function refreshControls() {
  const busy = Boolean(currentRun) || loadingPhotos;
  const full = photos.length >= maximumPhotos;
  const sampleReady = caseCatalog.has(selectedCase);
  get('photo-count').textContent = `${photos.length} 张`;
  get('open-camera').disabled = busy || full;
  get('open-files').disabled = busy || full;
  get('clear-photos').disabled = busy;
  get('cancel-run').hidden = !currentRun;
  runButton.hidden = Boolean(currentRun);
  runButton.disabled = busy || photos.length < minimumPhotos;
  sampleButton.disabled = busy || !sampleReady;
  caseButton.disabled = busy || !sampleReady;
  for (const tab of caseTabs) tab.disabled = loadingPhotos || !caseCatalog.has(tab.dataset.case);
  for (const button of get('photo-list').querySelectorAll('button')) button.disabled = busy;
  takePhoto.disabled = !video.videoWidth || !cameraStream || takingPhoto || full;
}

function refreshPhotos() {
  const list = get('photo-list');
  list.replaceChildren();
  get('image-section').hidden = photos.length === 0;
  const sourcePhoto = photos.find((photo) => photo.sampleId);
  const source = caseCatalog.get(sourcePhoto?.sampleId);
  get('sample-attribution').hidden = !source;
  if (source) {
    get('sample-source').textContent = source.source || source.title;
    get('sample-source').href = source.sourceUrl;
    get('sample-credit').textContent = source.credit ? ` · ${source.credit}` : '';
  }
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

async function makePhoto(blob, name, sampleId = null) {
  const { thumbnail, working } = await withDecodedImage(blob, async (image, width, height) => {
    if (Math.min(width, height) < 96) throw new Error('照片尺寸太小。');
    const small = resizeImage(image, width, height, 260);
    const scaled = resizeImage(image, width, height, workingEdge);
    const thumbnail = await toJpeg(small.canvas, .85);
    return { thumbnail, working: await toJpeg(scaled.canvas, .95) };
  });
  return { id: nextPhotoId++, name, thumbnail: URL.createObjectURL(thumbnail), blob: working, sampleId };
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

function createCasePhoto(image, index, showLabel) {
  const link = document.createElement('a');
  link.href = image.src;
  link.target = '_blank';
  link.rel = 'noopener';
  const photo = new Image();
  photo.src = image.src;
  photo.loading = 'lazy';
  photo.alt = showLabel ? '' : image.name;
  link.append(photo);
  if (showLabel) {
    const label = document.createElement('span');
    label.textContent = `视角 ${index + 1}`;
    link.append(label);
  }
  return link;
}

function selectCase(id, updateLink = false) {
  const sample = caseCatalog.get(id);
  if (!sample) return;
  selectedCase = id;
  if (updateLink) {
    const link = new URL(location.href);
    link.searchParams.set('case', id);
    history.replaceState(null, '', link);
  }
  for (const tab of caseTabs) {
    const selected = tab.dataset.case === id;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  get('case-panel').setAttribute('aria-labelledby', `case-tab-${id}`);
  get('case-title').textContent = sample.title;
  get('case-description').textContent = sample.description;
  get('case-observation').textContent = sample.observation;
  get('case-input-caption').textContent = `共 ${sample.images.length} 个实拍视角，图中选取 3 张`;
  const gallery = get('case-photos');
  gallery.dataset.case = id;
  gallery.replaceChildren(...sample.representative.map((index) => createCasePhoto(sample.images[index], index, false)));
  const preview = get('case-preview');
  preview.src = sample.reconstruction.preview;
  preview.alt = `${sample.title}的彩色稀疏点云实测结果`;
  get('case-result-caption').textContent = `本次定位 ${sample.reconstruction.registered}/${sample.images.length} 个视角，生成 ${numberFormat.format(sample.reconstruction.points)} 个三维点`;
  const surface = sample.reconstruction.surface;
  get('case-surface').hidden = !surface?.preview;
  get('case-comparison').toggleAttribute('data-surface', Boolean(surface?.preview));
  if (surface?.preview) {
    const rendered = get('case-surface-preview');
    rendered.src = surface.preview;
    rendered.alt = `${sample.title}的实际纹理渲染预览`;
    get('case-surface-caption').textContent = `${numberFormat.format(surface.triangles)} 个面片，纹理来自本组的实拍照片`;
  }
  const pointCloud = get('case-preview-ply');
  pointCloud.hidden = !sample.reconstruction.ply;
  if (sample.reconstruction.ply) pointCloud.href = sample.reconstruction.ply;
  const archive = get('case-archive');
  archive.hidden = !sample.archive;
  if (sample.archive) archive.href = sample.archive;
  get('case-credit').textContent = `照片来源 ${sample.credit}`;
  get('case-source').href = sample.sourceUrl;
  const licenseLink = get('case-license');
  licenseLink.hidden = !sample.licenseUrl;
  if (sample.licenseUrl) licenseLink.href = sample.licenseUrl;
  get('case-inputs').open = false;
  get('case-inputs-label').textContent = `查看全部 ${sample.images.length} 张输入照片`;
  get('case-inputs-grid').replaceChildren(...sample.images.map((image, index) => createCasePhoto(image, index, true)));
  const cover = get('sample-cover');
  cover.onload = () => { cover.hidden = false; };
  cover.src = sample.images[0].src;
  get('sample-description').textContent = `${sample.title} · ${sample.images.length} 张`;
  setCaseStatus('');
  refreshControls();
}

async function prepareSamples() {
  await Promise.all(Object.entries(caseSources).map(async ([id, url]) => {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('案例未能加载。');
      const sample = await response.json();
      if (!Array.isArray(sample.images) || sample.images.length < minimumPhotos ||
          !sample.reconstruction?.preview || sample.representative?.length !== 3 ||
          sample.representative.some((index) => !sample.images[index])) return;
      caseCatalog.set(id, { ...sample, id });
      if (id === selectedCase) selectCase(id);
      refreshControls();
    } catch {
      // A failed optional sample does not affect the camera or other examples.
    }
  }));
  if (!caseCatalog.has(selectedCase)) {
    const available = caseCatalog.keys().next().value;
    if (available) selectCase(available);
    else {
      get('sample-description').textContent = '示例暂不可用';
      setCaseStatus('示例照片暂时无法加载，刷新页面后可重试。');
    }
  }
}

async function loadSample(sample) {
  if (!sample || loadingPhotos || currentRun) return false;
  if (photos.some((photo) => !photo.sampleId)) {
    setMessage('请先清空当前照片，再加载实拍示例。');
    return false;
  }
  if (photos.length === sample.images.length && photos.every((photo) => photo.sampleId === sample.id)) {
    setMessage('已加载实拍示例，可以开始重建。');
    return true;
  }
  loadingPhotos = true;
  refreshControls();
  setMessage('正在加载实拍示例…');
  const loaded = [];
  try {
    for (const item of sample.images.slice(0, maximumPhotos)) {
      const response = await fetch(item.src);
      if (!response.ok) throw new Error();
      loaded.push(await makePhoto(await response.blob(), item.name || `示例 ${loaded.length + 1}`, sample.id));
    }
    photos.splice(0).forEach((photo) => URL.revokeObjectURL(photo.thumbnail));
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
  if (photos.some((photo) => !photo.sampleId)) {
    setCaseStatus('实验区已有你添加的照片。请完成当前实验，或清空后再次运行示例。');
    return;
  }
  setCaseStatus('正在准备示例照片…');
  if (!await loadSample(caseCatalog.get(selectedCase))) {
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
  processReport.stop('failed', message);
}

function updateViewSwitch(mode) {
  get('view-points').setAttribute('aria-pressed', String(mode === 'points'));
  get('view-surface').setAttribute('aria-pressed', String(mode === 'surface'));
  get('surface-info').hidden = mode !== 'surface';
}

function setRenderStatus(message) {
  const status = get('render-status');
  status.textContent = message;
  status.hidden = !message;
}

async function selectResultView(mode) {
  const state = surfaceResult;
  if (!state) return;
  state.requestedView = mode;
  if (mode === 'points') {
    viewer.setMode('points');
    updateViewSwitch('points');
    setRenderStatus('');
    return;
  }
  if (state.ready && viewer.setMode('surface')) {
    updateViewSwitch('surface');
    setRenderStatus('');
    return;
  }
  setRenderStatus('正在生成纹理表面…');
  if (state.generating) return;
  state.generating = true;
  state.ready = false;
  processReport.startSurface();
  let surface = null;
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (surfaceResult !== state) return;
    surface = buildTexturedSurface(currentResult, state.frames);
    if (!surface) {
      const message = '可连接的点太少。试着补拍几张重叠更多的照片。';
      processReport.finishSurface(null, message);
      if (state.requestedView === 'surface') setRenderStatus(message);
      return;
    }
    const image = photos[surface.imageIndex]?.blob;
    const uploaded = image && await viewer.setSurface(surface, image);
    if (surfaceResult !== state) return;
    if (!uploaded) {
      const message = '当前设备暂无法显示纹理，已保留点云视图。';
      processReport.finishSurface(surface, message);
      if (state.requestedView === 'surface') setRenderStatus(message);
      return;
    }
    state.ready = true;
    state.geometry = surface;
    processReport.finishSurface(surface);
    get('surface-summary').textContent = `${numberFormat.format(surface.triangleCount)} 个三角面片，纹理来自视角 ${surface.imageIndex + 1}。`;
    if (state.requestedView === 'surface') {
      if (viewer.setMode('surface')) {
        updateViewSwitch('surface');
        setRenderStatus('');
      } else {
        state.ready = false;
        const message = '纹理视图暂时不可用，可以继续查看点云。';
        processReport.finishSurface(surface, message);
        setRenderStatus(message);
      }
    }
  } catch {
    if (surfaceResult === state) {
      const message = '纹理渲染暂不可用，点云可以继续查看。';
      processReport.finishSurface(surface, message);
      if (state.requestedView === 'surface') setRenderStatus(message);
    }
  } finally {
    state.generating = false;
  }
}

function showResult(run, result) {
  if (!result.points?.length || result.cameras?.length < 2) {
    showError(run, '匹配点不足，试着在相邻位置补拍几张清晰照片。');
    return;
  }
  if (!finishRun(run)) return;
  currentResult = result;
  processReport.finishSparse(result, run.knownFocal);
  surfaceResult = { frames: run.frames, requestedView: 'points', ready: false, generating: false };
  viewer.setResult(result, run.sampleView);
  viewer.setCamerasVisible(get('show-cameras').checked);
  get('viewer-empty').hidden = true;
  get('viewer-controls').hidden = false;
  get('show-cameras').disabled = false;
  get('download-ply').disabled = false;
  get('view-surface').disabled = false;
  get('point-count').textContent = numberFormat.format(result.points.length);
  get('camera-count').textContent = `${result.cameras.length}/${photos.length}`;
  const detail = get('result-detail');
  detail.hidden = false;
  const partial = result.cameras.length < photos.length;
  const registeredIndices = new Set(result.cameras.map(({ index }) => index));
  const unregistered = photos.flatMap((_, index) => registeredIndices.has(index) ? [] : [index + 1]);
  get('result-note').textContent = partial
    ? `未定位视角 ${unregistered.join('、')}。可在这些视角附近补拍，再沿拍摄路线整理照片并重新导入。`
    : '拖动旋转，滚轮或双指缩放。青色标记为相机位置。';
  if (result.matchPreview?.matches.length && result.stats) {
    get('result-analysis').hidden = false;
    get('match-summary').textContent = `共检测 ${numberFormat.format(result.stats.features)} 个特征，初始影像对确认 ${numberFormat.format(result.stats.matches)} 个匹配。`;
  }
  setScene(partial ? '部分完成' : '重建完成', 'done');
  setMessage(`重建完成，已定位 ${result.cameras.length} 张照片。`);
  if (matchMedia('(max-width: 690px)').matches) resultPanel.scrollIntoView({ block: 'start' });
  selectResultView('surface');
}

function onWorkerMessage(run, { data }) {
  if (currentRun !== run) return;
  if (data.type === 'trace') {
    processReport.record(data.stage, data.entry);
    return;
  }
  if (data.type === 'result') {
    showResult(run, data);
    return;
  }
  if (data.type === 'error') {
    showError(run, data.message || '重建失败，请调整照片后重试。');
    return;
  }
  if (data.type !== 'progress') return;
  const stages = { features: '提取特征', matching: '匹配照片', poses: '估计相机位置', triangulation: '三角测量' };
  const ratio = Math.max(0, Math.min(1, Number(data.ratio) || 0));
  const percent = Math.max(get('progress-meter').value, Math.round(8 + 92 * ratio));
  processReport.advance(data.stage);
  setProgress(stages[data.stage] ?? '处理中', percent, data.message || '正在重建');
}

async function reconstruct() {
  if (currentRun || loadingPhotos || photos.length < minimumPhotos) return;
  resetScene();
  const run = { worker: null };
  currentRun = run;
  processReport.start(photos);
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
    const worker = new Worker('./sfm-worker.js?v=6');
    run.worker = worker;
    worker.addEventListener('message', (event) => onWorkerMessage(run, event));
    worker.addEventListener('error', () => showError(run, '浏览器未能运行重建模块。请刷新页面后重试。'));
    worker.addEventListener('messageerror', () => showError(run, '重建结果无法读取，请重试。'));
    const sampleId = photos[0].sampleId;
    const sample = caseCatalog.get(sampleId);
    const sameCase = sample && photos.every((photo) => photo.sampleId === sampleId);
    const options = sameCase ? { focal: sample.focalRatio } : {};
    run.knownFocal = Number.isFinite(options.focal);
    if (sameCase && photos.length === sample.images.length) run.sampleView = sample.reconstruction.view;
    run.frames = images.map(({ width, height }) => ({ width, height }));
    worker.postMessage({ type: 'reconstruct', images, options }, images.map((image) => image.data.buffer));
  } catch {
    showError(run, '无法读取照片或启动重建。请重试，或减少照片数量。');
  }
}

async function inspectFeatures(index) {
  const entry = processReport.getFeature(index);
  const photo = photos[index];
  if (!entry || !photo || featureDialog.open) return;
  const canvas = get('feature-canvas');
  const detail = get('feature-detail');
  const download = get('download-features');
  const request = ++featureRequest;
  canvas.hidden = true;
  download.disabled = true;
  get('feature-view').textContent = `视角 ${index + 1} · ${photo.name} · ${entry.width} × ${entry.height}`;
  detail.textContent = '正在绘制特征点…';
  featureDialog.showModal();
  try {
    const { shown } = await renderFeaturePreview(canvas, {
      photo: photo.blob, points: entry.keypoints, width: entry.width, height: entry.height,
    });
    if (request !== featureRequest || !featureDialog.open) return;
    canvas.hidden = false;
    download.disabled = false;
    detail.textContent = `图中标出 ${numberFormat.format(shown)} 个位置。本张照片共检测到 ${numberFormat.format(entry.count)} 个特征。`;
  } catch {
    if (request === featureRequest && featureDialog.open) detail.textContent = '无法绘制特征点。请关闭预览后重试。';
  }
}

async function inspectMatches() {
  const preview = currentResult?.matchPreview;
  if (!preview?.matches.length || matchDialog.open) return;
  const [i, j] = preview.indices;
  const canvas = get('match-canvas');
  const detail = get('match-detail');
  const download = get('download-matches');
  const request = ++matchRequest;
  canvas.hidden = true;
  download.disabled = true;
  get('match-views').textContent = `左图视角 ${i + 1}　·　右图视角 ${j + 1}`;
  detail.textContent = '正在绘制匹配连线…';
  matchDialog.showModal();
  try {
    const { shown } = await renderMatchPreview(canvas, { left: photos[i].blob, right: photos[j].blob, matches: preview.matches });
    if (request !== matchRequest || !matchDialog.open) return;
    canvas.hidden = false;
    download.disabled = false;
    detail.textContent = `图中抽取 ${shown} 对。每条线连接同一处纹理在两张照片中的位置，这些对应关系用于估计相机位置和深度。`;
  } catch {
    if (request === matchRequest && matchDialog.open) detail.textContent = '无法绘制匹配图。请关闭预览后重试。';
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function exportPly() {
  if (!currentResult) return;
  const { points } = currentResult;
  const header = ['ply', 'format ascii 1.0', 'comment SfM classroom reconstruction (relative scale)',
    `element vertex ${points.length}`, 'property float x', 'property float y', 'property float z',
    'property uchar red', 'property uchar green', 'property uchar blue', 'end_header'];
  const vertices = points.map(({ x, y, z, r, g, b }) => `${x} ${y} ${z} ${Math.round(r)} ${Math.round(g)} ${Math.round(b)}`);
  downloadBlob(new Blob([[...header, ...vertices, ''].join('\n')], { type: 'application/octet-stream' }), 'sfm-point-cloud.ply');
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
sampleButton.addEventListener('click', () => loadSample(caseCatalog.get(selectedCase)));
caseButton.addEventListener('click', () => runSampleCase());
for (const tab of caseTabs) {
  tab.addEventListener('click', () => selectCase(tab.dataset.case, true));
  tab.addEventListener('keydown', (event) => {
    const available = caseTabs.filter((item) => !item.disabled);
    const index = available.indexOf(tab);
    const destinations = {
      ArrowLeft: available[(index + available.length - 1) % available.length],
      ArrowRight: available[(index + 1) % available.length],
      Home: available[0],
      End: available.at(-1),
    };
    const next = destinations[event.key];
    if (!next) return;
    event.preventDefault();
    selectCase(next.dataset.case, true);
    next.focus();
  });
}
const captureModeButtons = document.querySelectorAll('[data-capture-mode]');
for (const button of captureModeButtons) {
  button.addEventListener('click', () => {
    const mode = button.dataset.captureMode;
    capturePlan.setMode(mode);
    for (const item of captureModeButtons) item.setAttribute('aria-pressed', String(item === button));
    get('capture-plan-note').textContent = captureModeNotes[mode];
  });
}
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
runButton.addEventListener('click', () => reconstruct());
get('cancel-run').addEventListener('click', () => {
  if (!currentRun) return;
  finishRun(currentRun);
  resetScene(true);
  processReport.stop('canceled', '重建已停止，仍可查看已经计算的步骤。');
  setMessage('已停止重建。照片仍可用于再次运行。');
  runButton.focus();
});
get('zoom-in').addEventListener('click', () => viewer.zoom(1.25));
get('zoom-out').addEventListener('click', () => viewer.zoom(.8));
get('reset-view').addEventListener('click', () => viewer.reset());
get('show-cameras').addEventListener('change', (event) => viewer.setCamerasVisible(event.target.checked));
get('download-ply').addEventListener('click', exportPly);
get('view-points').addEventListener('click', () => selectResultView('points'));
get('view-surface').addEventListener('click', () => selectResultView('surface'));
get('point-canvas').addEventListener('surfacelost', () => {
  if (!surfaceResult) return;
  surfaceResult.ready = false;
  processReport.finishSurface(surfaceResult.geometry, '图形上下文已中断，可重新尝试生成纹理视图。');
  updateViewSwitch('points');
  if (surfaceResult.requestedView === 'surface') setRenderStatus('纹理视图已暂停。可点击「纹理渲染」重试。');
});
get('download-render').addEventListener('click', () => {
  get('point-canvas').toBlob((blob) => { if (blob) downloadBlob(blob, 'sfm-textured-render.png'); }, 'image/png');
});
get('inspect-matches').addEventListener('click', inspectMatches);
get('close-matches').addEventListener('click', () => matchDialog.close());
matchDialog.addEventListener('close', () => { matchRequest++; });
get('download-matches').addEventListener('click', () => {
  get('match-canvas').toBlob((blob) => { if (blob) downloadBlob(blob, 'sfm-photo-matches.png'); }, 'image/png');
});
get('close-features').addEventListener('click', () => featureDialog.close());
featureDialog.addEventListener('close', () => { featureRequest++; });
get('download-features').addEventListener('click', () => {
  get('feature-canvas').toBlob((blob) => { if (blob) downloadBlob(blob, 'sfm-photo-features.png'); }, 'image/png');
});

resetScene();
refreshControls();
prepareSamples();

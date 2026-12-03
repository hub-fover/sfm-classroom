(() => {
  'use strict';

  const stageInfo = {
    features: {
      name: '特征提取',
      description: '使用 AKAZE 找出容易在不同照片中辨认的局部纹理，并计算用于配对的二进制描述子。',
      pending: '开始重建后，这里会显示每张照片的特征数量和处理尺寸。',
    },
    matching: {
      name: '照片匹配',
      description: '在不同照片中双向查找相似的描述子。通过近邻比值检验与双向一致性检查的对应关系进入后续几何验证。',
      pending: '提取特征后，这里会显示实际检查的照片对及通过描述子匹配的数量。',
    },
    poses: {
      name: '相机定位',
      description: '先用极线几何验证一对起始照片，再用已有三维点与新照片的二维观测，通过 PnP 和 RANSAC 依次定位其他相机。',
      pending: '匹配完成后，这里会显示起始照片对、焦距比例和实际定位顺序。',
    },
    triangulation: {
      name: '三角测量',
      description: '用不同相机位置射向匹配纹理的观测射线估计三维点，再利用多图观测精修部分点、剔除离群点。输出坐标采用相对比例。',
      pending: '相机定位后，这里会显示三维点候选、精修和筛选的实际统计。',
    },
    surface: {
      name: '纹理渲染',
      description: '把稀疏点投影至合适的参考照片，在照片平面上进行 Delaunay 三角剖分。筛除跨度或深度差过大的面片，再用该照片给剩余面片贴图。',
      pending: '生成点云后，网站会自动尝试生成纹理表面。',
    },
  };

  const stageNames = Object.keys(stageInfo);
  const format = new Intl.NumberFormat('zh-CN');
  const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
  const count = (value) => Number.isFinite(value) ? format.format(value) : '—';
  const view = (index) => `视角 ${index + 1}`;
  const pair = (indices) => indices.map(view).join(' / ');
  const stateNames = {
    idle: '等待重建', running: '正在重建', geometry: '点云已生成', rendering: '正在生成纹理',
    done: '处理完成', limited: '纹理未生成', failed: '重建未完成', canceled: '处理已停止',
  };

  class SfMProcessReport {
    constructor(root, { onFeature, onMatches, onDownload }) {
      this.parts = Object.fromEntries(Array.from(root.querySelectorAll('[id]'), (element) => [element.id, element]));
      this.tabs = Array.from(root.querySelectorAll('[data-stage]'));
      this.onFeature = onFeature;
      this.selected = 'features';
      this.frame = null;
      for (const tab of this.tabs) {
        tab.addEventListener('click', () => this.select(tab.dataset.stage));
        tab.addEventListener('keydown', (event) => {
          const index = this.tabs.indexOf(tab);
          const positions = {
            ArrowLeft: (index + this.tabs.length - 1) % this.tabs.length,
            ArrowRight: (index + 1) % this.tabs.length,
            Home: 0,
            End: this.tabs.length - 1,
          };
          const next = this.tabs[positions[event.key]];
          if (!next) return;
          event.preventDefault();
          this.select(next.dataset.stage);
          next.focus();
        });
      }
      this.parts['process-show-matches'].addEventListener('click', onMatches);
      this.parts['export-process'].addEventListener('click', () => onDownload(this.data));
      this.reset();
    }

    reset() {
      this.data = {
        status: 'idle', inputs: [], features: [], matching: [], poses: [], triangulation: null, surface: null,
      };
      this.phase = -1;
      this.select('features');
    }

    start(photos) {
      this.data.inputs = photos.map(({ name }, index) => ({ index, name }));
      this.data.status = 'running';
      this.advance('features');
    }

    select(stage) {
      this.selected = stage;
      for (const tab of this.tabs) {
        const selected = tab.dataset.stage === stage;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      this.parts['process-panel'].setAttribute('aria-labelledby', `process-tab-${stage}`);
      this.schedule(true);
    }

    schedule(detailChanged = false) {
      this.detailChanged ||= detailChanged;
      if (this.frame !== null) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.renderOverview();
        if (this.detailChanged) this.renderDetail();
        this.detailChanged = false;
      });
    }

    advance(stage) {
      this.phase = Math.max(this.phase, stageNames.indexOf(stage));
      this.schedule();
    }

    record(stage, entry) {
      if (stage === 'triangulation') this.data.triangulation = entry;
      else if (['features', 'matching', 'poses'].includes(stage)) this.data[stage].push(entry);
      this.phase = Math.max(this.phase, stageNames.indexOf(stage));
      this.schedule(stage === this.selected || (stage === 'poses' && this.selected === 'matching'));
    }

    finishSparse(result, knownFocal) {
      if (result.diagnostics) Object.assign(this.data, result.diagnostics);
      this.data.focalSource = knownFocal ? '示例给定' : '由几何一致性从预设值中选出';
      this.data.registered = result.cameras.map(({ index }) => index);
      this.data.cameras = result.cameras;
      this.data.matchPreview = result.matchPreview;
      this.data.status = 'geometry';
      this.phase = stageNames.indexOf('triangulation');
      this.schedule(true);
    }

    startSurface() {
      this.data.status = 'rendering';
      this.data.surface = { status: 'running' };
      this.advance('surface');
      this.schedule(true);
    }

    finishSurface(surface, message = '') {
      this.data.status = message ? 'limited' : 'done';
      this.data.surface = {
        status: message ? 'unavailable' : 'ready',
        ...(surface && { triangles: surface.triangleCount, referenceImageIndex: surface.imageIndex, ...surface.diagnostics }),
        ...(message && { message }),
      };
      this.schedule(true);
    }

    stop(status, message) {
      this.data.status = status;
      this.data.message = message;
      this.schedule(true);
    }

    getFeature(index) {
      return this.data.features.find((entry) => entry.imageIndex === index);
    }

    registeredCount() {
      const { poses, registered } = this.data;
      return registered?.length ?? poses.reduce((total, entry) => total + (entry.kind === 'seed' ? entry.indices.length : 1), 0);
    }

    renderOverview() {
      const { status, inputs, features, matching, triangulation, surface } = this.data;
      const state = this.parts['process-state'];
      state.textContent = stateNames[status];
      state.dataset.state = status;
      this.parts['export-process'].hidden = !features.length && !matching.length && !triangulation;
      const values = [
        features.length ? `${count(features.reduce((sum, entry) => sum + entry.count, 0))} 个特征` : '',
        matching.length ? `${count(matching.length)} 对照片` : '',
        this.registeredCount() ? `${this.registeredCount()}/${inputs.length} 张已定位` : '',
        triangulation ? `${count(triangulation.points)} 个保留点` : '',
        surface?.triangles ? `${count(surface.triangles)} 个面片` : (surface?.status === 'unavailable' ? '未生成视图' : ''),
      ];
      this.tabs.forEach((tab, index) => {
        const running = index === this.phase && (status === 'running' || status === 'rendering');
        tab.dataset.running = String(running);
        tab.querySelector('[data-stage-value]').textContent = values[index] || (running ? '计算中…' : '等待开始');
      });
    }

    renderDetail() {
      const stage = this.selected;
      const info = stageInfo[stage];
      const { inputs, features, matching, poses, triangulation, surface, matchPreview, focalSource, registered, message } = this.data;
      const seed = poses.find((entry) => entry.kind === 'seed');
      const parts = this.parts;
      parts['process-title'].textContent = info.name;
      parts['process-description'].textContent = info.description;
      parts['process-show-matches'].hidden = stage !== 'matching' || !matchPreview?.matches.length;
      let metrics = [], columns = [], rows = [], note = '';

      if (stage === 'features' && features.length) {
        columns = ['拍摄视角', '处理尺寸（像素）', '检测到的特征', '预览'];
        rows = features.map(({ imageIndex, width, height, count: total }) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'text-button';
          button.textContent = '查看特征点';
          button.setAttribute('aria-label', `查看${view(imageIndex)}的特征点`);
          button.addEventListener('click', () => this.onFeature(imageIndex));
          return [view(imageIndex), `${width} × ${height}`, count(total), button];
        });
        note = `已处理 ${features.length}/${inputs.length} 张照片。预览只标出部分实际检测点，方便辨认。`;
      } else if (stage === 'matching' && matching.length) {
        columns = ['照片对', '通过描述子匹配的对应'];
        rows = [...matching].sort((a, b) => b.count - a.count).map((entry) => [pair([entry.leftIndex, entry.rightIndex]), count(entry.count)]);
        note = seed
          ? `初始照片对为${pair(seed.indices)}。${count(seed.matches)} 对通过描述子匹配，${count(seed.epipolarInliers)} 对符合极线几何，${count(seed.inliers)} 对用于初始化三维点。`
          : '表中是实际检查的照片对及几何验证前的数量。位姿估计会继续筛除不一致的对应点。';
      } else if (stage === 'poses' && seed) {
        metrics = [['已定位照片', `${this.registeredCount()}/${inputs.length}`], ['焦距 / 图像长边', seed.focalFactor.toFixed(3)]];
        columns = ['顺序', '拍摄视角', '定位方式', '候选对应数', '几何内点', '通过复核的对应'];
        rows = poses.map((entry) => entry.kind === 'seed'
          ? ['1–2', pair(entry.indices), '极线几何', count(entry.matches), count(entry.epipolarInliers), count(entry.inliers)]
          : [String(entry.order), view(entry.imageIndex), 'PnP', count(entry.correspondences), count(entry.ransacInliers), count(entry.inliers)]);
        const unregistered = registered && inputs.filter(({ index }) => !registered.includes(index)).map(({ index }) => view(index));
        note = `几何内点与最终复核使用各自的误差阈值。${focalSource ? `焦距比例${focalSource}。` : ''}${unregistered?.length ? `未定位 ${unregistered.join('、')}。` : ''}`;
      } else if (stage === 'triangulation' && triangulation) {
        metrics = [
          ['初始三维点', count(triangulation.initial)], ['候选空间点', count(triangulation.candidates)],
          ['筛选后保留', count(triangulation.points)], ['剔除点', count(triangulation.rejected)],
          ['三视角以上的轨迹', count(triangulation.multiViewTracks)], ['成功精修的轨迹', count(triangulation.refinedTracks)],
        ];
        note = '多视角和精修轨迹按最终筛选前的观测统计。';
      } else if (stage === 'surface' && surface) {
        if (surface.triangles) {
          metrics = [
            ['参考照片', view(surface.referenceImageIndex)], ['投影至参考照片的点', count(surface.projectedPoints)],
            ['候选面片', count(surface.candidateTriangles)], ['保留面片', count(surface.triangles)],
          ];
          if (Number.isFinite(surface.textureCoverage)) metrics.push(['参考照片覆盖率', percent.format(surface.textureCoverage)]);
        }
        note = surface.message || (surface.status === 'running'
          ? '正在从重建点构造面片，并在浏览器中加载参考照片纹理。'
          : '覆盖率表示保留面片投影到参考照片上的面积比例。几何覆盖较少的区域会留出缺口。');
      }

      parts['process-detail-note'].textContent = note || message || info.pending;
      const metricNodes = metrics.map(([label, value]) => {
        const group = document.createElement('div');
        const term = document.createElement('dt');
        term.textContent = label;
        const detail = document.createElement('dd');
        detail.textContent = value;
        group.append(term, detail);
        return group;
      });
      parts['process-metrics'].replaceChildren(...metricNodes);
      parts['process-metrics'].hidden = !metricNodes.length;
      parts['process-table-wrap'].hidden = !rows.length;
      const makeCell = (tag, value) => {
        const cell = document.createElement(tag);
        if (value instanceof HTMLElement) cell.append(value);
        else cell.textContent = value;
        if (tag === 'th') cell.scope = 'col';
        return cell;
      };
      parts['process-table-head'].replaceChildren(...columns.map((name) => makeCell('th', name)));
      parts['process-table-body'].replaceChildren(...rows.map((values) => {
        const row = document.createElement('tr');
        row.append(...values.map((value) => makeCell('td', value)));
        return row;
      }));
    }
  }

  window.SfMProcessReport = SfMProcessReport;
})();

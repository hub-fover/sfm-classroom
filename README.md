# SfM 实拍实验室

[打开实验网站](https://hub-fover.github.io/sfm-classroom/)

学生可以用手机浏览器现场拍摄，也可以从相册导入照片。建议用主摄 1× 绕静止、有纹理的物体拍 6–12 张，保持相邻画面重叠。重建后可旋转点云、查看相机位置，并导出 PLY。

照片与点云保留在当前页面，重建由浏览器内的 Web Worker 处理。点云坐标采用相对比例。切换到「纹理渲染」可把邻近重建点连接成面片，再投影已定位照片的纹理，并下载视图的 PNG。纹理视图使用 WebGL，几何覆盖较少的区域可能留空。示例自带相机焦距比例，导入照片时算法会尝试估计该比例。

仓库根目录可直接作为 GitHub Pages 的发布源。在本地可运行 `python -m http.server 8000`，访问 `http://localhost:8000/`。手机相机需要通过 HTTPS 或受支持的本机安全来源访问。

示例照片采用 CC0 1.0。 [三文鱼餐盘数据与署名](sample/manifest.json) · [科尔诺岩壁数据与署名](sample/second/manifest.json)

OpenCV.js、Delaunator 及其许可文本位于 [vendor](vendor/)。

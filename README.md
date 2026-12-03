# SfM 实拍实验室

[打开实验网站](https://hub-fover.github.io/sfm-classroom/)

学生可以用手机浏览器现场拍摄，也可以从相册导入照片。建议用主摄 1× 绕静止、有纹理的物体拍 6–12 张，保持相邻画面重叠。重建后可旋转点云、查看相机位置，并导出 PLY。

照片与点云保留在当前页面，由浏览器内的 Web Worker 处理。输出是稀疏点云，坐标采用相对比例。示例自带已知相机焦距比例，导入照片时算法会尝试估计该比例。

仓库根目录可直接作为 GitHub Pages 的发布源。在本地可运行 `python -m http.server 8000`，访问 `http://localhost:8000/`。手机相机需要通过 HTTPS 或受支持的本机安全来源访问。

实拍示例来自 Charin Rungchaowarat（promc）的 Reconstruction Scenes 数据集，采用 CC0 1.0。[数据与署名](sample/manifest.json)

OpenCV.js 及其许可文本位于 [vendor](vendor/)。

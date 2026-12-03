(() => {
  "use strict";

  const vertexSource = `
    attribute vec3 aPosition;
    attribute vec2 aUv;
    attribute vec3 aNormal;
    uniform vec4 uOrbit;
    uniform vec4 uView;
    uniform vec3 uDepth;
    varying mediump vec2 vUv;
    varying mediump float vBackLight;

    vec3 orbit(vec3 position) {
      float horizontal = position.x * uOrbit.x + position.z * uOrbit.y;
      float yawDepth = position.z * uOrbit.x - position.x * uOrbit.y;
      float vertical = position.y * uOrbit.z - yawDepth * uOrbit.w;
      return vec3(horizontal, vertical, yawDepth * uOrbit.z + position.y * uOrbit.w);
    }

    void main() {
      vec3 position = orbit(aPosition);
      float distance = position.z + uDepth.x;
      gl_Position = vec4(
        position.x * uView.x + uView.z * distance,
        -position.y * uView.y + uView.w * distance,
        distance * uDepth.y + uDepth.z,
        distance
      );
      vUv = aUv;
      vec3 backNormal = -orbit(aNormal);
      vBackLight = 0.55 + 0.45 * max(dot(backNormal, normalize(vec3(-0.4, -0.6, -0.8))), 0.0);
    }
  `;

  const fragmentSource = `
    precision mediump float;
    uniform sampler2D uImage;
    varying mediump vec2 vUv;
    varying mediump float vBackLight;

    void main() {
      vec3 front = texture2D(uImage, vUv).rgb;
      vec3 back = vec3(0.39, 0.53, 0.71) * vBackLight;
      gl_FragColor = vec4(gl_FrontFacing ? front : back, 1.0);
    }
  `;

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Could not allocate the WebGL shader.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    throw new Error("Could not compile the WebGL shader.");
  }

  function createProgram(gl) {
    const program = gl.createProgram();
    if (!program) throw new Error("Could not allocate the WebGL program.");
    let vertex;
    let fragment;
    try {
      vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
      fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Could not link the WebGL program.");
      return program;
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
    }
  }

  async function decodeImage(blob) {
    if (typeof createImageBitmap === "function") {
      try {
        return await createImageBitmap(blob, { imageOrientation: "from-image" });
      } catch {
        // Some supported mobile image formats only decode through an image element.
      }
    }
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  class SurfaceRenderer {
    constructor(onLost) {
      this.canvas = document.createElement("canvas");
      this.gl = this.canvas.getContext("webgl", { alpha: true, depth: true, antialias: true, preserveDrawingBuffer: true });
      if (!this.gl) throw new Error("WebGL is unavailable.");
      const gl = this.gl;
      this.program = createProgram(gl);
      this.positionLocation = gl.getAttribLocation(this.program, "aPosition");
      this.uvLocation = gl.getAttribLocation(this.program, "aUv");
      this.normalLocation = gl.getAttribLocation(this.program, "aNormal");
      this.orbitLocation = gl.getUniformLocation(this.program, "uOrbit");
      this.viewLocation = gl.getUniformLocation(this.program, "uView");
      this.depthLocation = gl.getUniformLocation(this.program, "uDepth");
      this.imageLocation = gl.getUniformLocation(this.program, "uImage");
      this.canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        this.ready = false;
        onLost();
      }, { once: true });
      this.ready = false;
    }

    static decodeImage(blob) {
      return decodeImage(blob);
    }

    clear() {
      this.ready = false;
      if (this.buffer) this.gl.deleteBuffer(this.buffer);
      if (this.texture) this.gl.deleteTexture(this.texture);
      this.buffer = null;
      this.texture = null;
    }

    upload(surface, photo, normalization) {
      const { positions, uv, triangleCount } = surface;
      if (!(positions instanceof Float32Array) || !(uv instanceof Float32Array) ||
          !Number.isInteger(triangleCount) || triangleCount < 1 ||
          positions.length !== triangleCount * 9 || uv.length !== triangleCount * 6) return false;
      const { center, scale } = normalization;
      const vertices = new Float32Array(triangleCount * 24);
      this.radius = 0;
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const offset = triangle * 24;
        for (let vertex = 0; vertex < 3; vertex += 1) {
          const index = triangle * 3 + vertex;
          const destination = offset + vertex * 8;
          for (let axis = 0; axis < 3; axis += 1) {
            vertices[destination + axis] = (positions[index * 3 + axis] - center[axis]) * scale;
          }
          const x = vertices[destination];
          const y = vertices[destination + 1];
          const z = vertices[destination + 2];
          const u = uv[index * 2];
          const v = uv[index * 2 + 1];
          if (![x, y, z, u, v].every(Number.isFinite)) return false;
          vertices[destination + 3] = u;
          vertices[destination + 4] = v;
          this.radius = Math.max(this.radius, Math.hypot(x, y, z));
        }
        const ab = [0, 1, 2].map((axis) => vertices[offset + 8 + axis] - vertices[offset + axis]);
        const ac = [0, 1, 2].map((axis) => vertices[offset + 16 + axis] - vertices[offset + axis]);
        const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
        const length = Math.hypot(...normal) || 1;
        for (let vertex = 0; vertex < 3; vertex += 1) {
          for (let axis = 0; axis < 3; axis += 1) vertices[offset + 5 + vertex * 8 + axis] = normal[axis] / length;
        }
      }

      const gl = this.gl;
      this.clear();
      if (gl.isContextLost()) return false;
      try {
        const buffer = this.buffer = gl.createBuffer();
        const texture = this.texture = gl.createTexture();
        if (!buffer || !texture) return false;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        // Uploaded image rows follow the reconstruction's top-left UV convention.
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.fitImage(photo));
        this.vertexCount = triangleCount * 3;
        this.ready = gl.getError() === gl.NO_ERROR;
        return this.ready;
      } finally {
        if (!this.ready) this.clear();
      }
    }

    fitImage(photo) {
      const width = photo.naturalWidth ?? photo.width;
      const height = photo.naturalHeight ?? photo.height;
      const limit = Math.min(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE), 2048);
      if (Math.max(width, height) <= limit) return photo;
      const scale = limit / Math.max(width, height);
      const image = document.createElement("canvas");
      image.width = Math.max(1, Math.round(width * scale));
      image.height = Math.max(1, Math.round(height * scale));
      const context = image.getContext("2d");
      context.drawImage(photo, 0, 0, image.width, image.height);
      return image;
    }

    render(view) {
      const gl = this.gl;
      if (!this.ready || gl.isContextLost()) return null;
      const { width, height, pixelWidth, pixelHeight, centerX, centerY, scale, cameraDistance,
        cosineYaw, sineYaw, cosinePitch, sinePitch } = view;
      const canvas = this.canvas;
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const near = 0.1;
      const far = cameraDistance + this.radius + 1;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(this.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.enableVertexAttribArray(this.positionLocation);
      gl.enableVertexAttribArray(this.uvLocation);
      gl.enableVertexAttribArray(this.normalLocation);
      gl.vertexAttribPointer(this.positionLocation, 3, gl.FLOAT, false, 32, 0);
      gl.vertexAttribPointer(this.uvLocation, 2, gl.FLOAT, false, 32, 12);
      gl.vertexAttribPointer(this.normalLocation, 3, gl.FLOAT, false, 32, 20);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform1i(this.imageLocation, 0);
      gl.uniform4f(this.orbitLocation, cosineYaw, sineYaw, cosinePitch, sinePitch);
      gl.uniform4f(this.viewLocation, 2 * scale / width, 2 * scale / height, 2 * centerX / width - 1, 1 - 2 * centerY / height);
      gl.uniform3f(this.depthLocation, cameraDistance, (far + near) / (far - near), -2 * near * far / (far - near));
      gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
      return canvas;
    }
  }

  window.SurfaceRenderer = SurfaceRenderer;
})();

(function () {
    const canvas = document.getElementById("glcanvas");
    const fpsEl = document.getElementById("fps");
    const webglVerEl = document.getElementById("webgl-ver");
    const rendererEl = document.getElementById("renderer-info");
    const vendorEl = document.getElementById("vendor-info");

    function resize() {
        canvas.width = window.innerWidth * window.devicePixelRatio;
        canvas.height = window.innerHeight * window.devicePixelRatio;
    }
    window.addEventListener("resize", resize);
    resize();

    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) {
        document.getElementById("status-badge").textContent = "WebGL Failed";
        document.getElementById("status-badge").style.background = "#f38ba8";
        document.getElementById("test-status").textContent = "WebGL unsupported";
        document.getElementById("test-status").style.color = "#f38ba8";
        return;
    }

    webglVerEl.textContent = (canvas.getContext("webgl2") ? "WebGL 2.0" : "WebGL 1.0");

    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    rendererEl.textContent = renderer;
    vendorEl.textContent = vendor;

    console.log(`[ACCEL_CHECK] WebGL initialized: ${renderer} (${vendor})`);
    document.title = `ACCEL_TEST: ok; renderer=${renderer}`;

    // Shaders
    const vsSource = `
        attribute vec3 position;
        attribute vec3 color;
        attribute vec3 normal;
        uniform mat4 uModel;
        uniform mat4 uView;
        uniform mat4 uProj;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying vec3 vFragPos;
        void main() {
            vColor = color;
            vNormal = mat3(uModel) * normal;
            vFragPos = vec3(uModel * vec4(position, 1.0));
            gl_Position = uProj * uView * vec4(vFragPos, 1.0);
        }
    `;
    const fsSource = `
        precision mediump float;
        varying vec3 vColor;
        varying vec3 vNormal;
        varying vec3 vFragPos;
        void main() {
            vec3 norm = normalize(vNormal);
            vec3 lightDir = normalize(vec3(1.5, 2.0, 3.0));
            float diff = max(dot(norm, lightDir), 0.2);
            vec3 result = vColor * diff + vec3(0.15);
            gl_FragColor = vec4(result, 1.0);
        }
    `;

    function compileShader(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            console.error(gl.getShaderInfoLog(s));
        }
        return s;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, compileShader(gl.VERTEX_SHADER, vsSource));
    gl.attachShader(prog, compileShader(gl.FRAGMENT_SHADER, fsSource));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    // Cube vertices (positions, colors, normals)
    const vertices = new Float32Array([
        // Front (cyan)
        -1,-1, 1,  0.2,0.8,0.9,  0, 0, 1,
         1,-1, 1,  0.2,0.8,0.9,  0, 0, 1,
         1, 1, 1,  0.2,0.8,0.9,  0, 0, 1,
        -1, 1, 1,  0.2,0.8,0.9,  0, 0, 1,
        // Back (purple)
        -1,-1,-1,  0.8,0.4,0.9,  0, 0,-1,
        -1, 1,-1,  0.8,0.4,0.9,  0, 0,-1,
         1, 1,-1,  0.8,0.4,0.9,  0, 0,-1,
         1,-1,-1,  0.8,0.4,0.9,  0, 0,-1,
        // Top (yellow)
        -1, 1,-1,  0.9,0.8,0.2,  0, 1, 0,
        -1, 1, 1,  0.9,0.8,0.2,  0, 1, 0,
         1, 1, 1,  0.9,0.8,0.2,  0, 1, 0,
         1, 1,-1,  0.9,0.8,0.2,  0, 1, 0,
        // Bottom (green)
        -1,-1,-1,  0.3,0.9,0.4,  0,-1, 0,
         1,-1,-1,  0.3,0.9,0.4,  0,-1, 0,
         1,-1, 1,  0.3,0.9,0.4,  0,-1, 0,
        -1,-1, 1,  0.3,0.9,0.4,  0,-1, 0,
        // Right (red)
         1,-1,-1,  0.9,0.3,0.3,  1, 0, 0,
         1, 1,-1,  0.9,0.3,0.3,  1, 0, 0,
         1, 1, 1,  0.9,0.3,0.3,  1, 0, 0,
         1,-1, 1,  0.9,0.3,0.3,  1, 0, 0,
        // Left (blue)
        -1,-1,-1,  0.3,0.4,0.9, -1, 0, 0,
        -1,-1, 1,  0.3,0.4,0.9, -1, 0, 0,
        -1, 1, 1,  0.3,0.4,0.9, -1, 0, 0,
        -1, 1,-1,  0.3,0.4,0.9, -1, 0, 0,
    ]);

    const indices = new Uint16Array([
        0,1,2, 0,2,3,
        4,5,6, 4,6,7,
        8,9,10, 8,10,11,
        12,13,14, 12,14,15,
        16,17,18, 16,18,19,
        20,21,22, 20,22,23
    ]);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    const stride = 9 * 4;
    const posLoc = gl.getAttribLocation(prog, "position");
    gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(posLoc);

    const colLoc = gl.getAttribLocation(prog, "color");
    gl.vertexAttribPointer(colLoc, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(colLoc);

    const normLoc = gl.getAttribLocation(prog, "normal");
    gl.vertexAttribPointer(normLoc, 3, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(normLoc);

    const uModel = gl.getUniformLocation(prog, "uModel");
    const uView = gl.getUniformLocation(prog, "uView");
    const uProj = gl.getUniformLocation(prog, "uProj");

    gl.enable(gl.DEPTH_TEST);

    // Matrix math
    function perspective(fov, aspect, near, far) {
        const f = 1.0 / Math.tan(fov / 2);
        return new Float32Array([
            f / aspect, 0, 0, 0,
            0, f, 0, 0,
            0, 0, (far + near) / (near - far), -1,
            0, 0, (2 * far * near) / (near - far), 0
        ]);
    }

    function createModelMatrix(rx, ry) {
        const cx = Math.cos(rx), sx = Math.sin(rx);
        const cy = Math.cos(ry), sy = Math.sin(ry);
        return new Float32Array([
            cy, sx * sy, -cx * sy, 0,
            0, cx, sx, 0,
            sy, -sx * cy, cx * cy, 0,
            0, 0, 0, 1
        ]);
    }

    const viewMatrix = new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, -4.5, 1
    ]);

    let rotX = 0.5, rotY = 0.8;
    let isDragging = false, lastMouseX = 0, lastMouseY = 0;

    window.addEventListener("mousedown", e => {
        isDragging = true;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
    });
    window.addEventListener("mousemove", e => {
        if (!isDragging) return;
        const dx = e.clientX - lastMouseX;
        const dy = e.clientY - lastMouseY;
        rotY += dx * 0.01;
        rotX += dy * 0.01;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
    });
    window.addEventListener("mouseup", () => isDragging = false);

    // Render loop & FPS
    let lastTime = performance.now();
    let frameCount = 0;
    let fpsTimer = performance.now();

    function render(now) {
        const dt = (now - lastTime) * 0.001;
        lastTime = now;

        if (!isDragging) {
            rotY += dt * 0.8;
            rotX += dt * 0.4;
        }

        frameCount++;
        if (now - fpsTimer >= 500) {
            const fps = Math.round((frameCount * 1000) / (now - fpsTimer));
            fpsEl.textContent = fps + " FPS";
            frameCount = 0;
            fpsTimer = now;
        }

        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0.07, 0.07, 0.11, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        const projMatrix = perspective(Math.PI / 4, canvas.width / canvas.height, 0.1, 100.0);
        const modelMatrix = createModelMatrix(rotX, rotY);

        gl.uniformMatrix4fv(uProj, false, projMatrix);
        gl.uniformMatrix4fv(uView, false, viewMatrix);
        gl.uniformMatrix4fv(uModel, false, modelMatrix);

        gl.drawElements(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0);
        requestAnimationFrame(render);
    }

    requestAnimationFrame(render);
})();

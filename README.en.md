<picture><source media="(prefers-color-scheme: dark)" srcset="editor/logo/clatch.png"><img src="editor/logo/clatch-light.png" alt="CLatch" width="420"></picture>

[日本語](README.md) | English | [Website](https://haru114210.github.io/clatch/en/)

# CLatch: a block editor for learning C++

CLatch is a desktop editor where you build real C++ out of Scratch-style blocks. The blocks are turned into C++20, compiled with g++, and run as a native program with graphics and sound.

**The editor itself (blocks, menus and messages) is in Japanese only for now.** This page covers the essentials. The [Japanese README](README.md) has every detail.

## Get started

To just use it, get the **Windows** (zip, about 150 MB) or **Linux** (tar.gz, about 130 MB) version from the [download page](https://haru114210.github.io/clatch/en/download/), extract it and open it. You don't need Node.js. The included `README.txt` has the steps.

Running your blocks needs g++ in every version (and SDL3 on Windows). If something is missing, the editor shows how to install it.

## Run from source

You need Node.js 22.12 or later (with npm) and g++. If you downloaded the zip, extract all of it first.

**Windows:** double-click `start.bat`. The first start fetches what it needs and can take a few minutes. If g++ or SDL3 is missing, the editor shows how to install it.

**Linux:** run `bash start.sh` in the folder.

- On Ubuntu, install g++ with `sudo apt install -y g++`. The Node.js in apt can be too old, so get it from https://nodejs.org/en/download
- SDL3 for x64 is bundled in `vendor/`. It was built on Ubuntu 24.04. On an older Linux, install SDL3 yourself.

**macOS** isn't supported.

To start it from a terminal instead:

    npm install      # first time only
    npm start        # build and open the editor

## What you can do

- **Run:** press "▶ 実行" (F5). Stop with Shift+F5.
- **Read the code:** the `codes` tab shows the C++ made from your blocks. Double-click a line to jump to its block. You can edit the code there too. With two or more sprites, the code is split into real C++ files: a `.hpp` and a `.cpp` for each sprite, plus `main.cpp`.
- **Find mistakes:** errors are checked as you change blocks and shown on the block that needs fixing. Runtime errors, such as an index out of range, point to the block too.
- **Watch variables:** current values are shown while the program runs. Pause with F8, step one block with F10 or one frame with F11, and set a breakpoint with F9.
- **C++ features:** structs and classes, inheritance, templates, concepts, pointers, references, move semantics, lambdas, and the standard containers. You can also type C++ directly in a block.
- **Graphics:** 2D shapes, text and images, plus 3D boxes, balls, cylinders, triangles and `.obj` models (with PNG textures) with depth and shadows (OpenGL 3.3).
- **Costumes and sounds:** draw images with pixel, shape and CSS layers, and trim or change sounds inside the editor.
- **Parallel work:** `CPU for` splits a loop across CPU cores. `GPU for` runs it as an OpenGL 4.3 compute shader. It is off by default: turn it on in the editor settings, or for one project in its screen settings.
- **Share a game:** export a folder or a zip, or a single exe on Windows. Players don't need CLatch, g++ or SDL3. A game runs on the system it was exported on (on Linux, the same version or newer).

Press F1 in the editor for the list of shortcuts. Samples are under "load ▾".

## A sample to try

**Endless Island 3D** (はてしない島 3D) is a path-traced world of sea, clouds, forests, caves and floating islands. You can walk, dig and fly through it. It needs OpenGL 4.3 and is very slow without a GPU. The build takes about 15 seconds, and the first start takes about 10 more to prepare the GPU.

## Build the Windows and Linux versions

Run `node pack.cjs` on Windows after `npm install`. It makes `out/clatch-win-x64.zip` and `out/clatch-linux-x64.tar.gz`. The first run downloads Electron for Linux (about 120 MB).

## License

[MIT](LICENSE)

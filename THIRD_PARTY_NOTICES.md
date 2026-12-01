# Third-party notices

Homescape itself is licensed under the GNU General Public License v3.0 or later ([LICENSE](LICENSE)). It is built on the
following open-source software and assets; their licenses apply to the respective parts.

## Runtime libraries

| Package | License |
| --- | --- |
| [React](https://github.com/facebook/react), React DOM | MIT |
| [three.js](https://github.com/mrdoob/three.js) | MIT |
| [@react-three/fiber](https://github.com/pmndrs/react-three-fiber), [@react-three/drei](https://github.com/pmndrs/drei) | MIT |
| [zustand](https://github.com/pmndrs/zustand) | MIT |
| [Lucide](https://github.com/lucide-icons/lucide) (`lucide-react`), all user interface icons | ISC |
| [home-assistant-js-websocket](https://github.com/home-assistant/home-assistant-js-websocket) | Apache-2.0 |
| [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`), opens PDF floor plans | Apache-2.0 |
| PDFium's JBIG2 decoder, part of PDF.js (`jbig2.wasm`) | BSD-3-Clause and Apache-2.0 (see `wasm/LICENSE_JBIG2` in `pdfjs-dist`) |
| [OpenJPEG](https://github.com/uclouvain/openjpeg), part of PDF.js (`openjpeg.wasm`) | BSD-2-Clause |
| Adobe CMap files, part of PDF.js (`*.bcmap`) | BSD-3-Clause |

The full license texts of PDF.js and its parts are in every build (`pdfjs-licenses.txt`).

## Fonts

| Font | License |
| --- | --- |
| [Plus Jakarta Sans](https://github.com/tokotype/PlusJakartaSans) (`@fontsource-variable/plus-jakarta-sans`) | SIL Open Font License 1.1 |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (`@fontsource/jetbrains-mono`) | SIL Open Font License 1.1 |

## Sounds

The recorded sounds in `public/sounds/` were generated for this project with
[Stable Audio 3](https://github.com/Stability-AI/stable-audio-3) (Small-SFX and Small-Music models, open weights by
Stability AI, used under the Stability AI Community License) and processed with `tools/sfx/build.py`. Other sounds are
synthesized in the browser at run time (`src/audio/`).

## 3D models

There are no 3D model files (GLB, glTF or any other format) and no external models: every object in the scene is generated
in code (`src/scene/kit/`), and that code was written by AI.

## Development tools

Vite, TypeScript, Tailwind CSS, oxlint and Playwright are used for development only and are not part of the built app.

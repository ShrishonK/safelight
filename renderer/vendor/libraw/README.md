# LibRaw (WebAssembly)

`libraw.js` and `libraw.wasm` are LibRaw 0.22.1 with Little CMS, compiled to WebAssembly by
[libraw-wasm-nothread](https://github.com/garbarok/libraw-wasm-nothread) 1.6.0-nothread.1 (npm),
a single-threaded fork of [LibRaw-Wasm](https://github.com/ybouane/LibRaw-Wasm).
`tools/vendor-libraw.mjs` turns the npm ES module into a classic script; nothing else is changed.

| part | licence | file |
| --- | --- | --- |
| LibRaw | LGPL 2.1 or CDDL 1.0, at the user's choice (Safelight uses it under either) | `LICENSE.LGPL-2.1.txt`, `LICENSE.CDDL-1.0.txt`, `COPYRIGHT.LibRaw.txt` |
| the JavaScript/C++ binding | ISC | `LICENSE.libraw-wasm.txt` |
| Little CMS 2 | MIT | `LICENSE.lcms2.txt` |

LibRaw's source is at https://github.com/LibRaw/LibRaw and the binding's at the links above.
`libraw.wasm` is a separate file loaded at run time, so it can be replaced with another build of
the same interface. SHA-256:

```
libraw.wasm  952ad840b341a420d0433979820917bca3716c3d51eefd091c7a1011c84995f4
```

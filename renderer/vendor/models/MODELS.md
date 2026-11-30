# Bundled models

Every network Safelight runs ships in this folder. Nothing is downloaded at run time, and every
model runs on your machine: on the GPU through WebGPU when there is one, otherwise on the CPU.

All the AI-mask models below are licensed for commercial use (Apache-2.0). To keep each file
under GitHub's 100 MB limit, their float32 weights are stored as float16 with a `Cast` back to
float32 in front of each weight (`tools/halfweights.py`). The arithmetic stays float32, and the
outputs match the originals to within 0.2 %. ISNet's 33 MaxPool layers are stored with
`ceil_mode=0` (the browser's GPU backend can't run `ceil_mode=1`). At its fixed 1024 px input
every pooled size is even, so the two give identical output, bit for bit.

| File | What it does | Model | Weights licence | Source |
|---|---|---|---|---|
| `isnet_general.onnx` | Subject, Background | ISNet, general use (Qin et al., DIS) | Apache-2.0 | `isnet-general-use.onnx` from the rembg release `v0.0.0` (github.com/danielgatis/rembg), exported from github.com/xuebinqin/DIS |
| `efficientvit_seg_b1_ade20k.onnx` | Sky, Landscape, people map | EfficientViT-Seg B1, ADE20K (MIT Han Lab) | Apache-2.0 | `efficientvit_seg_b1_ade20k.onnx` (SHA-256 `00dfc79a…a6d1df`) from the release `models-efficientvit-seg-b1-ade20k-1` of github.com/shawneburke88-afk/Photo-Editing-App, an ONNX export of `efficientvit_seg_b1_ade20k.pt` (han-cai/efficientvit-seg, revision cf3ccaf) |
| `depth_anything_v2_small.onnx` | Depth Range | Depth Anything V2 **Small** (Yang et al.) | Apache-2.0 (Small only; Base and Large are non-commercial) | `depth_anything_v2_vits_dynamic.onnx` from the release `v2.0.0` of github.com/fabio-sim/Depth-Anything-ONNX |
| `mobilesam_encoder.onnx`, `mobilesam_decoder.onnx` | Objects | MobileSAM (Zhang et al.): TinyViT encoder plus SAM's prompt decoder | Apache-2.0 | Exported by `tools/export_mobilesam.py` from `weights/mobile_sam.pt` in github.com/ChaoningZhang/MobileSAM |
| `../facemesh/*` | People: face, eyes, brows, lips, teeth | MediaPipe Face Mesh with attention (iris) | Apache-2.0 | npm `@mediapipe/face_mesh` 0.4.1633559619 |
| `scunet_color_real_psnr.onnx` (+ `.data`) | Neural denoise | SCUNet | Apache-2.0 | see the denoise notes in the README |

**Training data.** ISNet, EfficientViT-Seg and MobileSAM were trained on research datasets
(DIS5K, ADE20K and SA-1B respectively) whose own terms are research-oriented. The model weights
themselves are released under Apache-2.0, which is what governs redistribution here. If you
distribute Safelight commercially and that distinction matters for your use, take it to a lawyer.

**Which classes make which Landscape mask** (ADE20K indices, summed after a softmax):

| Mask | Classes |
|---|---|
| Sky | sky |
| Water | water, sea, river, fountain, swimming pool, waterfall, lake |
| Vegetation | tree, grass, plant, flower, palm |
| Mountains | mountain, rock, hill |
| Natural ground | earth, field, sand, dirt track, land |
| Artificial ground | floor, road, sidewalk, path, stairs, runway, stairway, step, pier |
| Architecture | wall, building, house, column, skyscraper, bridge, hovel, tower, awning, canopy |

## SHA-256

```
5668ab50b129b96ecfee5a47c2feef5f75a78d08ce2c9ace90a4bc61748a9d18  isnet_general.onnx
c2e486dd034389a74cf19842be1239839830570be13f657126bb8c720f849e9c  efficientvit_seg_b1_ade20k.onnx
99f8919f056e65efedf4d76856167d4d909e49cfd672912f775295d8541b616e  depth_anything_v2_small.onnx
8b6971eba92a867e6828a66a2eca76837657d45da5689f9bf52e99c6e269f945  mobilesam_encoder.onnx
0aa3f1ac3b9ce4e01d94224521fbf0f8ffdc08eb43eae368ca0c2107758211dd  mobilesam_decoder.onnx
```

"""Write tests/fixtures/test-bayer.dng: a small, synthetic camera raw for the render tests.

A 384 x 256 RGGB mosaic, 16-bit, uncompressed. Its "camera" sees linear sRGB
(ColorMatrix1 is sRGB's XYZ -> RGB matrix) and was white-balanced already
(AsShotNeutral 1, 1, 1), so a correct decode gives back the patches below:

  left third   18 % grey        (0.18, 0.18, 0.18)
  middle third a red patch      (0.40, 0.08, 0.05)
  right third  a ramp in green  0 -> 0.9 across, R and B at 0.05

    python tools/make-test-dng.py
"""
import os
import numpy as np
import tifffile

W, H = 384, 256
rgb = np.zeros((H, W, 3), np.float64)
rgb[:, :W // 3] = (0.18, 0.18, 0.18)
rgb[:, W // 3:2 * W // 3] = (0.40, 0.08, 0.05)
ramp = np.linspace(0, 0.9, W - 2 * W // 3)
rgb[:, 2 * W // 3:, 0] = 0.05
rgb[:, 2 * W // 3:, 1] = ramp[None, :]
rgb[:, 2 * W // 3:, 2] = 0.05

cfa = np.zeros((H, W), np.float64)          # R G / G B
cfa[0::2, 0::2] = rgb[0::2, 0::2, 0]
cfa[0::2, 1::2] = rgb[0::2, 1::2, 1]
cfa[1::2, 0::2] = rgb[1::2, 0::2, 1]
cfa[1::2, 1::2] = rgb[1::2, 1::2, 2]
WHITE, BLACK = 16383, 512                    # a 14-bit sensor with a black offset
raw = np.round(BLACK + cfa * (WHITE - BLACK)).astype(np.uint16)


def srat(v, d=10000):
    return [int(round(v * d)), d]


xyz2srgb = [3.2404542, -1.5371385, -0.4985314,
            -0.9692660, 1.8760108, 0.0415560,
            0.0556434, -0.2040259, 1.0572252]
cm = sum((srat(v) for v in xyz2srgb), [])
extratags = [
    (254, 'I', 1, 0, True),                              # NewSubfileType: main image
    (33421, 'H', 2, (2, 2), True),                       # CFARepeatPatternDim
    (33422, 'B', 4, bytes([0, 1, 1, 2]), True),          # CFAPattern RGGB
    (50706, 'B', 4, bytes([1, 4, 0, 0]), True),          # DNGVersion
    (50707, 'B', 4, bytes([1, 1, 0, 0]), True),          # DNGBackwardVersion
    (50708, 's', 0, 'Safelight Test Camera', True),      # UniqueCameraModel
    (50714, 'H', 1, BLACK, True),                        # BlackLevel
    (50717, 'H', 1, WHITE, True),                        # WhiteLevel
    (50721, '2i', 9, cm, True),                          # ColorMatrix1
    (50728, '2I', 3, [1, 1, 1, 1, 1, 1], True),          # AsShotNeutral
    (50778, 'H', 1, 21, True),                           # CalibrationIlluminant1: D65
]
out = os.path.join(os.path.dirname(__file__), '..', 'tests', 'fixtures', 'test-bayer.dng')
tifffile.imwrite(out, raw, photometric=32803, compression=None, planarconfig=None,
                 metadata=None, extratags=extratags,
                 software='Safelight tools/make-test-dng.py')
# Make / Model go in through tifffile's own keywords on some versions; set them here instead
with tifffile.TiffFile(out) as t:
    assert t.pages[0].shape == (H, W)
print('wrote', os.path.normpath(out), os.path.getsize(out), 'bytes')

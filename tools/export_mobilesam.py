"""Exports MobileSAM (github.com/ChaoningZhang/MobileSAM, Apache-2.0) to ONNX.
Usage: python tools/export_mobilesam.py path/to/MobileSAM-clone, then tools/halfweights.py on each file."""
import sys, torch, warnings
sys.path.insert(0, sys.argv[1] if len(sys.argv) > 1 else 'MobileSAM')
warnings.filterwarnings('ignore')
from mobile_sam import sam_model_registry
from mobile_sam.utils.onnx import SamOnnxModel
sam = sam_model_registry['vit_t'](checkpoint=(sys.argv[1] if len(sys.argv) > 1 else 'MobileSAM') + '/weights/mobile_sam.pt'); sam.eval()
class Enc(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, x):   # x: 1x3x1024x1024, already normalised (pixel - mean)/std on 0..255
        return s.m.image_encoder(x)
x = torch.randn(1,3,1024,1024)
torch.onnx.export(Enc(sam), x, './msam_encoder.onnx', input_names=['image'], output_names=['embeddings'], opset_version=17, dynamo=False)
onnx_model = SamOnnxModel(sam, return_single_mask=False)
emb = torch.randn(1,256,64,64)
dummy = {'image_embeddings': emb, 'point_coords': torch.randint(0,1024,(1,5,2),dtype=torch.float), 'point_labels': torch.randint(0,4,(1,5),dtype=torch.float),
         'mask_input': torch.randn(1,1,256,256), 'has_mask_input': torch.tensor([1],dtype=torch.float), 'orig_im_size': torch.tensor([1500,2250],dtype=torch.float)}
torch.onnx.export(onnx_model, tuple(dummy.values()), './msam_decoder.onnx', input_names=list(dummy.keys()),
    output_names=['masks','iou_predictions','low_res_masks'], dynamic_axes={'point_coords':{1:'num_points'},'point_labels':{1:'num_points'}}, opset_version=17, dynamo=False)
print('ok')

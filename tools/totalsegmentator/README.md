# TotalSegmentator "teeth" → ONNX (for the browser)

How `public/models/totalsegmentator-teeth/` was made from the original model (Wasserthal J, et al.,
[TotalSegmentator](https://github.com/wasserth/TotalSegmentator), Apache-2.0 – see that folder's README for credits and
the license of the training data). The scripts shared with the other model are in `tools/dentalsegmentator/`.

```bash
python3 -m venv venv && venv/bin/pip install torch dynamic-network-architectures onnx onnxruntime
# download and unzip Dataset113_ToothFairy3.zip from the release v2.5.0-weights of TotalSegmentator
M=Dataset113_ToothFairy3/nnUNetTrainer_onlyMirror01__nnUNetPlans__3d_lowres_high
D=tools/dentalsegmentator T=tools/totalsegmentator
mkdir -p web
venv/bin/python $T/export_onnx.py $M ts_fp32.onnx web/head.bin    # PyTorch -> ONNX (fp32) without the last layer + head.bin
venv/bin/python $D/pack_model.py ts_fp32.onnx web $T/meta.json    # graph + fp16 weight chunks + manifest
venv/bin/python -c "import numpy as np, glob; np.concatenate([np.fromfile(f, np.float16) for f in sorted(glob.glob('web/weights16.*.bin'))]).astype(np.float32).tofile('web/weights.bin')"
venv/bin/python $D/make_2d_graph.py web/model.onnx web/model2d.onnx
rm web/weights.bin
venv/bin/python $D/pack_model.py ts_fp32.onnx web $T/meta.json    # again, to add model2d.onnx to the manifest
```

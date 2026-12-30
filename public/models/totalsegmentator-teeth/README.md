# TotalSegmentator, model for teeth – web version of the model

These files are the model of **TotalSegmentator**'s task `teeth` (nnU-Net), converted to run in the
browser with ONNX Runtime Web. They are used by Quick DICOM Planning's *Automatic segmentation (AI)*,
choice *Each tooth & pulp*.

## Credit

**TotalSegmentator** was created by **Jakob Wasserthal et al.** (University Hospital Basel). Please cite their work:

> Wasserthal J, Breit HC, Meyer MT, et al. TotalSegmentator: robust segmentation of 104 anatomic
> structures in CT images. *Radiology: Artificial Intelligence* 2023;5(5):e230024.
> doi:[10.1148/ryai.230024](https://doi.org/10.1148/ryai.230024)

The model was trained by them on the **ToothFairy3** CBCT dataset:

> Bolelli F, et al. [Segmenting Maxillofacial Structures in CBCT Volumes](https://openaccess.thecvf.com/content/CVPR2025/html/Bolelli_Segmenting_Maxillofacial_Structures_in_CBCT_Volumes_CVPR_2025_paper.html). *CVPR* 2025.
> University of Modena and Reggio Emilia, [ToothFairy3](https://toothfairy3.grand-challenge.org/dataset/).

> Isensee F, Jaeger PF, Kohl SAA, Petersen J, Maier-Hein KH. nnU-Net: a self-configuring method
> for deep learning-based biomedical image segmentation. *Nat Methods* 2021;18(2):203-211.
> doi:[10.1038/s41592-020-01008-z](https://doi.org/10.1038/s41592-020-01008-z)

- Original model: [github.com/wasserth/TotalSegmentator](https://github.com/wasserth/TotalSegmentator), release
  `v2.5.0-weights`, `Dataset113_ToothFairy3.zip`, configuration `3d_lowres_high`, fold 0, `checkpoint_final.pth`.
- License of the model: [Apache License 2.0](LICENSE) – TotalSegmentator lists this task as openly available for any usage.
  These converted files are distributed under the same license.
- **The training data are reported to be licensed for non-commercial use
  ([CC BY-NC-SA](https://creativecommons.org/licenses/by-nc-sa/4.0/)).** Quick DICOM Planning is free and non-commercial. Anyone
  who wants to use these files commercially should ask the authors of the model and of the dataset first.

Labels (78): background, lower and upper jawbone, inferior alveolar canals, maxillary sinuses, pharynx, bridge,
crown, implant, the 32 teeth (FDI 11–48), incisive and lingual canals, the pulps of the 32 teeth. The app shows the
teeth, pulps, crowns / bridges and implants; the jaws and canals come from DentalSegmentator.

**Pulps:** the accuracy recorded in the checkpoint (Dice on the training's validation patches) is 0.84–0.91 for the
lower teeth, 0.76–0.89 for the upper first and second molars and 0 for all other upper teeth – those the model never finds.

## Changes made to the original

- The PyTorch network weights were loaded into nnU-Net's `PlainConvUNet` (as described by the model's `plans.json`)
  and exported to ONNX (opset 17), input `[1, 1, 64, 160, 160]`.
- The network's last layer (1×1×1 convolution, 32 feature maps to 78 classes) is kept out of the graph, in `head.bin`:
  the app blends the overlapping tiles' features and applies it afterwards. It is linear, so the result is the same.
- The weights are stored as 16-bit floats (`weights16.*.bin`, split into 16 MB parts) and widened back to 32 bits in the browser.
- `model2d.onnx` is the same network rewritten with 2D convolutions over depth slices (it uses the same weights and
  gives the same result); browsers run it faster on the graphics card.
- The optimizer state and training logs of the checkpoint are not included.

The processing around it is re-implemented in `src/ai/` of this app: resampling to 0.5 mm, normalisation by the region's own
mean and spread, sliding window with Gaussian weighting. TotalSegmentator finds the teeth with a second model and keeps 10 mm
around them; here the same network looks at the whole scan once on a 0.85 mm grid to find them. No mirrored passes.
The conversion scripts are in `tools/totalsegmentator/`.

Used in Quick DICOM Planning for demonstration and educational purposes only – not for clinical use.

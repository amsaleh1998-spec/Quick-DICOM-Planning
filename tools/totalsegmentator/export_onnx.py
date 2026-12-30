"""Rebuild TotalSegmentator's "teeth" network from its plans, load the weights, export ONNX (fp32).

The exported network stops before the last layer (the 1x1x1 convolution that turns 32 feature maps
into 78 classes): blending the overlapping tiles of 32 features and applying that layer once
afterwards gives the same result as blending 78 classes, with less than half the memory. The layer
itself goes to head.bin: 78 x 32 weights, 78 biases, 32 features of an empty tile (all float32).
"""
import sys, json, time
import numpy as np
import torch
from torch import nn
from dynamic_network_architectures.architectures.unet import PlainConvUNet
sys.path.insert(0, __file__.rsplit('/', 2)[0] + '/dentalsegmentator')
from load_ckpt import load

model_dir, out_path, head_path = sys.argv[1:4]
plans = json.load(open(f'{model_dir}/plans.json'))
labels = json.load(open(f'{model_dir}/dataset.json'))['labels']
conf = dict(plans['configurations']['3d_lowres'])
name = '3d_lowres_high'
conf.update(plans['configurations'][name])
a = conf['architecture']['arch_kwargs']
assert conf['normalization_schemes'] == ['ZScoreNormalization'], conf['normalization_schemes']
print(name, 'spacing', conf['spacing'], 'patch', conf['patch_size'], 'classes', len(labels))

net = PlainConvUNet(
    input_channels=1, n_stages=a['n_stages'], features_per_stage=a['features_per_stage'], conv_op=nn.Conv3d,
    kernel_sizes=a['kernel_sizes'], strides=a['strides'], n_conv_per_stage=a['n_conv_per_stage'],
    num_classes=len(labels), n_conv_per_stage_decoder=a['n_conv_per_stage_decoder'], conv_bias=True,
    norm_op=nn.InstanceNorm3d, norm_op_kwargs={'eps': 1e-5, 'affine': True},
    dropout_op=None, nonlin=nn.LeakyReLU, nonlin_kwargs={'inplace': True}, deep_supervision=False)
r = net.load_state_dict(load(f'{model_dir}/fold_0/checkpoint_final.pth')['network_weights'], strict=False)
print('missing', r.missing_keys, 'unexpected', r.unexpected_keys)
net.eval()
print(f'params {sum(p.numel() for p in net.parameters())}')

P = conf['patch_size']
x = torch.randn(1, 1, *P)
with torch.no_grad():
    full = net(x)
last = net.decoder.seg_layers[-1]
W, b = last.weight.detach().numpy().reshape(len(labels), -1), last.bias.detach().numpy()
net.decoder.seg_layers[-1] = nn.Identity()
with torch.no_grad():
    f = net(x)
    # an empty tile (air): the features that stand in for tiles that need no computing
    air = net(torch.full((1, 1, *P), -1.0) + 0.01 * torch.randn(1, 1, *P))[0].mean((1, 2, 3)).numpy()
again = torch.einsum('cf,bfzyx->bczyx', torch.from_numpy(W), f) + torch.from_numpy(b)[None, :, None, None, None]
print('features', tuple(f.shape), 'range', float(f.min()), float(f.max()), 'last layer apart: max difference', float((again - full).abs().max()))
s = W @ air + b
print('empty tile: background', s[0], 'next', np.sort(s[1:])[-1])
assert s.argmax() == 0
np.concatenate([W.ravel(), b, air]).astype('<f4').tofile(head_path)
torch.onnx.export(net, x, out_path, input_names=['input'], output_names=['logits'], opset_version=17,
                  dynamo=False, do_constant_folding=True)
print('exported', out_path)

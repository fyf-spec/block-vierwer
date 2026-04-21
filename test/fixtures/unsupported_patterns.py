import torch.nn as nn


class WeirdBlock(nn.Module):
    def __init__(self, width: int = 128):
        super().__init__()
        self.layers = []
        self.layers.append(nn.Linear(width, width))
        if width > 0:
            self.norm = nn.LayerNorm(width)

    def forward(self, x, name):
        x = getattr(self, name)(x)
        if x is None:
            return x
        return x

"""
Block Viewer MVP demo.

This file intentionally uses the patterns the extension currently supports:
- `nn.*` built-in submodules
- custom `nn.Module` composition
- `nn.Sequential`
- `nn.ModuleList`
- direct `self.module(x)` calls
- residual additions like `residual + self.dropout(x)`
- simple loops over `ModuleList`

Open this file in VS Code and run:
`Block Viewer: Open Block Viewer Panel`
"""

import torch
import torch.nn as nn


class InputStem(nn.Module):
    def __init__(
        self,
        vocab_size: int = 30000,
        embed_dim: int = 128,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.token_embedding = nn.Embedding(vocab_size, embed_dim)
        self.proj = nn.Linear(embed_dim, embed_dim)
        self.dropout = nn.Dropout(dropout)

    def forward(self, tokens):
        x = self.token_embedding(tokens)
        x = self.proj(x)
        x = self.dropout(x)
        return x


class FeedForward(nn.Module):
    def __init__(
        self,
        embed_dim: int = 128,
        hidden_dim: int = 256,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Linear(embed_dim, hidden_dim),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(hidden_dim, embed_dim),
        )

    def forward(self, x):
        x = self.layers(x)
        return x


class ResidualBlock(nn.Module):
    def __init__(
        self,
        embed_dim: int = 128,
        hidden_dim: int = 256,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.norm = nn.LayerNorm(embed_dim)
        self.mix = nn.Linear(embed_dim, embed_dim)
        self.ffn = FeedForward(embed_dim, hidden_dim, dropout)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        residual = x
        x = self.norm(x)
        x = self.mix(x)
        x = residual + self.dropout(x)
        residual = x
        x = self.ffn(x)
        x = residual + self.dropout(x)
        return x


class TinyLanguageModel(nn.Module):
    def __init__(
        self,
        vocab_size: int = 32000,
        embed_dim: int = 128,
        hidden_dim: int = 256,
        num_layers: int = 3,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.stem = InputStem(vocab_size, embed_dim, dropout)
        self.blocks = nn.ModuleList(
            [ResidualBlock(embed_dim, hidden_dim, dropout) for _ in range(num_layers)]
        )
        self.norm = nn.LayerNorm(embed_dim)
        self.readout = nn.Linear(embed_dim, vocab_size)

    def forward(self, tokens):
        x = self.stem(tokens)
        for block in self.blocks:
            x = block(x)
        x = self.norm(x)
        logits = self.readout(x)
        return logits


if __name__ == "__main__":
    model = TinyLanguageModel()
    tokens = torch.randint(0, 32000, (2, 16))
    logits = model(tokens)
    print(model.__class__.__name__, logits.shape)

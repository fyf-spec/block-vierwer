"""
Atomic GPT-2 module library for Block Viewer.

Recommended 2-layer assembly on the canvas:
1. GPT2TokenEmbedding + GPT2PositionEmbedding -> ResidualAdd -> GPT2Dropout
2. [GPT2LayerNorm -> GPT2CausalSelfAttention -> ResidualAdd ->
    GPT2LayerNorm -> GPT2MLP -> ResidualAdd] x 2
3. GPT2LayerNorm -> GPT2LMHead
"""

import torch
import torch.nn as nn


class GPT2TokenEmbedding(nn.Module):
    def __init__(self, vocab_size: int = 50257, embed_dim: int = 128):
        super().__init__()
        self.wte = nn.Embedding(vocab_size, embed_dim)

    def forward(self, x):
        return self.wte(x)


class GPT2PositionEmbedding(nn.Module):
    def __init__(self, max_seq_len: int = 1024, embed_dim: int = 128):
        super().__init__()
        self.wpe = nn.Embedding(max_seq_len, embed_dim)

    def forward(self, x):
        if x.dim() < 2:
            raise ValueError("GPT2PositionEmbedding expects a [batch, seq] input.")
        seq_len = x.shape[1]
        if seq_len > self.wpe.num_embeddings:
            raise ValueError("Sequence length exceeds max_seq_len.")
        positions = torch.arange(seq_len, device=x.device)
        return self.wpe(positions).unsqueeze(0)


class GPT2Dropout(nn.Module):
    def __init__(self, dropout: float = 0.1):
        super().__init__()
        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        return self.dropout(x)


class GPT2LayerNorm(nn.Module):
    def __init__(self, embed_dim: int = 128, eps: float = 1e-5):
        super().__init__()
        self.ln = nn.LayerNorm(embed_dim, eps=eps)

    def forward(self, x):
        return self.ln(x)


class GPT2CausalSelfAttention(nn.Module):
    def __init__(
        self,
        embed_dim: int = 128,
        num_heads: int = 4,
        attn_dropout: float = 0.1,
        resid_dropout: float = 0.1,
        bias: bool = True,
    ):
        super().__init__()
        self.attn = nn.MultiheadAttention(
            embed_dim=embed_dim,
            num_heads=num_heads,
            dropout=attn_dropout,
            bias=bias,
            batch_first=True,
        )
        self.resid_dropout = nn.Dropout(resid_dropout)

    def forward(self, x):
        seq_len = x.shape[1]
        causal_mask = torch.triu(
            torch.ones((seq_len, seq_len), dtype=torch.bool, device=x.device),
            diagonal=1,
        )
        attn_out, _ = self.attn(
            x,
            x,
            x,
            attn_mask=causal_mask,
            need_weights=False,
        )
        return self.resid_dropout(attn_out)


class GPT2MLP(nn.Module):
    def __init__(
        self,
        embed_dim: int = 128,
        hidden_dim: int = 512,
        resid_dropout: float = 0.1,
    ):
        super().__init__()
        self.fc = nn.Linear(embed_dim, hidden_dim)
        self.act = nn.GELU()
        self.proj = nn.Linear(hidden_dim, embed_dim)
        self.dropout = nn.Dropout(resid_dropout)

    def forward(self, x):
        x = self.fc(x)
        x = self.act(x)
        x = self.proj(x)
        return self.dropout(x)


class GPT2LMHead(nn.Module):
    def __init__(
        self,
        embed_dim: int = 128,
        vocab_size: int = 50257,
        bias: bool = False,
    ):
        super().__init__()
        self.proj = nn.Linear(embed_dim, vocab_size, bias=bias)

    def forward(self, x):
        return self.proj(x)


BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "gpt2_token_embedding",
            "label": "GPT2TokenEmbedding",
            "class_name": "GPT2TokenEmbedding",
            "category": "embedding",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "vocab_size", "type": "int", "default": 50257},
                {"name": "embed_dim", "type": "int", "default": 128},
            ],
        },
        {
            "key": "gpt2_position_embedding",
            "label": "GPT2PositionEmbedding",
            "class_name": "GPT2PositionEmbedding",
            "category": "embedding",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "max_seq_len", "type": "int", "default": 1024},
                {"name": "embed_dim", "type": "int", "default": 128},
            ],
        },
        {
            "key": "gpt2_dropout",
            "label": "GPT2Dropout",
            "class_name": "GPT2Dropout",
            "category": "custom",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "dropout", "type": "float", "default": 0.1},
            ],
        },
        {
            "key": "gpt2_layer_norm",
            "label": "GPT2LayerNorm",
            "class_name": "GPT2LayerNorm",
            "category": "normalization",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "embed_dim", "type": "int", "default": 128},
                {"name": "eps", "type": "float", "default": 1e-5},
            ],
        },
        {
            "key": "gpt2_causal_self_attention",
            "label": "GPT2CausalSelfAttention",
            "class_name": "GPT2CausalSelfAttention",
            "category": "attention",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "embed_dim", "type": "int", "default": 128},
                {"name": "num_heads", "type": "int", "default": 4},
                {"name": "attn_dropout", "type": "float", "default": 0.1},
                {"name": "resid_dropout", "type": "float", "default": 0.1},
                {"name": "bias", "type": "bool", "default": True},
            ],
        },
        {
            "key": "gpt2_mlp",
            "label": "GPT2MLP",
            "class_name": "GPT2MLP",
            "category": "feedforward",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "embed_dim", "type": "int", "default": 128},
                {"name": "hidden_dim", "type": "int", "default": 512},
                {"name": "resid_dropout", "type": "float", "default": 0.1},
            ],
        },
        {
            "key": "gpt2_lm_head",
            "label": "GPT2LMHead",
            "class_name": "GPT2LMHead",
            "category": "head",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "embed_dim", "type": "int", "default": 128},
                {"name": "vocab_size", "type": "int", "default": 50257},
                {"name": "bias", "type": "bool", "default": False},
            ],
        },
    ],
}

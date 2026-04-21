# Block Viewer

Block Viewer is a VS Code extension for visualizing and editing PyTorch model structure on an interactive canvas.

The current version focuses on:

- single-file Python / PyTorch inspection
- interactive canvas editing for modules and edges
- library-driven code generation
- atomic GPT-2 module assembly on the canvas

## What It Can Do

- Parse the active Python file and visualize detected `nn.Module` blocks.
- Keep a canvas model that supports:
  - dragging nodes
  - creating, reconnecting, renaming, and deleting edges
  - deleting or hiding nodes on the canvas
  - right-click creation of new modules from the currently selected library
- Load a Python module library defined by a top-level `BLOCK_LIBRARY` literal.
- Generate Python model assembly code from the canvas graph.
- Assemble a 2-layer GPT-2 skeleton manually from atomic modules and `ResidualAdd`.

## Project Layout

- `src/`
  - VS Code extension host logic
  - parser
  - library loader
  - code generator
- `webview-ui/`
  - React + React Flow UI
- `samples/`
  - sample Python files
  - `module_library.py`: atomic GPT-2 module library
- `test/`
  - extension-side unit tests

## Requirements

- Node.js 18+
- npm
- VS Code 1.85+

No local Python runtime is required for parsing.

## Install Dependencies

From `block-viewer/`:

```powershell
npm install
npm --prefix webview-ui install
```

## Build

```powershell
npm run build:all
```

This builds both:

- the extension host TypeScript
- the webview UI bundle

## Run In Development

1. Open `block-viewer/` in VS Code.
2. Press `F5`.
3. In the Extension Development Host, open a Python file.
4. Run `Block Viewer: Open Block Viewer Panel`.

## Package As VSIX

```powershell
npm run package
```

This produces a `.vsix` package in the project root.

## Test

Run all unit tests:

```powershell
npm test
```

This covers:

- parser behavior
- library registry parsing
- code generation
- canvas graph state
- webview interaction

## Commands

- `Block Viewer: Open Block Viewer Panel`
- `Block Viewer: Parse Current File for Blocks`
- `Block Viewer: Refresh Block View`

## Module Library Contract

The extension loads a Python file that contains a top-level `BLOCK_LIBRARY` dictionary literal.

Minimal structure:

```python
BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "example_block",
            "label": "ExampleBlock",
            "class_name": "ExampleBlock",
            "category": "custom",
            "generation_kind": "single",
            "inputs": [{"name": "x", "kind": "tensor"}],
            "output": {"name": "x", "kind": "tensor"},
            "params": [
                {"name": "hidden_dim", "type": "int", "default": 128},
            ],
        },
    ],
}
```

Rules:

- `BLOCK_LIBRARY` must be a pure literal dictionary.
- `import_path` is used by generated code.
- module params must use scalar literal defaults.
- ports are currently single-output and typed as `tensor` or `mask`.

## Current GPT-2 Library

`samples/module_library.py` is a GPT-2-focused atomic library.

Included atomic modules:

- `GPT2TokenEmbedding`
- `GPT2PositionEmbedding`
- `GPT2Dropout`
- `GPT2LayerNorm`
- `GPT2CausalSelfAttention`
- `GPT2MLP`
- `GPT2LMHead`

Important note:

- `ResidualAdd` is not defined in `module_library.py`
- it is a built-in operation node provided by the extension
- add it from the `Operations` panel

## Recommended 2-Layer GPT-2 Canvas Recipe

Build the graph in this order:

1. `GPT2TokenEmbedding`
2. `GPT2PositionEmbedding`
3. `ResidualAdd`
4. `GPT2Dropout`
5. Layer 1:
   - `GPT2LayerNorm`
   - `GPT2CausalSelfAttention`
   - `ResidualAdd`
   - `GPT2LayerNorm`
   - `GPT2MLP`
   - `ResidualAdd`
6. Layer 2:
   - `GPT2LayerNorm`
   - `GPT2CausalSelfAttention`
   - `ResidualAdd`
   - `GPT2LayerNorm`
   - `GPT2MLP`
   - `ResidualAdd`
7. `GPT2LayerNorm`
8. `GPT2LMHead`

Connection pattern:

```text
x -> GPT2TokenEmbedding
x -> GPT2PositionEmbedding

GPT2TokenEmbedding -> ResidualAdd(embed_sum)
GPT2PositionEmbedding -> ResidualAdd(embed_sum)
embed_sum -> GPT2Dropout

residual -> GPT2LayerNorm -> GPT2CausalSelfAttention
residual + attn_out -> ResidualAdd

residual -> GPT2LayerNorm -> GPT2MLP
residual + mlp_out -> ResidualAdd

final -> GPT2LayerNorm -> GPT2LMHead
```

The second transformer layer is assembled manually by placing another copy of the same atomic subgraph.

## Typical Workflow

1. Open a Python file.
2. Open the Block Viewer panel.
3. Click `Select Library File` and choose `samples/module_library.py`.
4. Right-click on empty canvas space to add modules from the loaded library.
5. Add `ResidualAdd` from the `Operations` panel.
6. Connect the graph.
7. Edit parameters inline on nodes.
8. Click `Generate Code` and choose an output file.

## Current Limitations

- No automatic GPT-2 preset graph.
- No grouped subgraph repeat for entire transformer layers.
- No weight tying between token embedding and LM head.
- `ResidualAdd` is built-in, not part of the sample library file.
- GPT-2 assembly is manual, but the generated code path is supported.

## Notes For Contributors

- Use `apply_patch` for manual source edits.
- The extension and webview keep mirrored type definitions; update both sides together when changing shared shapes.
- If UI behavior changes, update both:
  - `webview-ui/src/App.test.tsx`
  - relevant extension-side tests in `test/`

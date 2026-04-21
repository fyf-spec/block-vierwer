import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { getDefaultLibraryPorts } from '../../src/graph/operationSpecs';
import {
  bindBlocksToLibrary,
  loadLibraryRegistryFromFile,
  parseLibraryRegistry,
} from '../../src/library/libraryRegistry';
import type { BlockModel } from '../../src/parser/types';

const baseModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    {
      id: 'transformer_block',
      label: 'TransformerBlock',
      className: 'TransformerBlock',
      category: 'custom',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'transformer_block',
      generatable: false,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 1, endLine: 20, startCol: 0, endCol: 0 },
      params: [
        {
          name: 'dropout',
          type: 'float',
          defaultValue: '0.1',
          currentValue: '0.1',
          editable: true,
          valueType: 'number',
          sourceRange: { startLine: 3, endLine: 3, startCol: 4, endCol: 24 },
          valueRange: { startLine: 3, endLine: 3, startCol: 20, endCol: 23 },
        },
      ],
      subModules: [],
      forwardFlow: [],
    },
  ],
  connections: [],
};

describe('libraryRegistry', () => {
  test('parses a valid BLOCK_LIBRARY literal and backfills default ports', async () => {
    const registry = await parseLibraryRegistry(
      `
BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "transformer_block",
            "label": "TransformerBlock",
            "class_name": "TransformerBlock",
            "category": "container",
            "generation_kind": "repeatable",
            "params": [
                {"name": "embed_dim", "type": "int", "default": 128},
                {"name": "dropout", "type": "float", "default": 0.1},
            ],
        },
    ],
}
`,
      'module_library.py'
    );

    expect(registry.importPath).toBe('samples.module_library');
    expect(registry.modules).toHaveLength(1);
    expect(registry.modules[0]).toMatchObject({
      key: 'transformer_block',
      className: 'TransformerBlock',
      generationKind: 'repeatable',
      inputs: [{ name: 'x', kind: 'tensor', required: true, cardinality: 'one' }],
      output: { name: 'x', kind: 'tensor', required: true, cardinality: 'one' },
    });
    expect(registry.diagnostics).toEqual([]);
  });

  test('parses explicit tensor and mask ports', async () => {
    const registry = await parseLibraryRegistry(
      `
BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "masked_attention",
            "label": "MaskedAttention",
            "class_name": "MaskedAttention",
            "category": "attention",
            "generation_kind": "single",
            "inputs": [
                {"name": "x", "kind": "tensor"},
                {"name": "attention_mask", "kind": "mask", "required": false},
            ],
            "output": {"name": "x", "kind": "tensor"},
            "params": [],
        },
    ],
}
`,
      'module_library.py'
    );

    expect(registry.diagnostics).toEqual([]);
    expect(registry.modules[0].inputs).toEqual([
      { name: 'x', kind: 'tensor', required: true, cardinality: 'one' },
      {
        name: 'attention_mask',
        kind: 'mask',
        required: false,
        cardinality: 'one',
      },
    ]);
  });

  test('reports diagnostics for unsupported dynamic expressions', async () => {
    const registry = await parseLibraryRegistry(
      `
DEFAULT_DIM = 128
BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "bad_block",
            "label": "BadBlock",
            "class_name": "BadBlock",
            "category": "custom",
            "generation_kind": "single",
            "params": [
                {"name": "dim", "type": "int", "default": DEFAULT_DIM},
            ],
        },
    ],
}
`,
      'bad_library.py'
    );

    expect(registry.modules).toHaveLength(1);
    expect(registry.diagnostics.some((diagnostic) => diagnostic.severity === 'error')).toBe(true);
  });

  test('binds parsed code blocks to matching library specs and preserves source edit ranges', async () => {
    const registry = await parseLibraryRegistry(
      `
BLOCK_LIBRARY = {
    "import_path": "samples.module_library",
    "modules": [
        {
            "key": "transformer_block",
            "label": "TransformerBlock",
            "class_name": "TransformerBlock",
            "category": "container",
            "generation_kind": "repeatable",
            "params": [
                {"name": "dropout", "type": "float", "default": 0.1},
            ],
        },
    ],
}
`,
      'module_library.py'
    );

    const bound = bindBlocksToLibrary(baseModel, registry, {
      transformer_block: { repeat_count: '4' },
    });

    expect(bound.blocks[0]).toMatchObject({
      libraryKey: 'transformer_block',
      origin: 'library-bound',
      generatable: true,
      generationKind: 'repeatable',
      category: 'container',
      ports: getDefaultLibraryPorts(),
    });
    expect(bound.blocks[0].params.find((param) => param.name === 'dropout')?.valueRange).toEqual({
      startLine: 3,
      endLine: 3,
      startCol: 20,
      endCol: 23,
    });
    expect(bound.blocks[0].params.find((param) => param.name === 'repeat_count')?.currentValue).toBe('4');
  });

  test('loads the sample GPT-2 atomic library file without diagnostics', async () => {
    const registry = await loadLibraryRegistryFromFile(
      path.resolve(process.cwd(), 'samples/module_library.py')
    );

    expect(registry.diagnostics).toEqual([]);
    expect(registry.importPath).toBe('samples.module_library');
    expect(registry.modules.map((moduleSpec) => moduleSpec.key)).toEqual([
      'gpt2_token_embedding',
      'gpt2_position_embedding',
      'gpt2_dropout',
      'gpt2_layer_norm',
      'gpt2_causal_self_attention',
      'gpt2_mlp',
      'gpt2_lm_head',
    ]);
    expect(registry.modules.every((moduleSpec) => moduleSpec.generationKind === 'single')).toBe(true);
  });
});

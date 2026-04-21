import { describe, expect, test } from 'vitest';
import { getDefaultLibraryPorts, getOperationSpec } from '../../src/graph/operationSpecs';
import { generateModelCode, validateGeneratableModel } from '../../src/codegen/generateModelCode';
import type { Block, BlockConnection, BlockModel, BlockParam, LibraryRegistry } from '../../src/parser/types';

const registry: LibraryRegistry = {
  sourceFile: 'module_library.py',
  importPath: 'samples.module_library',
  diagnostics: [],
  modules: [
    {
      key: 'input_stem',
      label: 'InputStem',
      className: 'InputStem',
      category: 'embedding',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'vocab_size',
          type: 'int',
          defaultValue: '32000',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'transformer_block',
      label: 'TransformerBlock',
      className: 'TransformerBlock',
      category: 'container',
      generationKind: 'repeatable',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'embed_dim',
          type: 'int',
          defaultValue: '128',
          required: false,
          valueType: 'number',
        },
        {
          name: 'dropout',
          type: 'float',
          defaultValue: '0.1',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'masked_attention',
      label: 'MaskedAttention',
      className: 'MaskedAttention',
      category: 'attention',
      generationKind: 'single',
      inputs: [
        { name: 'x', kind: 'tensor', required: true, cardinality: 'one' },
        {
          name: 'attention_mask',
          kind: 'mask',
          required: false,
          cardinality: 'one',
        },
      ],
      output: { name: 'x', kind: 'tensor', required: true, cardinality: 'one' },
      params: [],
    },
    {
      key: 'projection',
      label: 'Projection',
      className: 'Projection',
      category: 'feedforward',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'hidden_dim',
          type: 'int',
          defaultValue: '256',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'lm_head',
      label: 'LMHead',
      className: 'LMHead',
      category: 'head',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'vocab_size',
          type: 'int',
          defaultValue: '32000',
          required: false,
          valueType: 'number',
        },
      ],
    },
  ],
};

function makeParam(
  name: string,
  value: string,
  valueType: BlockParam['valueType'] = 'number',
  type = 'int'
): BlockParam {
  return {
    name,
    type,
    defaultValue: value,
    currentValue: value,
    required: false,
    editable: true,
    valueType,
  };
}

function makeLibraryBlock(
  id: string,
  libraryKey: string,
  label: string,
  params: BlockParam[],
  generationKind: Block['generationKind'] = 'single',
  registryRef: LibraryRegistry = registry
): Block {
  return {
    id,
    label,
    className: label,
    category: 'container',
    origin: 'canvas',
    nodeKind: 'library',
    libraryKey,
    instanceName: id,
    generatable: true,
    generationKind,
    ports:
      registryRef.modules.find((module) => module.key === libraryKey)?.inputs
        ? {
            inputs:
              registryRef.modules
                .find((module) => module.key === libraryKey)
                ?.inputs.map((port) => ({ ...port })) ?? [],
            output:
              registryRef.modules.find((module) => module.key === libraryKey)?.output ??
              getDefaultLibraryPorts().output,
          }
        : getDefaultLibraryPorts(),
    sourceRange: { startLine: 0, endLine: 0, startCol: 0, endCol: 0 },
    params,
    canvasParams: params.map((param) => ({ ...param })),
    subModules: [],
    forwardFlow: [],
    position: { x: 0, y: 0 },
  };
}

function makeOperationBlock(id: string, kind: Block['operationKind'], params?: BlockParam[]): Block {
  const spec = getOperationSpec(kind!);
  return {
    id,
    label: spec.label,
    className: spec.label,
    category: spec.category,
    origin: 'canvas',
    nodeKind: 'operation',
    operationKind: kind,
    instanceName: id,
    generatable: true,
    generationKind: 'single',
    ports: spec.ports,
    sourceRange: { startLine: 0, endLine: 0, startCol: 0, endCol: 0 },
    params: params ?? spec.params.map((param) => ({ ...param })),
    canvasParams: (params ?? spec.params).map((param) => ({ ...param })),
    subModules: [],
    forwardFlow: [],
    position: { x: 0, y: 0 },
  };
}

function makeConnection(
  id: string,
  fromBlockId: string,
  toBlockId: string,
  fromPort: string,
  toPort: string
): BlockConnection {
  return {
    id,
    fromBlockId,
    toBlockId,
    fromPort,
    toPort,
    kind: 'custom',
    origin: 'canvas',
  };
}

const repeatableChainModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    makeLibraryBlock('stem', 'input_stem', 'InputStem', [makeParam('vocab_size', '64000')]),
    makeLibraryBlock(
      'blocks',
      'transformer_block',
      'TransformerBlock',
      [
        {
          name: 'repeat_count',
          type: 'int',
          defaultValue: '2',
          currentValue: '3',
          required: true,
          editable: true,
          valueType: 'number',
        },
        makeParam('embed_dim', '256'),
        {
          ...makeParam('dropout', '0.2', 'number', 'float'),
          defaultValue: '0.1',
        },
      ],
      'repeatable'
    ),
    makeLibraryBlock('head', 'lm_head', 'LMHead', [makeParam('vocab_size', '64000')]),
  ],
  connections: [
    makeConnection('conn_stem_block', 'stem', 'blocks', 'x', 'x'),
    makeConnection('conn_block_head', 'blocks', 'head', 'x', 'x'),
  ],
};

const gpt2Registry: LibraryRegistry = {
  sourceFile: 'module_library.py',
  importPath: 'samples.module_library',
  diagnostics: [],
  modules: [
    {
      key: 'gpt2_token_embedding',
      label: 'GPT2TokenEmbedding',
      className: 'GPT2TokenEmbedding',
      category: 'embedding',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'vocab_size',
          type: 'int',
          defaultValue: '50257',
          required: false,
          valueType: 'number',
        },
        {
          name: 'embed_dim',
          type: 'int',
          defaultValue: '128',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_position_embedding',
      label: 'GPT2PositionEmbedding',
      className: 'GPT2PositionEmbedding',
      category: 'embedding',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'max_seq_len',
          type: 'int',
          defaultValue: '1024',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_dropout',
      label: 'GPT2Dropout',
      className: 'GPT2Dropout',
      category: 'custom',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'dropout',
          type: 'float',
          defaultValue: '0.1',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_layer_norm',
      label: 'GPT2LayerNorm',
      className: 'GPT2LayerNorm',
      category: 'normalization',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'embed_dim',
          type: 'int',
          defaultValue: '128',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_causal_self_attention',
      label: 'GPT2CausalSelfAttention',
      className: 'GPT2CausalSelfAttention',
      category: 'attention',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'embed_dim',
          type: 'int',
          defaultValue: '128',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_mlp',
      label: 'GPT2MLP',
      className: 'GPT2MLP',
      category: 'feedforward',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'hidden_dim',
          type: 'int',
          defaultValue: '512',
          required: false,
          valueType: 'number',
        },
      ],
    },
    {
      key: 'gpt2_lm_head',
      label: 'GPT2LMHead',
      className: 'GPT2LMHead',
      category: 'head',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'vocab_size',
          type: 'int',
          defaultValue: '50257',
          required: false,
          valueType: 'number',
        },
      ],
    },
  ],
};

const gpt2TwoLayerModel: BlockModel = {
  version: '1.0',
  sourceFile: 'gpt2_canvas.py',
  diagnostics: [],
  blocks: [
    makeLibraryBlock('tok_emb', 'gpt2_token_embedding', 'GPT2TokenEmbedding', [], 'single', gpt2Registry),
    makeLibraryBlock('pos_emb', 'gpt2_position_embedding', 'GPT2PositionEmbedding', [], 'single', gpt2Registry),
    makeOperationBlock('embed_sum', 'residual_add'),
    makeLibraryBlock('embed_dropout', 'gpt2_dropout', 'GPT2Dropout', [], 'single', gpt2Registry),
    makeLibraryBlock('ln1_a', 'gpt2_layer_norm', 'GPT2LayerNorm', [], 'single', gpt2Registry),
    makeLibraryBlock('attn_a', 'gpt2_causal_self_attention', 'GPT2CausalSelfAttention', [], 'single', gpt2Registry),
    makeOperationBlock('resid_a1', 'residual_add'),
    makeLibraryBlock('ln2_a', 'gpt2_layer_norm', 'GPT2LayerNorm', [], 'single', gpt2Registry),
    makeLibraryBlock('mlp_a', 'gpt2_mlp', 'GPT2MLP', [], 'single', gpt2Registry),
    makeOperationBlock('resid_a2', 'residual_add'),
    makeLibraryBlock('ln1_b', 'gpt2_layer_norm', 'GPT2LayerNorm', [], 'single', gpt2Registry),
    makeLibraryBlock('attn_b', 'gpt2_causal_self_attention', 'GPT2CausalSelfAttention', [], 'single', gpt2Registry),
    makeOperationBlock('resid_b1', 'residual_add'),
    makeLibraryBlock('ln2_b', 'gpt2_layer_norm', 'GPT2LayerNorm', [], 'single', gpt2Registry),
    makeLibraryBlock('mlp_b', 'gpt2_mlp', 'GPT2MLP', [], 'single', gpt2Registry),
    makeOperationBlock('resid_b2', 'residual_add'),
    makeLibraryBlock('ln_final', 'gpt2_layer_norm', 'GPT2LayerNorm', [], 'single', gpt2Registry),
    makeLibraryBlock('lm_head', 'gpt2_lm_head', 'GPT2LMHead', [], 'single', gpt2Registry),
  ],
  connections: [
    makeConnection('c1', 'tok_emb', 'embed_sum', 'x', 'inputs'),
    makeConnection('c2', 'pos_emb', 'embed_sum', 'x', 'inputs'),
    makeConnection('c3', 'embed_sum', 'embed_dropout', 'x', 'x'),
    makeConnection('c4', 'embed_dropout', 'ln1_a', 'x', 'x'),
    makeConnection('c5', 'ln1_a', 'attn_a', 'x', 'x'),
    makeConnection('c6', 'embed_dropout', 'resid_a1', 'x', 'inputs'),
    makeConnection('c7', 'attn_a', 'resid_a1', 'x', 'inputs'),
    makeConnection('c8', 'resid_a1', 'ln2_a', 'x', 'x'),
    makeConnection('c9', 'ln2_a', 'mlp_a', 'x', 'x'),
    makeConnection('c10', 'resid_a1', 'resid_a2', 'x', 'inputs'),
    makeConnection('c11', 'mlp_a', 'resid_a2', 'x', 'inputs'),
    makeConnection('c12', 'resid_a2', 'ln1_b', 'x', 'x'),
    makeConnection('c13', 'ln1_b', 'attn_b', 'x', 'x'),
    makeConnection('c14', 'resid_a2', 'resid_b1', 'x', 'inputs'),
    makeConnection('c15', 'attn_b', 'resid_b1', 'x', 'inputs'),
    makeConnection('c16', 'resid_b1', 'ln2_b', 'x', 'x'),
    makeConnection('c17', 'ln2_b', 'mlp_b', 'x', 'x'),
    makeConnection('c18', 'resid_b1', 'resid_b2', 'x', 'inputs'),
    makeConnection('c19', 'mlp_b', 'resid_b2', 'x', 'inputs'),
    makeConnection('c20', 'resid_b2', 'ln_final', 'x', 'x'),
    makeConnection('c21', 'ln_final', 'lm_head', 'x', 'x'),
  ],
};

const residualMaskModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    makeLibraryBlock('stem', 'input_stem', 'InputStem', [makeParam('vocab_size', '32000')]),
    makeLibraryBlock('attn', 'masked_attention', 'MaskedAttention', []),
    makeOperationBlock('mask_builder', 'attention_mask', [
      {
        name: 'mode',
        type: 'str',
        defaultValue: '"runtime_or_causal"',
        currentValue: '"runtime_or_causal"',
        required: true,
        editable: true,
        valueType: 'string',
      },
    ]),
    makeOperationBlock('merge', 'residual_add'),
    makeLibraryBlock('head', 'lm_head', 'LMHead', [makeParam('vocab_size', '32000')]),
  ],
  connections: [
    makeConnection('conn_stem_attn', 'stem', 'attn', 'x', 'x'),
    makeConnection('conn_stem_mask', 'stem', 'mask_builder', 'x', 'x'),
    makeConnection('conn_mask_attn', 'mask_builder', 'attn', 'attention_mask', 'attention_mask'),
    makeConnection('conn_stem_merge', 'stem', 'merge', 'x', 'inputs'),
    makeConnection('conn_attn_merge', 'attn', 'merge', 'x', 'inputs'),
    makeConnection('conn_merge_head', 'merge', 'head', 'x', 'x'),
  ],
};

const concatModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    makeLibraryBlock('left', 'projection', 'Projection', [makeParam('hidden_dim', '128')]),
    makeLibraryBlock('right', 'projection', 'Projection', [makeParam('hidden_dim', '256')]),
    makeOperationBlock('concat_join', 'concat', [makeParam('dim', '-1')]),
    makeLibraryBlock('head', 'lm_head', 'LMHead', [makeParam('vocab_size', '32000')]),
  ],
  connections: [
    makeConnection('conn_left_concat', 'left', 'concat_join', 'x', 'inputs'),
    makeConnection('conn_right_concat', 'right', 'concat_join', 'x', 'inputs'),
    makeConnection('conn_concat_head', 'concat_join', 'head', 'x', 'x'),
  ],
};

describe('generateModelCode', () => {
  test('emits import-only model assembly code for a repeatable chain', () => {
    const result = generateModelCode(
      repeatableChainModel,
      registry,
      'GeneratedLanguageModel'
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.code).toContain(
      'from samples.module_library import InputStem, LMHead, TransformerBlock'
    );
    expect(result.code).toContain('self.stem = InputStem(vocab_size=64000)');
    expect(result.code).toContain(
      'self.blocks = nn.ModuleList([TransformerBlock(embed_dim=256, dropout=0.2) for _ in range(3)])'
    );
    expect(result.code).toContain('stem_out = self.stem(x=x)');
    expect(result.code).toContain('blocks_out = stem_out');
    expect(result.code).toContain('for block in self.blocks:');
    expect(result.code).toContain('head_out = self.head(x=blocks_out)');
    expect(result.code).toContain('return head_out');
  });

  test('emits residual add and attention mask operations inside forward', () => {
    const result = generateModelCode(
      residualMaskModel,
      registry,
      'ResidualMaskModel'
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.code).toContain('def forward(self, x, attention_mask=None):');
    expect(result.code).toContain(
      'attention_mask_1 = attention_mask if attention_mask is not None else self._build_causal_attention_mask(stem_out)'
    );
    expect(result.code).toContain(
      'attn_out = self.attn(x=stem_out, attention_mask=attention_mask_1)'
    );
    expect(result.code).toContain('residual_add_1 = stem_out + attn_out');
    expect(result.code).toContain('def _build_causal_attention_mask(self, x):');
  });

  test('emits concat operations with a user-defined dim', () => {
    const result = generateModelCode(concatModel, registry, 'ConcatModel');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.code).toContain(
      'concat_1 = torch.cat([left_out, right_out], dim=-1)'
    );
    expect(result.code).toContain('head_out = self.head(x=concat_1)');
  });

  test('rejects graphs with multiple final tensor outputs', () => {
    const invalidModel: BlockModel = {
      ...repeatableChainModel,
      connections: [makeConnection('conn_stem_block', 'stem', 'blocks', 'x', 'x')],
    };

    const validation = validateGeneratableModel(
      invalidModel,
      registry,
      'GeneratedLanguageModel'
    );

    expect(validation.ok).toBe(false);
    if (validation.ok) {
      return;
    }

    expect(
      validation.issues.some((issue) =>
        issue.includes('Multiple tensor outputs detected')
      )
    ).toBe(true);
  });

  test('emits a manual 2-layer GPT-2 skeleton from atomic modules', () => {
    const validation = validateGeneratableModel(
      gpt2TwoLayerModel,
      gpt2Registry,
      'GeneratedGPT2'
    );

    expect(validation.ok).toBe(true);

    const result = generateModelCode(
      gpt2TwoLayerModel,
      gpt2Registry,
      'GeneratedGPT2'
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.code).toContain(
      'from samples.module_library import GPT2CausalSelfAttention, GPT2Dropout, GPT2LayerNorm, GPT2LMHead, GPT2MLP, GPT2PositionEmbedding, GPT2TokenEmbedding'
    );
    expect(result.code).toContain('tok_emb_out = self.tok_emb(x=x)');
    expect(result.code).toContain('pos_emb_out = self.pos_emb(x=x)');
    expect(result.code).toContain('residual_add_1 = tok_emb_out + pos_emb_out');
    expect(result.code).toContain('attn_a_out = self.attn_a(x=ln1_a_out)');
    expect(result.code).toContain('mlp_a_out = self.mlp_a(x=ln2_a_out)');
    expect(result.code).toContain('residual_add_5 = residual_add_4 + mlp_b_out');
    expect(result.code).toContain('lm_head_out = self.lm_head(x=ln_final_out)');
    expect(result.code).toContain('return lm_head_out');
  });
});

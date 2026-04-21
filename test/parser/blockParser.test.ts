import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseBlocks } from '../../src/parser/blockParser';

const samplePath = path.resolve(__dirname, '../../samples/sample_model.py');
const unsupportedPath = path.resolve(
  __dirname,
  '../fixtures/unsupported_patterns.py'
);

describe('parseBlocks', () => {
  test('parses the sample transformer model into four blocks', async () => {
    const source = await fs.readFile(samplePath, 'utf8');
    const model = await parseBlocks(source, samplePath);

    expect(model.blocks).toHaveLength(4);
    expect(model.diagnostics).toHaveLength(0);

    const transformer = model.blocks.find(
      (block) => block.className === 'TransformerBlock'
    );
    expect(transformer).toBeDefined();
    expect(transformer?.subModules.map((module) => module.name)).toEqual(
      expect.arrayContaining(['attention', 'ffn', 'ln1', 'ln2'])
    );

    const repeatedConnection = model.connections.find(
      (connection) =>
        connection.kind === 'repeated' &&
        connection.label === 'blocks × num_layers'
    );
    expect(repeatedConnection).toBeDefined();

    expect(transformer?.forwardFlow).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ to: 'attention' }),
        expect.objectContaining({ to: 'ffn' }),
        expect.objectContaining({ op: 'add', to: 'residual_1' }),
      ])
    );
  });

  test('emits diagnostics for unsupported dynamic patterns without crashing', async () => {
    const source = await fs.readFile(unsupportedPath, 'utf8');
    const model = await parseBlocks(source, unsupportedPath);

    expect(model.blocks).toHaveLength(1);
    expect(model.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining([
        'unsupported-dynamic-submodule-container',
        'unsupported-init-control-flow',
        'unsupported-forward-control-flow',
        'unsupported-dynamic-call',
      ])
    );
  });
});

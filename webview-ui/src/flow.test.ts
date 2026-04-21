import { describe, expect, test } from 'vitest';
import { autoLayout, getNodePositionMap, modelToFlow } from './flow';
import type { BlockModel } from './types';
import { getDefaultLibraryPorts } from './operationSpecs';

const baseModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    {
      id: 'gptmodel',
      label: 'GPTModel',
      className: 'GPTModel',
      category: 'container',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'gptmodel',
      generatable: true,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 1, endLine: 10, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
      position: { x: 24, y: 36 },
    },
    {
      id: 'transformer_block',
      label: 'TransformerBlock',
      className: 'TransformerBlock',
      category: 'container',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'transformer_block',
      generatable: true,
      generationKind: 'repeatable',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 12, endLine: 24, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
    },
  ],
  connections: [
    {
      id: 'conn_gptmodel_transformer_block',
      fromBlockId: 'gptmodel',
      toBlockId: 'transformer_block',
      fromPort: 'x',
      toPort: 'x',
      kind: 'repeated',
      origin: 'code',
      label: 'blocks × num_layers',
    },
  ],
};

describe('modelToFlow', () => {
  test('maps blocks and repeated connections into React Flow nodes and edges', () => {
    const { nodes, edges } = modelToFlow(baseModel, () => undefined, () => undefined);

    expect(nodes).toHaveLength(2);
    expect(nodes[0].position).toEqual({ x: 24, y: 36 });
    expect(nodes[0]).toEqual(
      expect.objectContaining({
        sourcePosition: 'right',
        targetPosition: 'left',
      })
    );
    expect(edges[0]).toEqual(
      expect.objectContaining({
        source: 'gptmodel',
        target: 'transformer_block',
        label: 'blocks × num_layers',
        animated: true,
        labelShowBg: true,
      })
    );
  });

  test('collects layout positions for persistence', () => {
    const { nodes } = modelToFlow(baseModel, () => undefined, () => undefined);
    expect(getNodePositionMap(nodes)).toEqual({
      gptmodel: { x: 24, y: 36 },
      transformer_block: nodes[1].position,
    });
  });

  test('places connected blocks into left-to-right layers', () => {
    const positions = autoLayout(baseModel.blocks, baseModel.connections);

    expect(positions[0].x).toBeLessThan(positions[1].x);
    expect(positions[0].y).toBe(positions[1].y);
  });

  test('stacks disconnected blocks without implying a graph', () => {
    const positions = autoLayout(baseModel.blocks, []);

    expect(positions).toEqual([
      { x: 80, y: 80 },
      { x: 80, y: 360 },
    ]);
  });
});
